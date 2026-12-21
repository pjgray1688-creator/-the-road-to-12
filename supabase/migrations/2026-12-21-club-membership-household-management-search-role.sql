-- Safe household picker search and holder role corrections. Forward-only.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_get_membership_household(uuid,uuid)') is null
     or to_regprocedure('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)') is null
     or to_regclass('public.club_member_import_identities') is null
     or to_regclass('public.club_membership_household_events') is null then
    raise exception 'Household management prerequisites are not installed';
  end if;
  if to_regclass('public.club_existing_member_payment_flows') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_provider_customer_identity_links') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_membership_product_rules') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regclass('public.club_audit_events') is null
     or to_regclass('public.club_members') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Member payment, identity, capability, or entitlement prerequisites are not installed';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_customers' and column_name='date_of_birth') then
    raise exception 'Customer date of birth is required for household member review';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_import_identities' and column_name='source_member_reference')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='product_id')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_holders' and column_name='coverage_role') then
    raise exception 'Source references, membership products, or household classifications are not installed';
  end if;
  if exists(select 1 from unnest(array[
      'status','starts_at','ends_at','product_id','end_requested_at','end_requested_by','end_reason','ended_at','ended_by'
    ]) required(column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name='club_memberships' and c.column_name=required.column_name))
    or exists(select 1 from unnest(array[
      'organisation_id','membership_id','customer_id','provider_type','collection_control','provider_authority_state','provider_subscription_reference','stripe_account_id','stripe_merchant_entity'
    ]) required(column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name='club_membership_billing_arrangements' and c.column_name=required.column_name))
    or exists(select 1 from unnest(array['organisation_id','actor_user_id','actor_role','action','target_type','target_id','reason','metadata','created_at']) required(column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name='club_audit_events' and c.column_name=required.column_name))
    or exists(select 1 from unnest(array['organisation_id','user_id','active','role']) required(column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name='club_members' and c.column_name=required.column_name)) then
    raise exception 'Membership cancellation or audit schema prerequisites are incomplete';
  end if;
end
$preflight$;

-- Reuse the existing card setup flow, allowing only a verified holder to create
-- a non-charging Setup Checkout for their own active non-household membership.
create or replace function public.club_prepare_existing_member_stripe_card_setup(
  p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; c public.club_customers%rowtype; a public.club_membership_billing_arrangements%rowtype;
  flow public.club_existing_member_payment_flows%rowtype; stripe_customer text;
begin
  if auth.uid() is null or (
    not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    and not exists(select 1 from public.club_membership_holders h join public.club_customers holder_customer
      on holder_customer.organisation_id=h.organisation_id and (holder_customer.id=h.customer_id or holder_customer.user_id=h.user_id)
      where h.organisation_id=p_organisation_id and h.membership_id=p_membership_id
        and holder_customer.id=p_customer_id and holder_customer.user_id=auth.uid())
  ) then raise exception 'Membership payment setup is not permitted' using errcode='42501'; end if;
  if length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'A valid request key is required' using errcode='22023'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership payments are unavailable' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id and status='active' for share;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if not found or m.id is null or c.id is null or not exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id and customer_id=c.id) then
    raise exception 'An existing active membership and its current billing arrangement are required' using errcode='22023';
  end if;
  if coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false) or coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false) then raise exception 'Synthetic acceptance members cannot create provider payment sessions' using errcode='42501'; end if;
  if exists(select 1 from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id) then raise exception 'Shared membership payment setup must be managed with its responsible payer' using errcode='22023'; end if;
  if c.user_id is distinct from auth.uid() and not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'A member can only set up their own payment method' using errcode='42501'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id and customer_id=c.id for share;
  select provider_customer_reference into stripe_customer from public.club_provider_customer_identity_links
    where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key='madhouse_franchise' and customer_id=c.id;
  insert into public.club_existing_member_payment_flows(organisation_id,membership_id,customer_id,action_kind,idempotency_key,stripe_customer_id,amount_minor,currency,frequency,next_due_at,created_by)
  values(p_organisation_id,m.id,c.id,'card_setup',p_idempotency_key,stripe_customer,a.amount_minor,a.currency,a.frequency,a.next_due_at,auth.uid())
  on conflict(organisation_id,action_kind,idempotency_key) do nothing returning * into flow;
  if flow.id is null then select * into flow from public.club_existing_member_payment_flows where organisation_id=p_organisation_id and action_kind='card_setup' and idempotency_key=p_idempotency_key for share; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_stripe_card_setup_staged','club_membership',m.id,jsonb_build_object('flow_id',flow.id,'status',flow.state,'membership_changed',false,'collection_started',false,'access_changed',false))
    on conflict do nothing;
  return jsonb_build_object('flow_id',flow.id,'state',flow.state,'customer_id',c.id,'customer_name',c.display_name,'customer_email',c.email,'stripe_customer_id',flow.stripe_customer_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'next_due_at',flow.next_due_at);
