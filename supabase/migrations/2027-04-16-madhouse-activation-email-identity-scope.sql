-- A shared membership or repeated historical import row does not mean that
-- two current Madhouse customer identities share an email address. Retain
-- normalized customer-email and Auth ownership checks for invitation safety.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if to_regclass('public.club_customers') is null
    or to_regclass('public.club_madhouse_member_activation_invitations') is null
    or to_regprocedure('public.club_madhouse_member_activation_candidate_state(uuid)') is null
    or to_regprocedure('public.club_preview_madhouse_member_activation_invitations(uuid)') is null
    or to_regprocedure('public.club_preview_madhouse_member_activation_invitations_acceptance_(uuid)') is null
    or to_regprocedure('public.club_queue_madhouse_member_activation_invitations(uuid,jsonb)') is null then
    raise exception 'Madhouse account-link invitation prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations_acceptance_(uuid)'::regprocedure) into definition;
  if position('hc.customer_id is not null' in definition)=0
    or position('sc.customer_id is not null' in definition)=0
    or position('ic.row_count' in definition)=0
    or position('cc.row_count' in definition)=0 then
    raise exception 'Invitation preview changed; inspect its deployed email classifier before applying';
  end if;
end;
$preflight$;

-- The queue RPC calls this helper again for every selected customer, so both
-- existing-account and new-registration invitations use the same decision.
do $candidate_classifier$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_madhouse_member_activation_candidate_state(uuid)'::regprocedure) into definition;
  needle:=$q$if (select count(*) from public.club_customers other
      where other.organisation_id=c.organisation_id and lower(btrim(coalesce(other.email,'')))=v_email)>1
    or public.club_imported_member_email_is_ambiguous(c.organisation_id,c.id,v_email) then$q$;
  replacement:=$q$if (select count(distinct other.id) from public.club_customers other
      where other.organisation_id=c.organisation_id and lower(btrim(coalesce(other.email,'')))=v_email)>1 then$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Invitation classifier changed; refusing unsafe eligibility rewrite'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$candidate_classifier$;

-- Keep the set-based preview in sync with the server-side queue classifier.
-- Historical import rows and household membership are not email identities.
do $preview_classifier$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations_acceptance_(uuid)'::regprocedure) into definition;

  needle:=$q$select lower(btrim(coalesce(c.email,''))) email,count(*)::integer row_count
    from public.club_customers c where c.organisation_id=p_organisation_id$q$;
  replacement:=$q$select lower(btrim(coalesce(c.email,''))) email,count(distinct c.id)::integer row_count
    from public.club_customers c where c.organisation_id=p_organisation_id$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Current-customer email count changed; refusing unsafe preview rewrite'; end if;
    definition:=replace(definition,needle,replacement);
  end if;

  needle:=$q$when coalesce(cc.row_count,0)>1 or hc.customer_id is not null or sc.customer_id is not null then 'shared_or_ambiguous_email'$q$;
  replacement:=$q$when coalesce(cc.row_count,0)>1 then 'shared_or_ambiguous_email'$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Shared-email preview condition changed; refusing unsafe rewrite'; end if;
    definition:=replace(definition,needle,replacement);
  end if;

  needle:=$q$when coalesce(ic.row_count,0)>1 and not (
          ic.reference_count=1 and ic.missing_reference_count=0 and ic.unmapped_count=0
          and ic.identity_customer_count=1 and c.id=any(ic.identity_customer_ids)
          and ic.source_name_count<=1 and ic.source_home_count<=1 and ic.source_phone_count<=1
          and ic.name_mismatch_count=0
        ) then 'shared_or_ambiguous_email'
        $q$;
  if position(needle in definition)>0 then
    definition:=replace(definition,needle,'');
  elsif position('ic.row_count' in definition)>0 then
    raise exception 'Historical-import email condition changed; refusing unsafe preview rewrite';
  end if;

  -- An exception from an earlier false-positive check may be retried only
  -- after the live candidate classifier now returns eligible. A real linked
  -- account conflict or normalized duplicate continues to block it.
  needle:=$q$when invite_status='exception' then 'exception'$q$;
  replacement:=$q$when invite_status='exception' and eligibility='eligible' then 'eligible'
        when invite_status='exception' then 'exception'$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Invitation exception presentation changed; refusing unsafe retry rewrite'; end if;
    definition:=replace(definition,needle,replacement);
  end if;
  needle:=$q$or (invite_status in ('queued','sent') and invite_expires_at<=now()))) sendable$q$;
  replacement:=$q$or invite_status='exception'
        or (invite_status in ('queued','sent') and invite_expires_at<=now()))) sendable$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Invitation retry condition changed; refusing unsafe rewrite'; end if;
    definition:=replace(definition,needle,replacement);
  end if;
  execute definition;
end;
$preview_classifier$;

do $postflight$
declare candidate_definition text; preview_definition text; queue_definition text; wrapper_definition text;
begin
  select pg_get_functiondef('public.club_madhouse_member_activation_candidate_state(uuid)'::regprocedure) into candidate_definition;
  select pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations_acceptance_(uuid)'::regprocedure) into preview_definition;
  select pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations(uuid)'::regprocedure) into wrapper_definition;
  select pg_get_functiondef('public.club_queue_madhouse_member_activation_invitations(uuid,jsonb)'::regprocedure) into queue_definition;
  if position('count(distinct other.id)' in candidate_definition)=0
    or position('club_imported_member_email_is_ambiguous' in candidate_definition)>0
    or position('shared_contracts' in candidate_definition)>0 then
    raise exception 'Invitation server classifier still depends on household/import evidence';
  end if;
  if position('cc.row_count,0)>1 then ''shared_or_ambiguous_email''' in preview_definition)=0
    or position('hc.customer_id is not null' in preview_definition)>0
    or position('sc.customer_id is not null' in preview_definition)>0
    or position('ic.row_count' in preview_definition)>0 then
    raise exception 'Invitation preview still depends on household/import evidence';
  end if;
  if position('club_madhouse_member_activation_candidate_state(v_customer.id)' in queue_definition)=0
    or position('club_preview_madhouse_member_activation_invitations_acceptance_' in wrapper_definition)=0
    or has_function_privilege('anon','public.club_queue_madhouse_member_activation_invitations(uuid,jsonb)','execute') then
    raise exception 'Invitation queue revalidation or access protection changed';
  end if;
end;
$postflight$;

commit;
