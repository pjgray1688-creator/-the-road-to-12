begin;
do $$ begin
  if to_regclass('public.club_memberships') is null or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_membership_shared_contracts') is null or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_product_rules') is null or to_regclass('public.club_product_entitlements') is null
    or to_regclass('public.club_entitlement_usage') is null or to_regclass('public.club_audit_events') is null
    or to_regprocedure('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Household conversion prerequisites are missing; no changes applied';
  end if;
end $$;

create or replace function public.club_convert_membership_to_shared(
  p_organisation_id uuid,p_membership_id uuid,p_product_id uuid,p_payer_customer_id uuid,
  p_additional_customer_id uuid,p_coverage_role text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; p public.club_products%rowtype; payer public.club_customers%rowtype;
  other_person public.club_customers%rowtype; holder_count integer; arrangement_count integer; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Shared membership conversion is not permitted' using errcode='42501';
  end if;
  if p_coverage_role not in ('adult','child','other') or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500
    or p_payer_customer_id is null or p_additional_customer_id is null or p_payer_customer_id=p_additional_customer_id then
    raise exception 'Choose two different existing members, a coverage role and a clear reason' using errcode='22023';
  end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status='cancelled' then raise exception 'An active or expired, non-cancelled membership is required' using errcode='P0002'; end if;
  if coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false)
    or exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
      where h.organisation_id=p_organisation_id and h.membership_id=m.id and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then
    raise exception 'Synthetic acceptance memberships cannot be converted or receive additional access' using errcode='42501';
  end if;
  if exists(select 1 from public.club_membership_shared_contracts s where s.membership_id=m.id and s.organisation_id=p_organisation_id) then
    raise exception 'This membership already has a shared contract; use household management to add a person' using errcode='23505';
  end if;
  select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' for share;
  if not found or p.archived_at is not null or p.legacy_import_category is not null
    or not exists(select 1 from public.club_membership_product_rules r where r.organisation_id=p_organisation_id and r.product_id=p.id and r.shared_membership) then
    raise exception 'Choose a current Couples or Family membership product' using errcode='22023';
  end if;
  select count(*) into holder_count from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id;
  if holder_count<>1 or not exists(select 1 from public.club_membership_holders h join public.club_customers hc on hc.organisation_id=h.organisation_id and (hc.id=h.customer_id or hc.user_id=h.user_id)
    where h.organisation_id=p_organisation_id and h.membership_id=m.id and hc.id=p_payer_customer_id) then
    raise exception 'The existing contract must have exactly one holder, who is the responsible payer' using errcode='55000';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id
    and a.customer_id is distinct from p_payer_customer_id and not exists(select 1 from public.club_customers pc where pc.id=p_payer_customer_id and pc.user_id=a.user_id)) then
    raise exception 'The selected responsible payer does not match the existing billing arrangement' using errcode='55000';
  end if;
  select count(*) into arrangement_count from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id;
  if arrangement_count>1 then raise exception 'Multiple billing arrangements require staff review before household conversion' using errcode='55000'; end if;
  if exists(select 1 from public.club_entitlement_usage u join public.club_entitlement_grants g on g.id=u.grant_id where g.organisation_id=p_organisation_id and g.membership_id=m.id) then
    raise exception 'This membership has used an entitlement; its product cannot be converted automatically' using errcode='55000';
  end if;
  select * into payer from public.club_customers where id=p_payer_customer_id and organisation_id=p_organisation_id for share;
  select * into other_person from public.club_customers where id=p_additional_customer_id and organisation_id=p_organisation_id for share;
  if not found then raise exception 'The additional household member is not in this organisation' using errcode='P0002'; end if;
  if coalesce((to_jsonb(other_person)->>'acceptance_test')::boolean,false) then raise exception 'Synthetic acceptance accounts cannot be added to a real household contract' using errcode='42501'; end if;
  if exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    where h.organisation_id=p_organisation_id and h.membership_id=m.id and c.id=p_additional_customer_id) then raise exception 'That person already holds this membership' using errcode='23505'; end if;
  update public.club_memberships set product_id=p.id where id=m.id and organisation_id=p_organisation_id;
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,paid_through_date)
  values(m.id,p_organisation_id,case when lower(p.name) like '%couple%' then 'couple' else 'family' end,p_payer_customer_id,
    case when m.ends_at is null then null else (m.ends_at at time zone 'Europe/London')::date-1 end);
  perform public.club_set_membership_household_member(p_organisation_id,m.id,p_additional_customer_id,'add',btrim(p_reason),p_coverage_role);
  delete from public.club_entitlement_grants g where g.organisation_id=p_organisation_id and g.membership_id=m.id;
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,
    allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
  select c.user_id,p_organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,
    e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source
  from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
  join public.club_members cm on cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active
  join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
  join public.club_product_entitlements e on e.organisation_id=p_organisation_id and e.product_id=p.id
  where h.organisation_id=p_organisation_id and h.membership_id=m.id and c.user_id is not null;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,auth.uid(),actor_role,'membership.converted_to_shared','membership',m.id,btrim(p_reason),
    jsonb_build_object('previous_product_id',m.product_id,'product_id',p.id,'payer_customer_id',p_payer_customer_id,'additional_customer_id',p_additional_customer_id,
      'billing_arrangement_changed',false,'amount_or_collection_changed',false,'paid_through_preserved',true));
  return jsonb_build_object('membership_id',m.id,'product_id',p.id,'payer_customer_id',p_payer_customer_id,'additional_customer_id',p_additional_customer_id,'billing_arrangement_preserved',true);
end $$;
alter function public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text) to authenticated;
do $$ begin
  if not has_function_privilege('authenticated','public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)','execute')
    or has_function_privilege('anon','public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)','execute') then
    raise exception 'Household conversion permissions failed postflight';
  end if;
end $$;
commit;
