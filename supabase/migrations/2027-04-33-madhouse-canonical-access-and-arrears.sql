-- Keep staff-facing Madhouse lifecycle/access aligned with the current door
-- projection. Do not change payment coverage, entitlement dates or the door.
begin;
set local lock_timeout='5s';

do $preflight$
declare profile_definition text;
begin
  if to_regclass('public.club_member_access_projection') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_memberships') is null
    or to_regclass('public.club_membership_payment_grace_extensions') is null
    or to_regclass('public.club_membership_payment_grace_extension_closures') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
    or to_regprocedure('public.club_get_madhouse_open_arrears(uuid,uuid)') is null then
    raise exception 'Madhouse canonical access prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_access_projection' and column_name='valid_until')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_access_projection' and column_name='recalculated_at')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_access_projection' and column_name='membership_id') then
    raise exception 'Madhouse access projection schema changed';
  end if;
  select pg_get_functiondef('public.club_get_member_operational_profile(uuid,uuid)'::regprocedure) into profile_definition;
  if profile_definition is null then raise exception 'Member profile RPC is unavailable'; end if;
end;
$preflight$;

-- This is a read-only, organisation-scoped staff projection. It returns the
-- same live validity window used by the Akuvox verifier and never infers a
-- payment or extends a paid-through date.
create or replace function public.club_list_madhouse_member_access_projections(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member access projection is not permitted' using errcode='42501';
  end if;
  if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
    raise exception 'Member access projection is limited to Madhouse Gym' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'customer_id',projection_row.customer_id,
    'membership_id',projection_row.membership_id,
    'access_allowed',projection_row.access_allowed and coalesce(projection_row.valid_from<=now(),true)
      and (projection_row.valid_until is null or projection_row.valid_until>now()),
    'state',case when projection_row.access_allowed and coalesce(projection_row.valid_from<=now(),true)
      and (projection_row.valid_until is null or projection_row.valid_until>now()) then 'active'
      when projection_row.state='needs_attention' then 'needs_attention' else 'unavailable' end,
    'reason',projection_row.reason,'valid_from',projection_row.valid_from,'valid_until',projection_row.valid_until,
    'recalculated_at',projection_row.recalculated_at
  ) order by projection_row.customer_id),'[]'::jsonb) into result
  from (
    select distinct on (projection.customer_id) projection.customer_id,projection.membership_id,
      projection.access_allowed,projection.access_state as state,projection.reason,projection.valid_from,
      projection.valid_until,projection.recalculated_at
    from public.club_member_access_projection projection
    join public.club_customers customer on customer.id=projection.customer_id
      and customer.organisation_id=projection.organisation_id and customer.acceptance_test is not true
    where projection.organisation_id=p_organisation_id
      and (
        public.club_has_active_role(p_organisation_id,array['owner','gym_admin'])
        or (customer.preferred_location_id is not null
          and public.club_location_authorized(p_organisation_id,customer.preferred_location_id))
      )
    order by projection.customer_id,projection.recalculated_at desc
  ) projection_row;
  return result;