end $$;

create or replace function public.club_update_my_madhouse_date_of_birth(p_date_of_birth date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; customer_id uuid;
begin
  if auth.uid() is null or p_date_of_birth is null or p_date_of_birth>current_date or p_date_of_birth<date '1900-01-01' then
    raise exception 'Enter a valid date of birth' using errcode='22023';
  end if;
  select id into org_id from public.club_organisations where lower(slug)='madhouse-gym' and active;
  if org_id is null then raise exception 'Madhouse membership is unavailable' using errcode='42501'; end if;
  update public.club_customers set date_of_birth=p_date_of_birth,updated_at=now()
    where organisation_id=org_id and user_id=auth.uid() and status='member' returning id into customer_id;
  if customer_id is null then raise exception 'A linked Madhouse member account is required' using errcode='42501'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(org_id,auth.uid(),'member.date_of_birth_self_updated','customer',customer_id,jsonb_build_object('self_service',true,'value_logged',false));
  return jsonb_build_object('saved',true,'customer_id',customer_id);
end $$;

create or replace function public.club_list_my_madhouse_stripe_flows(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_customer_id uuid;
begin
  if auth.uid() is null or not exists(select 1 from public.club_organisations o where o.id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym') then
    raise exception 'Madhouse payment details are unavailable' using errcode='42501';
  end if;
  select c.id into v_customer_id from public.club_customers c
  where c.organisation_id=p_organisation_id and c.user_id=auth.uid() and c.status='member';
  if v_customer_id is null then raise exception 'A linked Madhouse member account is required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',f.id,'membership_id',f.membership_id,'state',f.state,'action_kind',f.action_kind,
    'payment_method_type',f.stripe_payment_method_type,'card_brand',f.stripe_payment_method_brand,
    'card_last4',f.stripe_payment_method_last4,'card_exp_month',f.stripe_card_exp_month,
    'card_exp_year',f.stripe_card_exp_year,'created_at',f.created_at,'updated_at',f.updated_at)
    order by f.created_at desc) from public.club_existing_member_payment_flows f
    join public.club_membership_holders h on h.organisation_id=f.organisation_id and h.membership_id=f.membership_id
      and (h.customer_id=v_customer_id or h.user_id=auth.uid())
    where f.organisation_id=p_organisation_id and f.customer_id=v_customer_id and f.action_kind='card_setup'
    and f.state in ('method_authorized','subscription_pending','active','replaced','expired','failed','cancelled')),'[]'::jsonb);
end $$;

create or replace function public.club_get_membership_household(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member relationships are not available' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_memberships m join public.club_membership_product_rules r on r.organisation_id=m.organisation_id and r.product_id=m.product_id where m.organisation_id=p_organisation_id and m.id=p_membership_id and r.shared_membership) then
    raise exception 'Shared membership not found' using errcode='P0002';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'customerId',c.id,'displayName',c.display_name,'email',c.email,'dateOfBirth',c.date_of_birth,'memberReference',refs.member_reference,
    'coverageRole',coalesce(h.coverage_role,'other'),
    'billingContact',exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=p_membership_id and (a.user_id=c.user_id or a.customer_id=c.id))) order by c.display_name)
    from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    left join lateral (select min(i.source_member_reference) member_reference from public.club_member_import_identities i where i.organisation_id=c.organisation_id and i.customer_id=c.id) refs on true
    where h.organisation_id=p_organisation_id and h.membership_id=p_membership_id),'[]'::jsonb);
