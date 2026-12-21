-- Staff-only Couples/Family setup. Records membership/contract terms and access
-- only; it never creates, starts, or alters a provider collection.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
begin
  if to_regprocedure('public.club_assign_membership(uuid,uuid,uuid,uuid[],timestamptz,timestamptz,text,text)') is null
     or to_regprocedure('public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)') is null
     or to_regprocedure('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_membership_product_rules') is null
     or to_regclass('public.club_membership_household_events') is null
     or to_regclass('public.club_member_import_identities') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_entitlement_usage') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Shared membership prerequisites are missing; no changes applied';
  end if;
  if exists(select 1 from unnest(array['assignment_idempotency_key','status','starts_at','ends_at','source','product_id','ended_at']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_memberships' and i.column_name=c))
     or exists(select 1 from unnest(array['date_of_birth','status','user_id','organisation_id']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_customers' and i.column_name=c))
     or exists(select 1 from unnest(array['updated_at']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_customers' and i.column_name=c))
     or exists(select 1 from unnest(array['source_member_reference','organisation_id','customer_id']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_member_import_identities' and i.column_name=c))
     or exists(select 1 from unnest(array['agreed_amount_minor','currency','frequency','billing_state','terms_set_by','terms_set_at','paid_through_date','arrangement_kind','responsible_payer_customer_id','organisation_id','membership_id']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_membership_shared_contracts' and i.column_name=c))
     or exists(select 1 from unnest(array['created_at','updated_at']) c
    where not exists(select 1 from information_schema.columns i where i.table_schema='public' and i.table_name='club_membership_shared_contracts' and i.column_name=c)) then
    raise exception 'Shared contract columns are incomplete; no changes applied';
  end if;
end;
$preflight$;

create or replace function public.club_search_membership_conversion_candidates(p_organisation_id uuid,p_membership_id uuid,p_query text,p_limit integer default 20)
returns setof jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
-- R12_SHARED_MEMBERSHIP_SEARCH_V1
declare q text:=lower(btrim(coalesce(p_query,''))); m public.club_memberships%rowtype; holder_count integer;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Membership conversion search is not permitted' using errcode='42501'; end if;
  if char_length(q) not between 2 and 100 or p_limit is null or p_limit not between 1 and 20 then raise exception 'Search must contain 2–100 characters and return at most 20 people' using errcode='22023'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id and status<>'cancelled' and ended_at is null;
  if not found or coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false) then raise exception 'This membership cannot be converted' using errcode='22023'; end if;
  select count(*) into holder_count from public.club_membership_holders where organisation_id=p_organisation_id and membership_id=m.id;
  if holder_count<>1 then raise exception 'A single-holder membership is required for household conversion' using errcode='55000'; end if;
  return query
  select jsonb_build_object('customerId',c.id,'displayName',c.display_name,'email',c.email,'dateOfBirth',c.date_of_birth,'memberReference',refs.member_reference)
  from public.club_customers c
  left join lateral (select min(i.source_member_reference) member_reference,bool_or(lower(i.source_member_reference) like '%'||q||'%') reference_match
    from public.club_member_import_identities i where i.organisation_id=c.organisation_id and i.customer_id=c.id) refs on true
  where c.organisation_id=p_organisation_id and not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id)))
    and (lower(c.display_name) like '%'||q||'%' or lower(coalesce(c.email,'')) like '%'||q||'%' or coalesce(refs.reference_match,false))
    and c.status in ('member','customer') and not coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)
  order by c.display_name limit p_limit;
end $$;

create or replace function public.club_create_staff_shared_membership(
  p_organisation_id uuid,p_product_id uuid,p_payer_customer_id uuid,p_additional_holders jsonb,
  p_starts_on date,p_paid_through_date date,p_amount_minor integer,p_frequency text,p_reason text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
-- R12_SHARED_MEMBERSHIP_CREATE_V1
declare product public.club_products%rowtype; payer public.club_customers%rowtype; m public.club_memberships%rowtype;
  contract public.club_membership_shared_contracts%rowtype; item jsonb; holder public.club_customers%rowtype;
  extra_count integer; distinct_count integer; starts_value timestamptz; ends_value timestamptz; key_value text; result jsonb; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Shared membership assignment is not permitted' using errcode='42501'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Shared household memberships are unavailable for this organisation' using errcode='42501'; end if;
  if p_additional_holders is null or jsonb_typeof(p_additional_holders) is distinct from 'array' then raise exception 'Add at least one covered household member' using errcode='22023'; end if;
  if jsonb_array_length(p_additional_holders)<1 or jsonb_array_length(p_additional_holders)>50
     or p_starts_on is null or p_paid_through_date is null or p_paid_through_date<p_starts_on or p_amount_minor is null or p_amount_minor<1
     or p_frequency is null or p_frequency not in ('weekly','monthly','quarterly','annual','other') or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500
     or length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'Complete the household, dates, agreed recurring terms, source note and request key' using errcode='22023'; end if;
  starts_value:=p_starts_on::timestamp at time zone 'Europe/London'; ends_value:=(p_paid_through_date+1)::timestamp at time zone 'Europe/London'; key_value:='shared-contract:'||btrim(p_idempotency_key);
  select * into product from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' and archived_at is null for share;
  if not found or product.name not in ('Couples Membership','Family Membership') or not exists(select 1 from public.club_membership_product_rules r where r.organisation_id=p_organisation_id and r.product_id=product.id and r.shared_membership) then raise exception 'Choose a current Couples or Family product' using errcode='22023'; end if;
  if product.name='Family Membership' and not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.pricing_sensitive') then raise exception 'Sensitive Family pricing permission is required' using errcode='42501'; end if;
  if product.name='Couples Membership' and p_amount_minor<>product.price_minor then raise exception 'Couples Membership must use its authorised catalogue amount' using errcode='22023'; end if;
  select * into payer from public.club_customers where id=p_payer_customer_id and organisation_id=p_organisation_id for update;
  if not found or coalesce((to_jsonb(payer)->>'acceptance_test')::boolean,false) or lower(coalesce(payer.status,'')) not in ('member','customer','guest') then raise exception 'Choose an eligible, non-synthetic responsible payer in this organisation' using errcode='22023'; end if;
  select count(*),count(distinct coalesce(c.user_id,c.id)) into extra_count,distinct_count
    from jsonb_array_elements(p_additional_holders) x(value)
    join public.club_customers c on c.id=(x.value->>'customer_id')::uuid and c.organisation_id=p_organisation_id
    where jsonb_typeof(x.value)='object' and x.value->>'customer_id' is not null and x.value->>'coverage_role' in ('adult','child','other');
  if extra_count<>jsonb_array_length(p_additional_holders) or distinct_count<>extra_count or exists(select 1 from jsonb_array_elements(p_additional_holders) x(value) where (x.value->>'customer_id')::uuid=p_payer_customer_id) then raise exception 'Each additional person must be distinct and classified Adult, Junior or Needs review' using errcode='22023'; end if;
  if product.name='Couples Membership' and extra_count<>1 then raise exception 'Couples Membership covers exactly two people' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(p_additional_holders) x(value) left join public.club_customers c on c.id=(x.value->>'customer_id')::uuid and c.organisation_id=p_organisation_id where c.id is null or coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false) or lower(coalesce(c.status,'')) not in ('member','customer','guest')) then raise exception 'Every covered person must be an eligible, non-synthetic customer in this organisation' using errcode='22023'; end if;
  if payer.user_id is not null and exists(select 1 from jsonb_array_elements(p_additional_holders) x(value) join public.club_customers c on c.id=(x.value->>'customer_id')::uuid and c.organisation_id=p_organisation_id where c.user_id=payer.user_id) then raise exception 'The payer and covered people must be distinct identities' using errcode='23505'; end if;
  select * into m from public.club_memberships where organisation_id=p_organisation_id and assignment_idempotency_key=key_value for update;
  if found then
    select * into contract from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id for share;
    if not found or m.product_id<>p_product_id or m.starts_at<>starts_value or m.ends_at<>ends_value or contract.responsible_payer_customer_id<>p_payer_customer_id or contract.agreed_amount_minor<>p_amount_minor or contract.frequency<>p_frequency or contract.paid_through_date<>p_paid_through_date then raise exception 'This request key was used for different contract terms' using errcode='23505'; end if;
    if (select count(*) from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id)<>extra_count+1
       or exists(select 1 from jsonb_array_elements(p_additional_holders) x(value) where not exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id) where h.organisation_id=p_organisation_id and h.membership_id=m.id and c.id=(x.value->>'customer_id')::uuid and h.coverage_role=x.value->>'coverage_role')) then raise exception 'This request key does not match the saved household roster' using errcode='23505'; end if;
    return jsonb_build_object('membership_id',m.id,'already_created',true,'provider_arrangement_created',false,'holder_count',extra_count+1);
  end if;
  if exists(select 1 from (select id customer_id,user_id from public.club_customers where organisation_id=p_organisation_id and id=p_payer_customer_id
      union all select c.id,c.user_id from jsonb_array_elements(p_additional_holders) x(value) join public.club_customers c on c.id=(x.value->>'customer_id')::uuid and c.organisation_id=p_organisation_id) selected
    join public.club_membership_holders h on h.organisation_id=p_organisation_id join public.club_memberships old on old.id=h.membership_id and old.organisation_id=h.organisation_id
    join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
      and (c.id=selected.customer_id or (selected.user_id is not null and c.user_id=selected.user_id))
    where old.status in ('active','paused') and old.ended_at is null and old.starts_at<ends_value and (old.ends_at is null or old.ends_at>starts_value)) then
    raise exception 'A selected person already has overlapping membership coverage. Use the existing membership conversion or household workflow.' using errcode='23505';
  end if;
  result:=public.club_assign_membership(p_organisation_id,p_product_id,p_payer_customer_id,'{}'::uuid[],starts_value,ends_value,'staff_assignment',key_value);
  select * into m from public.club_memberships where organisation_id=p_organisation_id and assignment_idempotency_key=key_value for update;
  if not found then raise exception 'Membership assignment did not persist a contract' using errcode='P0001'; end if;
  update public.club_membership_holders set coverage_role='adult' where organisation_id=p_organisation_id and membership_id=m.id and (customer_id=p_payer_customer_id or user_id=payer.user_id);
  if not found then raise exception 'The responsible payer could not be linked to the new membership' using errcode='P0001'; end if;
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,paid_through_date,agreed_amount_minor,currency,frequency,billing_state,terms_set_by,terms_set_at,imported,provider_reconciliation_state)
    values(m.id,p_organisation_id,case when product.name='Couples Membership' then 'couple' else 'family' end,p_payer_customer_id,p_paid_through_date,p_amount_minor,'GBP',p_frequency,'active',auth.uid(),now(),false,'not_required');
  for item in select value from jsonb_array_elements(p_additional_holders) loop perform public.club_set_membership_household_member(p_organisation_id,m.id,(item->>'customer_id')::uuid,'add',btrim(p_reason),item->>'coverage_role'); end loop;
  update public.club_customers set status='member',updated_at=now() where organisation_id=p_organisation_id and status='guest'
    and (id=p_payer_customer_id or id in (select (x.value->>'customer_id')::uuid from jsonb_array_elements(p_additional_holders) x(value)));
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership.shared_created','membership',m.id,btrim(p_reason),jsonb_build_object('product_id',p_product_id,'payer_customer_id',p_payer_customer_id,'amount_minor',p_amount_minor,'frequency',p_frequency,'starts_on',p_starts_on,'paid_through_date',p_paid_through_date,'provider_arrangement_created',false,'external_collection_changed',false));
  return jsonb_build_object('membership_id',m.id,'already_created',false,'provider_arrangement_created',false,'holder_count',extra_count+1);
end $$;

create or replace function public.club_convert_membership_to_shared_with_terms(
  p_organisation_id uuid,p_membership_id uuid,p_product_id uuid,p_payer_customer_id uuid,p_additional_customer_id uuid,p_coverage_role text,
  p_amount_minor integer,p_frequency text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
-- R12_SHARED_MEMBERSHIP_CONVERT_V1
declare m public.club_memberships%rowtype; p public.club_products%rowtype; contract public.club_membership_shared_contracts%rowtype; paid_through date;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Shared membership terms are not permitted' using errcode='42501'; end if;
  if p_amount_minor is null or p_amount_minor<1 or p_frequency is null or p_frequency not in ('weekly','monthly','quarterly','annual','other') or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then raise exception 'Complete the shared contract terms' using errcode='22023'; end if;
  select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' and archived_at is null for share;
  if not found or p.name not in ('Couples Membership','Family Membership') or not exists(select 1 from public.club_membership_product_rules r where r.organisation_id=p_organisation_id and r.product_id=p.id and r.shared_membership) then raise exception 'Choose a current shared membership product' using errcode='22023'; end if;
  if p.name='Family Membership' and not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.pricing_sensitive') then raise exception 'Sensitive Family pricing permission is required' using errcode='42501'; end if;
  if p.name='Couples Membership' and p_amount_minor<>p.price_minor then raise exception 'Couples Membership must use its authorised catalogue amount' using errcode='22023'; end if;
  if exists(select 1 from public.club_customers payer join public.club_customers additional on additional.id=p_additional_customer_id and additional.organisation_id=p_organisation_id
    where payer.id=p_payer_customer_id and payer.organisation_id=p_organisation_id and payer.user_id is not null and payer.user_id=additional.user_id) then raise exception 'The payer and covered person must be distinct identities' using errcode='23505'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status='cancelled' or m.ended_at is not null then raise exception 'A non-cancelled membership is required' using errcode='22023'; end if;
  paid_through:=case when m.ends_at is null then null else (m.ends_at at time zone 'Europe/London')::date-1 end;
  select * into contract from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id for update;
  if found then
    if m.product_id=p.id and contract.responsible_payer_customer_id=p_payer_customer_id and contract.agreed_amount_minor=p_amount_minor and contract.frequency=p_frequency and exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id) where h.organisation_id=p_organisation_id and h.membership_id=m.id and c.id=p_additional_customer_id) then return jsonb_build_object('membership_id',m.id,'already_converted',true,'paid_through_date',paid_through,'provider_arrangement_changed',false); end if;
    raise exception 'This membership already has a different shared contract' using errcode='23505';
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships other_membership on other_membership.id=h.membership_id and other_membership.organisation_id=h.organisation_id
    join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    join public.club_customers selected on selected.id=p_additional_customer_id and selected.organisation_id=p_organisation_id
    where h.organisation_id=p_organisation_id and other_membership.id<>m.id and (c.id=selected.id or (selected.user_id is not null and c.user_id=selected.user_id))
      and other_membership.status in ('active','paused') and other_membership.ended_at is null and other_membership.starts_at<coalesce(m.ends_at,'infinity'::timestamptz)
      and (other_membership.ends_at is null or other_membership.ends_at>m.starts_at)) then raise exception 'The additional person already has overlapping membership coverage' using errcode='23505'; end if;
  perform public.club_convert_membership_to_shared(p_organisation_id,p_membership_id,p_product_id,p_payer_customer_id,p_additional_customer_id,p_coverage_role,btrim(p_reason));
  -- Restore a verified paid-through boundary if the legacy fixed-term trigger reads an older import row.
  update public.club_memberships set starts_at=m.starts_at,ends_at=m.ends_at,status=m.status where id=m.id and organisation_id=p_organisation_id;
  update public.club_entitlement_grants set starts_at=m.starts_at,ends_at=m.ends_at where organisation_id=p_organisation_id and membership_id=m.id;
  update public.club_membership_holders set coverage_role='adult'
    where organisation_id=p_organisation_id and membership_id=m.id
      and (customer_id=p_payer_customer_id or user_id=(select user_id from public.club_customers where id=p_payer_customer_id and organisation_id=p_organisation_id));
  update public.club_membership_shared_contracts set agreed_amount_minor=p_amount_minor,currency='GBP',frequency=p_frequency,paid_through_date=paid_through,billing_state='active',terms_set_by=auth.uid(),terms_set_at=now(),updated_at=now()
    where organisation_id=p_organisation_id and membership_id=m.id returning * into contract;
  if not found then raise exception 'Shared contract terms were not saved' using errcode='P0001'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),'membership.shared_terms_set','membership',m.id,btrim(p_reason),jsonb_build_object('product_id',p.id,'amount_minor',p_amount_minor,'frequency',p_frequency,'paid_through_date',paid_through,'provider_arrangement_changed',false));
  return jsonb_build_object('membership_id',m.id,'already_converted',false,'paid_through_date',paid_through,'provider_arrangement_changed',false);