end $$;
alter function public.club_list_madhouse_member_access_projections(uuid) owner to postgres;
revoke all on function public.club_list_madhouse_member_access_projections(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_access_projections(uuid) to authenticated;

-- Member self-read of their own current Madhouse access projection. This is
-- deliberately identity-scoped and returns no other household holder.
create or replace function public.club_get_my_madhouse_member_access_projection(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb; uid uuid:=auth.uid();
begin
  if uid is null then raise exception 'Member access projection is not permitted' using errcode='42501'; end if;
  if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then raise exception 'Member access projection is limited to Madhouse Gym' using errcode='42501'; end if;
  select jsonb_build_object(
    'customer_id',access_row.customer_id,'membership_id',access_row.membership_id,
    'access_allowed',access_row.access_allowed and coalesce(access_row.valid_from<=now(),true)
      and (access_row.valid_until is null or access_row.valid_until>now()),
    'state',case when access_row.access_allowed and coalesce(access_row.valid_from<=now(),true)
      and (access_row.valid_until is null or access_row.valid_until>now()) then 'active'
      when access_row.state='needs_attention' then 'needs_attention' else 'unavailable' end,
    'reason',access_row.reason,'valid_from',access_row.valid_from,'valid_until',access_row.valid_until
  ) into result
  from (
    select distinct on (projection.customer_id) projection.customer_id,projection.membership_id,
      projection.access_allowed,projection.access_state as state,projection.reason,projection.valid_from,projection.valid_until,projection.recalculated_at
    from public.club_member_access_projection projection
    join public.club_customers customer on customer.id=projection.customer_id
      and customer.organisation_id=projection.organisation_id and customer.acceptance_test is not true
    where projection.organisation_id=p_organisation_id and customer.id=p_customer_id and customer.user_id=uid
    order by projection.customer_id,projection.recalculated_at desc
  ) access_row;
  return coalesce(result,'{}'::jsonb);
end $$;
alter function public.club_get_my_madhouse_member_access_projection(uuid,uuid) owner to postgres;
revoke all on function public.club_get_my_madhouse_member_access_projection(uuid,uuid) from public,anon;
grant execute on function public.club_get_my_madhouse_member_access_projection(uuid,uuid) to authenticated;

-- Keep imported/shared holders visible to their individually linked account.
-- Identity stays organisation-scoped and the outer profile RPC permissions
-- remain unchanged.
do $profile_holder_link$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_get_member_operational_profile(uuid,uuid)'::regprocedure) into definition;
  needle:='exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.user_id=p_user_id)';
  replacement:='exists(select 1 from public.club_membership_holders h left join public.club_customers holder_customer on holder_customer.id=h.customer_id and holder_customer.organisation_id=h.organisation_id where h.organisation_id=m.organisation_id and h.membership_id=m.id and (h.user_id=p_user_id or (p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and holder_customer.user_id=p_user_id)))';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Member profile holder query changed'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$profile_holder_link$;

-- Directory grace uses the same approved, still-open manual extension and
-- provider retry deadline shown by the arrears evaluator.
do $directory_grace$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_list_membership_billing_attention(uuid)'::regprocedure) into definition;
  needle:='coalesce((select max(r.scheduled_at+interval ''2 days'') from public.club_membership_billing_retries r where r.organisation_id=o.organisation_id and r.obligation_id=o.id and r.strategy=''provider_managed'' and r.result=''pending'' and r.scheduled_at is not null),o.grace_expires_at)';
  replacement:=needle||',coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id where extension.organisation_id=o.organisation_id and extension.obligation_id=o.id and closure.extension_id is null),o.grace_expires_at)';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Billing attention grace projection changed'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$directory_grace$;

-- Remove GoCardless payment-pending and unresolved-evidence rows from the
-- arrears drill-down. They remain available through provider/reconciliation
-- management; verified pending access stays bounded in the access projection.
do $arrears$
declare definition text; marker text; after_marker text; ending integer;
begin
  select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into definition;

  if position('o.state in (''due'',''payment_pending'',''failed'',''retry_scheduled'',''grace'',''overdue'')' in definition)>0 then
    definition:=replace(definition,
      'o.state in (''due'',''payment_pending'',''failed'',''retry_scheduled'',''grace'',''overdue'')',
      'o.state in (''due'',''failed'',''retry_scheduled'',''grace'',''overdue'')');
  elsif position('o.state in (''due'',''failed'',''retry_scheduled'',''grace'',''overdue'')' in definition)=0 then
    raise exception 'Madhouse arrears obligation states changed; inspect deployed definition';
  end if;

  if position('and not prior.review_pending' in definition)=0 then
    marker:='and o.next_due_at<=now()';
    if position(marker in definition)=0 then raise exception 'Madhouse arrears due-date guard changed'; end if;
    definition:=replace(definition,marker,marker||E'\n      and not prior.review_pending');
  end if;

  marker:='where p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and m.acceptance_test is not true';
  if position(marker in definition)>0 and position('evidence.provider_count=1 and evidence.candidate_count=1' in definition)=0 then
    definition:=replace(definition,marker,marker||E'\n      and evidence.provider_count=1 and evidence.candidate_count=1\n      and evidence.provider_status not in (''created'',''pending_customer_approval'',''pending_submission'',''submitted'',''confirmed'',''resubmission_requested'',''retry_scheduled'',''processing'',''requires_action'',''requires_confirmation'')');
  elsif position(marker in definition)=0 and position('club_madhouse_legacy_due_evidence' in definition)>0 then
    raise exception 'Madhouse legacy arrears filter changed';
  end if;

  marker:='    union all'||E'\n    select null::uuid as obligation_id,pending.membership_id';
  after_marker:=substring(definition from position(marker in definition)+length(marker));
  if position(marker in definition)>0 then
    ending:=position(') rows;' in after_marker);
    if ending=0 then raise exception 'Pending-payment arrears result boundary changed'; end if;
    definition:=substring(definition from 1 for position(marker in definition)-1)
      ||substring(after_marker from ending);
  end if;

  execute definition;
end;
$arrears$;

revoke all on function public.club_list_madhouse_member_access_projections(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_access_projections(uuid) to authenticated;

do $postflight$
declare access_definition text; self_access_definition text; arrears_definition text; profile_definition text; attention_definition text;
begin
  select pg_get_functiondef('public.club_list_madhouse_member_access_projections(uuid)'::regprocedure),
    pg_get_functiondef('public.club_get_my_madhouse_member_access_projection(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_get_member_operational_profile(uuid,uuid)'::regprocedure),
    pg_get_functiondef('public.club_list_membership_billing_attention(uuid)'::regprocedure)
    into access_definition,self_access_definition,arrears_definition,profile_definition,attention_definition;
  if position('club_capability_allowed' in access_definition)=0
    or position('valid_until>now()' in access_definition)=0
    or position('projection.organisation_id=p_organisation_id' in access_definition)=0
    or position('club_location_authorized' in access_definition)=0
    or position('customer.preferred_location_id' in access_definition)=0 then
    raise exception 'Canonical access projection permission or validity check missing';
  end if;
  if position('customer.id=p_customer_id and customer.user_id=uid' in self_access_definition)=0
    or position('p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid' in self_access_definition)=0
    or position('valid_until>now()' in self_access_definition)=0 then
    raise exception 'Member self access projection is not Madhouse/customer scoped';
  end if;
  if position('o.state in (''due'',''payment_pending''' in arrears_definition)>0
    or position('select null::uuid as obligation_id,pending.membership_id' in arrears_definition)>0 then
    raise exception 'Normal pending collections remain in open arrears';
  end if;
  if position('p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and holder_customer.user_id=p_user_id' in profile_definition)=0 then
    raise exception 'Member profile is missing customer-linked holder resolution';
  end if;
  if position('club_membership_payment_grace_extensions' in attention_definition)=0 then
    raise exception 'Approved manual grace extensions are missing from directory lifecycle';
  end if;
end;
$postflight$;

commit;