end $$;

create or replace function public.club_search_membership_household_candidates(p_organisation_id uuid,p_membership_id uuid,p_query text,p_limit integer default 20)
returns setof jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare q text:=lower(btrim(coalesce(p_query,''))); shared boolean;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Household candidate search is not permitted' using errcode='42501';
  end if;
  if char_length(q) not between 2 and 100 or p_limit is null or p_limit not between 1 and 20 then raise exception 'Search must contain 2–100 characters and return at most 20 people' using errcode='22023'; end if;
  select coalesce(r.shared_membership,false) into shared from public.club_memberships m join public.club_membership_product_rules r on r.product_id=m.product_id and r.organisation_id=m.organisation_id where m.organisation_id=p_organisation_id and m.id=p_membership_id;
  if not coalesce(shared,false) then raise exception 'Household search is only available for a shared membership' using errcode='22023'; end if;
  return query
  select jsonb_build_object('customerId',c.id,'displayName',c.display_name,'email',c.email,'dateOfBirth',c.date_of_birth,'memberReference',refs.member_reference)
  from public.club_customers c
  left join lateral (select min(i.source_member_reference) member_reference,
    bool_or(lower(i.source_member_reference)=q) exact_reference,
    bool_or(lower(i.source_member_reference) like '%'||q||'%') reference_match
    from public.club_member_import_identities i where i.organisation_id=c.organisation_id and i.customer_id=c.id) refs on true
  where c.organisation_id=p_organisation_id
    and (lower(c.display_name) like '%'||q||'%' or lower(coalesce(c.email,'')) like '%'||q||'%' or coalesce(refs.reference_match,false))
    and not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=p_membership_id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id)))
    and c.status in ('member','customer')
    and not coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)
    and not exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=p_organisation_id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
        and coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false))
  order by coalesce(refs.exact_reference,false) desc, c.display_name
  limit p_limit;
end $$;

-- Extend the canonical audited household operation with role-only updates.
alter table public.club_membership_household_events drop constraint if exists club_membership_household_events_action_check;
alter table public.club_membership_household_events add constraint club_membership_household_events_action_check check(action in ('added','removed','role_updated'));
create or replace function public.club_set_membership_household_member(p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_action text,p_reason text,p_coverage_role text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; c public.club_customers%rowtype; h public.club_membership_holders%rowtype; holder_count integer; shared boolean;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Membership household updates are not permitted' using errcode='42501'; end if;
  if p_action is null or p_action not in ('add','remove','update_role') or p_coverage_role is null or p_coverage_role not in ('adult','child','other') or nullif(btrim(p_reason),'') is null or char_length(btrim(p_reason)) not between 3 and 500 then raise exception 'Choose an action, covered-person role and short reason' using errcode='22023'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Membership not found' using errcode='P0002'; end if;
  select coalesce(r.shared_membership,false) into shared from public.club_membership_product_rules r where r.product_id=m.product_id and r.organisation_id=m.organisation_id;
  if not coalesce(shared,false) then raise exception 'Household controls are only available for shared memberships' using errcode='22023'; end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if not found then raise exception 'Family member is not in this organisation' using errcode='P0002'; end if;
  select * into h from public.club_membership_holders x where x.membership_id=m.id and x.organisation_id=p_organisation_id and (x.customer_id=c.id or (c.user_id is not null and x.user_id=c.user_id)) limit 1 for update;
  if p_action='add' then
    if found then raise exception 'This person is already on the membership' using errcode='23505'; end if;
    if c.user_id is not null and not exists(select 1 from public.club_members cm where cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active) then raise exception 'The linked account is not an active member of this organisation' using errcode='22023'; end if;
    insert into public.club_membership_holders(id,membership_id,organisation_id,user_id,customer_id,coverage_role) values(gen_random_uuid(),m.id,p_organisation_id,c.user_id,case when c.user_id is null then c.id else null end,p_coverage_role);
    if c.user_id is not null then
      insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
      select c.user_id,m.organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source from public.club_product_entitlements e where e.product_id=m.product_id
      and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=m.id and g.user_id=c.user_id and g.entitlement_key=e.entitlement_key);
    end if;
  elsif p_action='update_role' then
    if not found then raise exception 'This person is not on the membership' using errcode='P0002'; end if;
    update public.club_membership_holders set coverage_role=p_coverage_role where id=h.id and organisation_id=p_organisation_id;
  else
    if not found then raise exception 'This person is not on the membership' using errcode='P0002'; end if;
    select count(*) into holder_count from public.club_membership_holders where membership_id=m.id and organisation_id=p_organisation_id;
    if holder_count<=1 then raise exception 'A membership must keep at least one holder' using errcode='22023'; end if;
    if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id and (a.customer_id=c.id or a.user_id=c.user_id)) then raise exception 'This person is the recorded billing contact. Resolve billing ownership before removing them.' using errcode='22023'; end if;
    if c.user_id is not null then update public.club_entitlement_grants set ends_at=least(coalesce(ends_at,now()),now()) where organisation_id=p_organisation_id and membership_id=m.id and user_id=c.user_id and (ends_at is null or ends_at>now()); end if;
    delete from public.club_membership_holders where id=h.id;
  end if;
  insert into public.club_membership_household_events(organisation_id,membership_id,customer_id,actor_user_id,action,reason) values(p_organisation_id,m.id,c.id,auth.uid(),case p_action when 'add' then 'added' when 'remove' then 'removed' else 'role_updated' end,btrim(p_reason));
  return jsonb_build_object('membership_id',m.id,'customer_id',c.id,'action',p_action,'coverage_role',p_coverage_role);