end $$;

create or replace function public.club_change_shared_membership_product(p_organisation_id uuid,p_membership_id uuid,p_product_id uuid,p_amount_minor integer,p_frequency text,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
-- R12_SHARED_MEMBERSHIP_PRODUCT_CHANGE_V1
declare m public.club_memberships%rowtype; old_contract public.club_membership_shared_contracts%rowtype; p public.club_products%rowtype; holder_count integer; paid_through date; old_status text; old_product_id uuid;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.pricing_sensitive') then raise exception 'Shared membership conversion is not permitted' using errcode='42501'; end if;
  if p_amount_minor is null or p_amount_minor<1 or p_frequency is null or p_frequency not in ('weekly','monthly','quarterly','annual','other') or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then raise exception 'Complete the agreed household terms and reason' using errcode='22023'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  select * into old_contract from public.club_membership_shared_contracts where membership_id=p_membership_id and organisation_id=p_organisation_id for update;
  if m.id is null or old_contract.membership_id is null or m.status='cancelled' or m.ended_at is not null then raise exception 'A non-cancelled shared membership is required' using errcode='P0002'; end if;
  select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' and archived_at is null for share;
  if not found or p.name not in ('Couples Membership','Family Membership') or not exists(select 1 from public.club_membership_product_rules r where r.organisation_id=p_organisation_id and r.product_id=p.id and r.shared_membership) then raise exception 'Choose a current shared membership product' using errcode='22023'; end if;
  if p.name='Couples Membership' and p_amount_minor<>p.price_minor then raise exception 'Couples Membership must use its authorised catalogue amount' using errcode='22023'; end if;
  if not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id
    and exists(select 1 from public.club_customers c where c.organisation_id=h.organisation_id and c.id=old_contract.responsible_payer_customer_id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id)))) then
    raise exception 'The recorded responsible payer is not covered by this household contract' using errcode='55000';
  end if;
  select count(*) into holder_count from public.club_membership_holders where organisation_id=p_organisation_id and membership_id=m.id;
  if p.name='Couples Membership' and holder_count>2 then raise exception 'Remove extra covered people before converting to Couples Membership' using errcode='22023'; end if;
  if coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false) or exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id) where h.organisation_id=p_organisation_id and h.membership_id=m.id and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then raise exception 'Synthetic acceptance memberships cannot be converted' using errcode='42501'; end if;
  if exists(select 1 from public.club_entitlement_usage u join public.club_entitlement_grants g on g.id=u.grant_id where g.organisation_id=p_organisation_id and g.membership_id=m.id) then raise exception 'Used membership benefits require individual review before conversion' using errcode='55000'; end if;
  if m.product_id=p.id and old_contract.agreed_amount_minor=p_amount_minor and old_contract.frequency=p_frequency then return jsonb_build_object('membership_id',m.id,'already_converted',true,'provider_arrangement_changed',false); end if;
  paid_through:=case when m.ends_at is null then null else (m.ends_at at time zone 'Europe/London')::date-1 end; old_status:=m.status; old_product_id:=m.product_id;
  update public.club_memberships set product_id=p.id where id=m.id and organisation_id=p_organisation_id;
  update public.club_memberships set starts_at=m.starts_at,ends_at=m.ends_at,status=old_status where id=m.id and organisation_id=p_organisation_id;
  delete from public.club_entitlement_grants where organisation_id=p_organisation_id and membership_id=m.id;
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select c.user_id,p_organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    join public.club_members cm on cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
    join public.club_product_entitlements e on e.organisation_id=p_organisation_id and e.product_id=p.id where h.organisation_id=p_organisation_id and h.membership_id=m.id;
  update public.club_membership_shared_contracts set arrangement_kind=case when p.name='Couples Membership' then 'couple' else 'family' end,agreed_amount_minor=p_amount_minor,currency='GBP',frequency=p_frequency,billing_state='active',paid_through_date=paid_through,terms_set_by=auth.uid(),terms_set_at=now(),updated_at=now() where organisation_id=p_organisation_id and membership_id=m.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),'membership.shared_product_changed','membership',m.id,btrim(p_reason),jsonb_build_object('previous_product_id',old_product_id,'product_id',p.id,'amount_minor',p_amount_minor,'frequency',p_frequency,'paid_through_date',paid_through,'provider_arrangement_changed',false));
  return jsonb_build_object('membership_id',m.id,'already_converted',false,'paid_through_date',paid_through,'provider_arrangement_changed',false);
