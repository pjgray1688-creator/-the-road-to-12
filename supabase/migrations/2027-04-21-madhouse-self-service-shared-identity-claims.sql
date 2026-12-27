-- Household/import history is not identity proof. Keep all other protections.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if to_regprocedure('public.club_claim_existing_member(uuid,uuid)') is null
    or to_regprocedure('public.club_preview_existing_member_claim(uuid)') is null
    or to_regprocedure('public.club_redeem_madhouse_member_activation_invitation(uuid,text)') is null
    or to_regclass('public.club_madhouse_member_activation_invitations') is null then
    raise exception 'Self-service membership claim prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure) into definition;
  if position('club_imported_member_email_is_ambiguous(p_organisation_id,c.id,c.email)' in definition)=0
    or position('update public.club_customers set user_id=auth.uid(),updated_at=now() where id=c.id returning * into c;' in definition)=0 then
    raise exception 'Member claim definition changed; refusing an unsafe replacement';
  end if;
  select pg_get_functiondef('public.club_preview_existing_member_claim(uuid)'::regprocedure) into definition;
  if position('or public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,v_email) then' in definition)=0
    and position('club_imported_member_email_is_ambiguous' in definition)>0 then
    raise exception 'Member claim preview changed; refusing an unsafe replacement';
  end if;
  select pg_get_functiondef('public.club_redeem_madhouse_member_activation_invitation(uuid,text)'::regprocedure) into definition;
  if position('club_madhouse_member_activation_candidate_state(c.id)' in definition)=0
    or position('perform public.club_claim_existing_member(i.organisation_id,c.id)' in definition)=0
    or position('i.token_hash is distinct from lower(p_token_hash)' in definition)=0 then
    raise exception 'Invitation redemption safeguards changed; refusing an unsafe replacement';
  end if;
end;
$preflight$;

do $claim_patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure) into definition;
  needle:=$q$and public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,c.email)) then$q$;
  replacement:=$q$and public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,c.email)
      and not exists(select 1 from public.club_organisations org where org.id=p_organisation_id and lower(org.slug)='madhouse-gym')) then$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Member claim identity check changed'; end if;
    definition:=replace(definition,needle,replacement);
  end if;
  needle:='update public.club_customers set user_id=auth.uid(),updated_at=now() where id=c.id returning * into c;';
  replacement:=needle||$q$
  update public.club_madhouse_member_activation_invitations
    set status='redeemed',redeemed_by=auth.uid(),redeemed_at=coalesce(redeemed_at,now()),updated_at=now(),failure_code=null
    where organisation_id=p_organisation_id and customer_id=c.id and invited_email=v_email and status in ('queued','sent','exception');$q$;
  if position(replacement in definition)=0 then
    definition:=replace(definition,needle,replacement);
  end if;
  execute definition;
end;
$claim_patch$;

-- The general Member Area claim preview is another gate before the claim RPC.
-- Remove import/household history as an identity signal for Madhouse only.
do $preview_patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_preview_existing_member_claim(uuid)'::regprocedure) into definition;
  needle:=$q$or public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,v_email) then$q$;
  replacement:=$q$or (public.club_imported_member_email_is_ambiguous(p_organisation_id,c.id,v_email)
      and not exists(select 1 from public.club_organisations org where org.id=p_organisation_id and lower(org.slug)='madhouse-gym')) then$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)>0 then
      definition:=replace(definition,needle,replacement);
      execute definition;
    elsif position('club_imported_member_email_is_ambiguous' in definition)>0 then
      raise exception 'Member claim preview identity check changed';
    end if;
  end if;
end;
$preview_patch$;

do $postflight$
declare definition text; preview_definition text; redemption_definition text;
begin
  select pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure) into definition;
  select pg_get_functiondef('public.club_preview_existing_member_claim(uuid)'::regprocedure) into preview_definition;
  select pg_get_functiondef('public.club_redeem_madhouse_member_activation_invitation(uuid,text)'::regprocedure) into redemption_definition;
  if position('lower(org.slug)=''madhouse-gym''' in definition)=0
    or position('status=''redeemed'',redeemed_by=auth.uid()' in definition)=0
    or position('id<>c.id' in definition)=0
    or position('status in (''queued'',''sent'',''exception'')' in definition)=0
    or (position('club_imported_member_email_is_ambiguous' in preview_definition)>0
      and position('lower(org.slug)=''madhouse-gym''' in preview_definition)=0)
    or position('perform public.club_claim_existing_member(i.organisation_id,c.id)' in redemption_definition)=0
    or position('status=''redeemed'',redeemed_by=auth.uid()' in redemption_definition)=0
    or not has_function_privilege('authenticated','public.club_claim_existing_member(uuid,uuid)','execute')
    or not has_function_privilege('authenticated','public.club_preview_existing_member_claim(uuid)','execute')
    or has_function_privilege('anon','public.club_claim_existing_member(uuid,uuid)','execute') then
    raise exception 'Madhouse shared identity claim postflight failed';
  end if;
end;
$postflight$;
commit;