end $$;
revoke all on function public.club_get_membership_household(uuid,uuid),public.club_search_membership_household_candidates(uuid,uuid,text,integer),public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text),public.club_update_my_madhouse_date_of_birth(date) from public,anon;
grant execute on function public.club_get_membership_household(uuid,uuid),public.club_search_membership_household_candidates(uuid,uuid,text,integer),public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text),public.club_update_my_madhouse_date_of_birth(date) to authenticated;
revoke all on function public.club_list_my_madhouse_stripe_flows(uuid) from public,anon;
grant execute on function public.club_list_my_madhouse_stripe_flows(uuid) to authenticated;
revoke all on function public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text) to authenticated;

-- Persist a confirmed cancellation with its prior expiry so a future Stripe
-- cancellation can be reversed without guessing the former paid-through date.
create or replace function public.club_record_madhouse_stripe_cancellation(
  p_organisation_id uuid,p_membership_id uuid,p_subscription_id text,p_stripe_account_id text,
  p_effective_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; a public.club_membership_billing_arrangements%rowtype;
  original_ends_at timestamptz; existing_event public.club_audit_events%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Membership cancellation is not permitted' using errcode='42501'; end if;
  if p_effective_at is null or p_effective_at<=now() or nullif(btrim(p_reason),'') is null or char_length(btrim(p_reason)) not between 8 and 500 then raise exception 'A future end date and clear reason are required' using errcode='22023'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership cancellation is unavailable' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status<>'active' or coalesce((to_jsonb(m)->>'acceptance_test')::boolean,false) then raise exception 'An ordinary active Madhouse membership is required' using errcode='22023'; end if;
  if m.ends_at is not null and p_effective_at>m.ends_at then raise exception 'Cancellation cannot extend paid-through membership access' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id and provider_type='stripe' and collection_control='r12' and provider_authority_state='active' and provider_subscription_reference=p_subscription_id and stripe_account_id=p_stripe_account_id and stripe_merchant_entity='madhouse_franchise' for update;
  if not found or p_subscription_id !~ '^sub_[A-Za-z0-9]+$' or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$' then raise exception 'The active Madhouse Stripe arrangement could not be verified' using errcode='23514'; end if;
  if exists(select 1 from public.club_customers c where c.organisation_id=p_organisation_id and c.id=a.customer_id and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then raise exception 'Synthetic acceptance members cannot change provider arrangements' using errcode='42501'; end if;
  select * into existing_event from public.club_audit_events where organisation_id=p_organisation_id and target_type='membership' and target_id=m.id and action='membership.stripe_cancellation_scheduled' and metadata->>'provider_subscription_reference'=p_subscription_id and (metadata->>'effective_at')::timestamptz=p_effective_at order by created_at desc limit 1;
  if found then return jsonb_build_object('recorded',true,'already_recorded',true,'membership_id',m.id,'effective_at',p_effective_at); end if;
  if exists(select 1 from public.club_audit_events e where e.organisation_id=p_organisation_id and e.target_type='membership' and e.target_id=m.id and e.action='membership.stripe_cancellation_scheduled' and e.metadata->>'provider_confirmed'='true' and not exists(select 1 from public.club_audit_events r where r.organisation_id=e.organisation_id and r.target_type='membership' and r.target_id=e.target_id and r.action='membership.stripe_cancellation_reversed' and r.metadata->>'scheduled_event_id'=e.id::text)) then raise exception 'Reverse the existing scheduled Stripe cancellation before changing its date' using errcode='23514'; end if;
  original_ends_at:=m.ends_at;
  perform public.club_end_membership(p_organisation_id,m.id,p_effective_at,'cancelled',btrim(p_reason));
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  select p_organisation_id,auth.uid(),cm.role,'membership.stripe_cancellation_scheduled','membership',m.id,btrim(p_reason),
    jsonb_build_object('provider_subscription_reference',p_subscription_id,'stripe_account_id',p_stripe_account_id,'effective_at',p_effective_at,'previous_ends_at',original_ends_at,'provider_confirmed',true)
  from public.club_members cm where cm.organisation_id=p_organisation_id and cm.user_id=auth.uid() and cm.active limit 1;
  return jsonb_build_object('recorded',true,'membership_id',m.id,'effective_at',p_effective_at,'previous_ends_at',original_ends_at);
end $$;

create or replace function public.club_get_scheduled_madhouse_stripe_cancellation(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; scheduled public.club_audit_events%rowtype; effective_at timestamptz;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership cancellation review is not permitted' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id;
  if not found or m.status<>'active' then return jsonb_build_object('available',false); end if;
  select * into scheduled from public.club_audit_events where organisation_id=p_organisation_id and target_type='membership' and target_id=m.id and action='membership.stripe_cancellation_scheduled' and metadata->>'provider_confirmed'='true' order by created_at desc limit 1;
  if not found or not (scheduled.metadata ? 'previous_ends_at') then return jsonb_build_object('available',false); end if;
  effective_at:=(scheduled.metadata->>'effective_at')::timestamptz;
  if effective_at<=now() or m.ends_at is distinct from effective_at or exists(select 1 from public.club_audit_events r where r.organisation_id=p_organisation_id and r.target_type='membership' and r.target_id=m.id and r.action='membership.stripe_cancellation_reversed' and r.metadata->>'scheduled_event_id'=scheduled.id::text) then return jsonb_build_object('available',false); end if;
  return jsonb_build_object('available',true,'provider_subscription_reference',scheduled.metadata->>'provider_subscription_reference','stripe_account_id',scheduled.metadata->>'stripe_account_id','effective_at',effective_at);
end $$;

create or replace function public.club_reverse_madhouse_stripe_cancellation(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; scheduled public.club_audit_events%rowtype; reversed public.club_audit_events%rowtype;
  original_ends_at timestamptz; effective_at timestamptz; subscription_id text; account_id text; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then raise exception 'Membership cancellation reversal is not permitted' using errcode='42501'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership cancellation is unavailable' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status<>'active' then raise exception 'Only a still-active scheduled membership cancellation can be reversed' using errcode='22023'; end if;
  select * into scheduled from public.club_audit_events where organisation_id=p_organisation_id and target_type='membership' and target_id=m.id and action='membership.stripe_cancellation_scheduled' and metadata->>'provider_confirmed'='true' order by created_at desc limit 1;
  if not found or not (scheduled.metadata ? 'previous_ends_at') then raise exception 'No reversible provider-confirmed Stripe cancellation was found' using errcode='P0002'; end if;
  select * into reversed from public.club_audit_events where organisation_id=p_organisation_id and target_type='membership' and target_id=m.id and action='membership.stripe_cancellation_reversed' and metadata->>'scheduled_event_id'=scheduled.id::text order by created_at desc limit 1;
  if found then return jsonb_build_object('reversed',true,'already_reversed',true,'membership_id',m.id); end if;
  effective_at:=(scheduled.metadata->>'effective_at')::timestamptz;
  if effective_at<=now() or m.ends_at is distinct from effective_at then raise exception 'The cancellation is due, already changed, or no longer matches the reviewed membership boundary' using errcode='40001'; end if;
  subscription_id:=scheduled.metadata->>'provider_subscription_reference'; account_id:=scheduled.metadata->>'stripe_account_id';
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id and provider_type='stripe' and collection_control='r12' and provider_authority_state='active' and provider_subscription_reference=subscription_id and stripe_account_id=account_id and stripe_merchant_entity='madhouse_franchise' for update;
  if not found then raise exception 'The active Stripe arrangement no longer matches the scheduled cancellation' using errcode='23514'; end if;
  original_ends_at:=nullif(scheduled.metadata->>'previous_ends_at','')::timestamptz;
  update public.club_memberships set ends_at=original_ends_at,end_requested_at=null,end_requested_by=null,end_reason=null,ended_at=null,ended_by=null,status='active' where id=m.id and organisation_id=p_organisation_id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  select p_organisation_id,auth.uid(),cm.role,'membership.stripe_cancellation_reversed','membership',m.id,'Provider-confirmed future cancellation reversed',jsonb_build_object('scheduled_event_id',scheduled.id,'provider_subscription_reference',subscription_id,'restored_ends_at',original_ends_at,'provider_cancellation_cleared',true)
  from public.club_members cm where cm.organisation_id=p_organisation_id and cm.user_id=auth.uid() and cm.active limit 1;
  return jsonb_build_object('reversed',true,'membership_id',m.id,'restored_ends_at',original_ends_at);
end $$;

revoke all on function public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text),public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid),public.club_reverse_madhouse_stripe_cancellation(uuid,uuid) from public,anon;
grant execute on function public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text),public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid),public.club_reverse_madhouse_stripe_cancellation(uuid,uuid) to authenticated;