end $$;

create or replace function public.club_convert_shared_membership_to_individual(p_organisation_id uuid,p_membership_id uuid,p_product_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
-- R12_SHARED_MEMBERSHIP_TO_INDIVIDUAL_V1
declare m public.club_memberships%rowtype; contract public.club_membership_shared_contracts%rowtype; p public.club_products%rowtype; payer public.club_customers%rowtype;
  holder_count integer; arrangement_count integer; holder_snapshot jsonb; old_product uuid;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Membership conversion is not permitted' using errcode='42501'; end if;
  if char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then raise exception 'Record why this membership is changing to an individual contract' using errcode='22023'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  select * into contract from public.club_membership_shared_contracts where membership_id=p_membership_id and organisation_id=p_organisation_id for update;
  if m.id is null or contract.membership_id is null or m.status='cancelled' or m.ended_at is not null then raise exception 'A non-cancelled shared membership is required' using errcode='P0002'; end if;
  select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' and archived_at is null for share;
  if not found or exists(select 1 from public.club_membership_product_rules r where r.organisation_id=p_organisation_id and r.product_id=p.id and r.shared_membership) then raise exception 'Choose a current individual membership product' using errcode='22023'; end if;
  select count(*) into holder_count from public.club_membership_holders where organisation_id=p_organisation_id and membership_id=m.id;
  if holder_count<>1 then raise exception 'Remove additional covered people first. The household contract cannot be converted while more than one person is covered.' using errcode='22023'; end if;
  select * into payer from public.club_customers where id=contract.responsible_payer_customer_id and organisation_id=p_organisation_id for share;
  if not found or coalesce((to_jsonb(payer)->>'acceptance_test')::boolean,false) or not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id and (h.customer_id=payer.id or (payer.user_id is not null and h.user_id=payer.user_id))) then raise exception 'The sole covered member must be the verified responsible payer' using errcode='55000'; end if;
  if exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id) where h.organisation_id=p_organisation_id and h.membership_id=m.id and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then raise exception 'Synthetic acceptance memberships cannot be converted' using errcode='42501'; end if;
  select count(*) into arrangement_count from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id;
  if arrangement_count>1 or exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id and a.customer_id is distinct from payer.id and not (payer.user_id is not null and a.user_id=payer.user_id)) then raise exception 'The current payer does not match the existing collection arrangement. Resolve payer ownership before conversion.' using errcode='55000'; end if;
  if exists(select 1 from public.club_entitlement_usage u join public.club_entitlement_grants g on g.id=u.grant_id where g.organisation_id=p_organisation_id and g.membership_id=m.id) then raise exception 'Used membership benefits require individual review before conversion' using errcode='55000'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('customer_id',c.id,'coverage_role',h.coverage_role) order by c.id),'[]'::jsonb) into holder_snapshot
    from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id) where h.organisation_id=p_organisation_id and h.membership_id=m.id;
  old_product:=m.product_id;
  update public.club_memberships set product_id=p.id where id=m.id and organisation_id=p_organisation_id;
  update public.club_memberships set starts_at=m.starts_at,ends_at=m.ends_at,status=m.status where id=m.id and organisation_id=p_organisation_id;
  delete from public.club_entitlement_grants where organisation_id=p_organisation_id and membership_id=m.id;
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select c.user_id,p_organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    join public.club_members cm on cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
    join public.club_product_entitlements e on e.organisation_id=p_organisation_id and e.product_id=p.id where h.organisation_id=p_organisation_id and h.membership_id=m.id;
  delete from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),'membership.shared_to_individual','membership',m.id,btrim(p_reason),jsonb_build_object('previous_product_id',old_product,'product_id',p.id,'previous_shared_contract',to_jsonb(contract),'covered_holders',holder_snapshot,'paid_through_preserved',true,'provider_arrangement_changed',false));
  return jsonb_build_object('membership_id',m.id,'paid_through_preserved',true,'provider_arrangement_changed',false);