do $postflight$
begin
  if to_regprocedure('public.club_search_membership_household_candidates(uuid,uuid,text,integer)') is null then raise exception 'Household search was not installed'; end if;
  if position('update_role' in pg_get_functiondef('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)'::regprocedure))=0 then raise exception 'Household role updates were not installed'; end if;
  if has_function_privilege('anon','public.club_search_membership_household_candidates(uuid,uuid,text,integer)','EXECUTE') then raise exception 'Anonymous household search must remain denied'; end if;
  if has_function_privilege('anon','public.club_update_my_madhouse_date_of_birth(date)','EXECUTE') then raise exception 'Anonymous date-of-birth updates must remain denied'; end if;
  if has_function_privilege('anon','public.club_list_my_madhouse_stripe_flows(uuid)','EXECUTE') or not has_function_privilege('authenticated','public.club_list_my_madhouse_stripe_flows(uuid)','EXECUTE') then raise exception 'Member payment-method read grants are invalid'; end if;
  if has_function_privilege('anon','public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)','EXECUTE') or not has_function_privilege('authenticated','public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text)','EXECUTE') then raise exception 'Member-owned Stripe setup grants are invalid'; end if;
  if to_regprocedure('public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)') is null or to_regprocedure('public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)') is null or to_regprocedure('public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)') is null or has_function_privilege('anon','public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)','EXECUTE') or has_function_privilege('anon','public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE') or has_function_privilege('anon','public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE') or not has_function_privilege('authenticated','public.club_record_madhouse_stripe_cancellation(uuid,uuid,text,text,timestamptz,text)','EXECUTE') or not has_function_privilege('authenticated','public.club_get_scheduled_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE') or not has_function_privilege('authenticated','public.club_reverse_madhouse_stripe_cancellation(uuid,uuid)','EXECUTE') then raise exception 'Provider-confirmed cancellation reversal safeguards are missing'; end if;
end
$postflight$;
notify pgrst, 'reload schema';
commit;