end $$;

alter function public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text) owner to postgres;
alter function public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text) owner to postgres;
alter function public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text) owner to postgres;
alter function public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text) owner to postgres;
alter function public.club_search_membership_conversion_candidates(uuid,uuid,text,integer) owner to postgres;
revoke all on function public.club_search_membership_conversion_candidates(uuid,uuid,text,integer),public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text),public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text),public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text),public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.club_search_membership_conversion_candidates(uuid,uuid,text,integer),public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text),public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text),public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text),public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text) to authenticated;
do $postflight$ begin
  if not has_function_privilege('authenticated','public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)','execute') or has_function_privilege('anon','public.club_search_membership_conversion_candidates(uuid,uuid,text,integer)','execute')
     or not has_function_privilege('authenticated','public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)','execute') or has_function_privilege('anon','public.club_create_staff_shared_membership(uuid,uuid,uuid,jsonb,date,date,integer,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)','execute') or has_function_privilege('anon','public.club_convert_membership_to_shared_with_terms(uuid,uuid,uuid,uuid,uuid,text,integer,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)','execute') or has_function_privilege('anon','public.club_change_shared_membership_product(uuid,uuid,uuid,integer,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)','execute') or has_function_privilege('anon','public.club_convert_shared_membership_to_individual(uuid,uuid,uuid,text)','execute') then raise exception 'Shared membership workflow grants failed'; end if;
end $postflight$;
notify pgrst,'reload schema';
commit;
