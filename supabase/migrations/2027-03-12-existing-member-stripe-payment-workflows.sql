-- Existing-member Stripe card authorisation, optional recurring activation and
-- obligation checkout. No subscription or payment is created by these SQL RPCs.
begin;

alter table public.club_membership_schedule_imports
  add column if not exists source_manifest jsonb not null default '{}'::jsonb;

create or replace function public.club_stage_clubmanager_recurring_evidence(
  p_organisation_id uuid,p_source_name text,p_source_fingerprint text,p_source_manifest jsonb,p_rows jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_import public.club_membership_schedule_imports%rowtype; v_row jsonb; v_manifest jsonb; v_index integer:=0; v_org public.club_organisations%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership schedule import is not permitted' using errcode='42501'; end if;
  if p_source_fingerprint !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)<1 or jsonb_array_length(p_rows)>10000
    or jsonb_typeof(p_source_manifest)<>'array' or jsonb_array_length(p_source_manifest)<1 or jsonb_array_length(p_source_manifest)>20 then raise exception 'Invalid Club Manager evidence batch' using errcode='22023'; end if;
  select * into v_org from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym' for share;
  if not found then raise exception 'Madhouse membership schedule import is unavailable' using errcode='42501'; end if;
  for v_manifest in select value from jsonb_array_elements(p_source_manifest) loop
    if coalesce(v_manifest->>'branchId','') not in ('29650','42925')
      or (v_manifest->>'venue'='Rotherham' and coalesce(v_manifest->>'branchId','')<>'29650')
      or (v_manifest->>'venue'='Carlton' and coalesce(v_manifest->>'branchId','')<>'42925')
      or coalesce(v_manifest->>'venue','') not in ('Rotherham','Carlton')
      or coalesce(v_manifest->>'sha256','') !~ '^[a-f0-9]{64}$'
      or nullif(v_manifest->>'extractedAt','') is null
      or nullif(v_manifest->>'source','') is null then raise exception 'Club Manager source provenance is invalid' using errcode='22023'; end if;
  end loop;
  insert into public.club_membership_schedule_imports(organisation_id,source_name,source_fingerprint,source_row_count,staged_by,source_manifest)
    values(p_organisation_id,left(btrim(p_source_name),200),p_source_fingerprint,jsonb_array_length(p_rows),auth.uid(),p_source_manifest)
    on conflict(organisation_id,source_fingerprint) do nothing returning * into v_import;
  if v_import.id is null then
    select * into v_import from public.club_membership_schedule_imports where organisation_id=p_organisation_id and source_fingerprint=p_source_fingerprint;
    return jsonb_build_object('duplicate',true,'import_id',v_import.id,'status',v_import.status,'rows',v_import.source_row_count);
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index:=v_index+1;
    if coalesce(v_row->>'organisationId','')<>p_organisation_id::text
      or coalesce(v_row->>'sourceScheduleId','')='' or coalesce(v_row->>'fingerprint','') !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(v_row->'schedule')<>'object' or jsonb_typeof(coalesce(v_row->'validationIssues','[]'::jsonb))<>'array'
      or jsonb_typeof(coalesce(v_row->'reviewExclusions','[]'::jsonb))<>'array' then raise exception 'Club Manager recurrence row is invalid' using errcode='22023'; end if;
    insert into public.club_membership_schedule_import_rows(import_id,organisation_id,source_row_number,source_schedule_reference,row_fingerprint,schedule_data,validation_issues,review_exclusions)
      values(v_import.id,p_organisation_id,v_index,left(v_row->>'sourceScheduleId',200),v_row->>'fingerprint',v_row->'schedule',coalesce(v_row->'validationIssues','[]'::jsonb),coalesce(v_row->'reviewExclusions','[]'::jsonb));
  end loop;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'clubmanager_recurring_evidence_staged','membership_schedule_import',v_import.id,
      jsonb_build_object('fingerprint',p_source_fingerprint,'rows',v_index,'sources',jsonb_array_length(p_source_manifest),'source_manifest',p_source_manifest,'collections_activated',false,'obligations_created',false));
  return jsonb_build_object('duplicate',false,'import_id',v_import.id,'status',v_import.status,'rows',v_index);
end; $$;
revoke all on function public.club_stage_clubmanager_recurring_evidence(uuid,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.club_stage_clubmanager_recurring_evidence(uuid,text,text,jsonb,jsonb) to authenticated;

do $preflight$
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_billing_payments') is null
     or to_regclass('public.club_provider_customer_identity_links') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Existing-member Stripe payment workflow prerequisites are missing';
  end if;
end;
$preflight$;

create table if not exists public.club_existing_member_payment_flows (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  membership_id uuid not null,
  customer_id uuid not null,
  obligation_id uuid,
  action_kind text not null check (action_kind in ('card_setup','obligation_payment')),
  state text not null default 'pending' check (state in ('pending','method_authorized','subscription_pending','active','paid','failed','expired','cancelled')),
  idempotency_key text not null check (length(btrim(idempotency_key)) between 8 and 160),
  stripe_merchant_entity text not null default 'madhouse_franchise' check (stripe_merchant_entity='madhouse_franchise'),
  stripe_account_id text check (stripe_account_id is null or stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  stripe_customer_id text check (stripe_customer_id is null or stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  stripe_checkout_session_id text,
  stripe_setup_intent_id text,
  stripe_payment_intent_id text,
  stripe_payment_method_id text,
  stripe_subscription_id text,
  checkout_url text,
  amount_minor integer check (amount_minor is null or amount_minor>0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  frequency text check (frequency is null or frequency in ('weekly','monthly','quarterly','annual','other')),
  next_due_at timestamptz,
  collection_stop_evidence text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key (customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  foreign key (obligation_id,organisation_id) references public.club_membership_billing_obligations(id,organisation_id) on delete restrict,
  unique (organisation_id,action_kind,idempotency_key),
  unique (stripe_account_id,stripe_checkout_session_id),
  unique (stripe_account_id,stripe_setup_intent_id),
  unique (stripe_account_id,stripe_payment_intent_id),
  unique (stripe_account_id,stripe_subscription_id),
  check ((action_kind='obligation_payment')=(obligation_id is not null))
);
create index if not exists club_existing_member_payment_flows_member_idx
  on public.club_existing_member_payment_flows(organisation_id,membership_id,created_at desc);
create unique index if not exists club_existing_member_pending_obligation_checkout_uq
  on public.club_existing_member_payment_flows(organisation_id,obligation_id)
  where action_kind='obligation_payment' and state in ('pending','paid');
alter table public.club_existing_member_payment_flows enable row level security;
revoke all on public.club_existing_member_payment_flows from public,anon,authenticated;

create table if not exists public.club_existing_member_stripe_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  flow_id uuid not null references public.club_existing_member_payment_flows(id) on delete restrict,
  stripe_event_id text not null,
  event_type text not null,
  recorded_at timestamptz not null default now(),
  unique(stripe_event_id), unique(flow_id,stripe_event_id)
);
alter table public.club_existing_member_stripe_events enable row level security;
revoke all on public.club_existing_member_stripe_events from public,anon,authenticated;

create or replace function public.club_prepare_existing_member_stripe_card_setup(
  p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; c public.club_customers%rowtype; a public.club_membership_billing_arrangements%rowtype;
  flow public.club_existing_member_payment_flows%rowtype; stripe_customer text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership billing management is not permitted' using errcode='42501'; end if;
  if length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'A valid request key is required' using errcode='22023'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership payments are unavailable' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id and status='active' for share;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if not found or m.id is null or c.id is null or not exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id and customer_id=c.id) then
    raise exception 'An existing active membership and its current billing arrangement are required' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id) then raise exception 'Shared membership billing must be managed with its responsible payer' using errcode='22023'; end if;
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
end; $$;

create or replace function public.club_prepare_existing_member_obligation_checkout(
  p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_obligation_id uuid,p_collection_clear_evidence text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; c public.club_customers%rowtype; o public.club_membership_billing_obligations%rowtype;
  a public.club_membership_billing_arrangements%rowtype; flow public.club_existing_member_payment_flows%rowtype; amount_due integer; stripe_customer text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then raise exception 'Membership payment collection is not permitted' using errcode='42501'; end if;
  if length(btrim(coalesce(p_collection_clear_evidence,''))) not between 10 and 500 or length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'Collection clearance evidence and a request key are required' using errcode='22023'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership payments are unavailable' using errcode='42501'; end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for share;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  select * into o from public.club_membership_billing_obligations where id=p_obligation_id and organisation_id=p_organisation_id and membership_id=p_membership_id and customer_id=p_customer_id for update;
  if m.id is null or c.id is null or o.id is null or o.state not in ('due','failed','grace','overdue','retry_scheduled') or o.provider_payment_reference is not null then raise exception 'This membership obligation is not available for one-off payment or already has provider activity' using errcode='22023'; end if;
  if exists(select 1 from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id) then raise exception 'Shared membership obligations must be managed with their responsible payer' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where id=o.arrangement_id and organisation_id=p_organisation_id for share;
  if a.provider_type in ('stripe','gocardless') and (coalesce(a.provider_authority_state,'unknown') not in ('cancelled','expired','failed','replaced') or coalesce(a.collection_status,'unknown') not in ('blocked','action_required')) then
    raise exception 'Stop the current provider arrangement and reconcile its final scheduled obligation before creating a one-off payment link' using errcode='22023';
  end if;
  select provider_customer_reference into stripe_customer from public.club_provider_customer_identity_links
    where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key='madhouse_franchise' and customer_id=c.id;
  select greatest(0,o.amount_minor-coalesce(sum(p.amount_minor),0))::integer into amount_due from public.club_membership_billing_payments p where p.obligation_id=o.id and p.organisation_id=p_organisation_id;
  if amount_due<=0 then raise exception 'This obligation has no outstanding balance' using errcode='22023'; end if;
  insert into public.club_existing_member_payment_flows(organisation_id,membership_id,customer_id,obligation_id,action_kind,idempotency_key,stripe_customer_id,amount_minor,currency,frequency,next_due_at,collection_stop_evidence,created_by)
  values(p_organisation_id,m.id,c.id,o.id,'obligation_payment',p_idempotency_key,stripe_customer,amount_due,o.currency,o.frequency,o.next_due_at,btrim(p_collection_clear_evidence),auth.uid())
  on conflict(organisation_id,action_kind,idempotency_key) do nothing returning * into flow;
  if flow.id is null then select * into flow from public.club_existing_member_payment_flows where organisation_id=p_organisation_id and action_kind='obligation_payment' and idempotency_key=p_idempotency_key for share; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),'membership_obligation_stripe_checkout_staged','membership_billing_obligation',o.id,left(btrim(p_collection_clear_evidence),500),jsonb_build_object('flow_id',flow.id,'amount_minor',amount_due,'currency',o.currency,'collection_started',false,'access_changed',false));
  return jsonb_build_object('flow_id',flow.id,'state',flow.state,'customer_id',c.id,'customer_name',c.display_name,'customer_email',c.email,'stripe_customer_id',flow.stripe_customer_id,'membership_id',m.id,'obligation_id',o.id,'amount_minor',amount_due,'currency',o.currency,'frequency',o.frequency,'next_due_at',o.next_due_at,'description','Madhouse membership payment');
end; $$;

create or replace function public.club_store_existing_member_stripe_resource(
  p_flow_id uuid,p_stripe_account_id text,p_checkout_session_id text,p_checkout_url text,p_customer_id text default null,p_setup_intent_id text default null,p_payment_intent_id text default null,p_subscription_id text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype;
begin
  if auth.role()<>'service_role' or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$' or p_checkout_session_id !~ '^cs_' or p_checkout_url !~ '^https://checkout\.stripe\.com/' then raise exception 'Stripe resource persistence is not permitted' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id for update;
  if not found or (flow.stripe_account_id is not null and flow.stripe_account_id<>p_stripe_account_id) then raise exception 'Payment setup resource is unavailable' using errcode='42501'; end if;
  if flow.stripe_checkout_session_id is not null and flow.stripe_checkout_session_id<>p_checkout_session_id then return jsonb_build_object('ignored',true); end if;
  if flow.stripe_customer_id is not null and p_customer_id is not null and flow.stripe_customer_id<>p_customer_id then raise exception 'Stripe customer does not match the verified membership identity' using errcode='22023'; end if;
  update public.club_existing_member_payment_flows set stripe_account_id=p_stripe_account_id,stripe_checkout_session_id=p_checkout_session_id,checkout_url=p_checkout_url,
    stripe_customer_id=coalesce(stripe_customer_id,p_customer_id),stripe_setup_intent_id=coalesce(p_setup_intent_id,stripe_setup_intent_id),stripe_payment_intent_id=coalesce(p_payment_intent_id,stripe_payment_intent_id),stripe_subscription_id=coalesce(p_subscription_id,stripe_subscription_id),updated_at=now()
    where id=flow.id returning * into flow;
  return jsonb_build_object('stored',true,'flow_id',flow.id,'state',flow.state,'checkout_url',flow.checkout_url);
end; $$;

create or replace function public.club_prepare_existing_member_stripe_subscription_activation(
  p_organisation_id uuid,p_flow_id uuid,p_collection_stop_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership billing management is not permitted' using errcode='42501'; end if;
  if length(btrim(coalesce(p_collection_stop_evidence,''))) not between 10 and 500 then raise exception 'Record verified external collection stop and cutoff evidence' using errcode='22023'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id and action_kind='card_setup' for update;
  if not found or flow.state not in ('method_authorized','subscription_pending') or flow.stripe_payment_method_id is null or flow.stripe_customer_id is null then raise exception 'A signed member card authorisation is required before recurring activation' using errcode='22023'; end if;
  if flow.next_due_at<now()+interval '48 hours' then raise exception 'The next due date is too close for a safe recurring handover; reconcile the current obligation first' using errcode='22023'; end if;
  if exists(select 1 from public.club_membership_billing_obligations where organisation_id=p_organisation_id and membership_id=flow.membership_id and state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')) then raise exception 'Resolve or reconcile the current membership obligation before activation' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id for update;
  if not found or a.amount_minor<>flow.amount_minor or a.currency<>flow.currency or a.frequency<>flow.frequency or a.next_due_at<>flow.next_due_at then raise exception 'Agreed billing terms changed; create a new setup and review the current membership' using errcode='40001'; end if;
  if a.provider_type in ('stripe','gocardless') and coalesce(a.provider_authority_state,'unknown') not in ('cancelled','expired','failed','replaced') then
    raise exception 'The existing Stripe or GoCardless authority is not confirmed stopped; prevent overlapping collections before activation' using errcode='22023';
  end if;
  if flow.state='method_authorized' then
    update public.club_existing_member_payment_flows set state='subscription_pending',collection_stop_evidence=left(btrim(p_collection_stop_evidence),500),updated_at=now() where id=flow.id returning * into flow;
  end if;
  return jsonb_build_object('flow_id',flow.id,'membership_id',flow.membership_id,'customer_id',flow.customer_id,'stripe_customer_id',flow.stripe_customer_id,'stripe_payment_method_id',flow.stripe_payment_method_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'next_due_at',flow.next_due_at,'state',flow.state,'stripe_checkout_session_id',flow.stripe_checkout_session_id,'checkout_url',flow.checkout_url);
end; $$;

create or replace function public.club_record_existing_member_stripe_event(
  p_flow_id uuid,p_stripe_event_id text,p_event_type text,p_occurred_at timestamptz,p_stripe_account_id text,
  p_checkout_session_id text default null,p_customer_id text default null,p_setup_intent_id text default null,
  p_payment_intent_id text default null,p_payment_method_id text default null,p_subscription_id text default null,
  p_payment_status text default null,p_amount_minor integer default null,p_currency text default null,
  p_consent_amount_minor integer default null,p_consent_currency text default null,p_consent_frequency text default null,p_consent_next_due_epoch bigint default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype; o public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' or p_stripe_event_id !~ '^evt_' or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$' or p_occurred_at is null
     or p_event_type not in ('setup_intent.succeeded','checkout.session.async_payment_succeeded','checkout.session.completed','customer.subscription.created','customer.subscription.updated','customer.subscription.deleted') then raise exception 'Stripe payment event is invalid' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id for update;
  if not found or flow.stripe_account_id is distinct from p_stripe_account_id then raise exception 'Stripe event account does not match the member payment flow' using errcode='42501'; end if;
  if exists(select 1 from public.club_existing_member_stripe_events where stripe_event_id=p_stripe_event_id) then return jsonb_build_object('duplicate',true,'state',flow.state); end if;
  if p_customer_id is not null and flow.stripe_customer_id is not null and p_customer_id<>flow.stripe_customer_id then raise exception 'Stripe customer identity conflicts with the reviewed member' using errcode='22023'; end if;
  if p_checkout_session_id is not null and flow.stripe_checkout_session_id is distinct from p_checkout_session_id then raise exception 'Checkout session does not match this member action' using errcode='22023'; end if;
  if flow.action_kind='card_setup' and p_event_type='setup_intent.succeeded' then
    if p_setup_intent_id is null or p_payment_method_id !~ '^pm_' or p_customer_id is null or p_payment_status is distinct from 'succeeded'
      or p_consent_amount_minor is distinct from flow.amount_minor or upper(coalesce(p_consent_currency,'')) is distinct from flow.currency
      or p_consent_frequency is distinct from flow.frequency or p_consent_next_due_epoch is distinct from floor(extract(epoch from flow.next_due_at))::bigint then
      raise exception 'Signed card setup consent does not match the reviewed membership terms' using errcode='22023';
    end if;
    update public.club_existing_member_payment_flows set state='method_authorized',stripe_customer_id=p_customer_id,stripe_setup_intent_id=p_setup_intent_id,stripe_payment_method_id=p_payment_method_id,updated_at=now() where id=flow.id returning * into flow;
  elsif flow.action_kind='card_setup' and p_event_type='customer.subscription.deleted' then
    if flow.state<>'active' or p_subscription_id is distinct from flow.stripe_subscription_id or p_customer_id is distinct from flow.stripe_customer_id or coalesce(p_payment_status,'')<>'canceled' then raise exception 'Cancellation does not match the active member subscription' using errcode='22023'; end if;
    select * into a from public.club_membership_billing_arrangements where organisation_id=flow.organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id and provider_type='stripe' and provider_subscription_reference=p_subscription_id for update;
    if not found then raise exception 'Active R12 Stripe arrangement could not be matched to the cancellation' using errcode='22023'; end if;
    update public.club_membership_billing_arrangements set state='cancelled',provider_authority_state='cancelled',collection_status='blocked',action_required_reason='subscription_cancelled',updated_at=now() where id=a.id and organisation_id=a.organisation_id;
    update public.club_existing_member_payment_flows set state='cancelled',updated_at=now() where id=flow.id returning * into flow;
  elsif flow.action_kind='card_setup' and p_event_type in ('customer.subscription.created','customer.subscription.updated') then
    if flow.state not in ('subscription_pending','active') or p_subscription_id is null or p_customer_id is distinct from flow.stripe_customer_id or coalesce(p_payment_status,'') not in ('active','trialing') then raise exception 'Subscription does not match an authorised recurring handover' using errcode='22023'; end if;
    select * into a from public.club_membership_billing_arrangements where organisation_id=flow.organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id for update;
    if not found or a.amount_minor<>flow.amount_minor or a.currency<>flow.currency or a.frequency<>flow.frequency or a.next_due_at<>flow.next_due_at then raise exception 'Current membership terms differ from the authorised handover' using errcode='40001'; end if;
    update public.club_membership_billing_arrangements set provider_type='stripe',payment_method_family='recurring_card',provider_customer_reference=flow.stripe_customer_id,provider_subscription_reference=p_subscription_id,
      provider_payment_method_reference=flow.stripe_payment_method_id,stripe_merchant_entity='madhouse_franchise',stripe_account_id=p_stripe_account_id,provider_authority_state='active',collection_status='ready',state='active',updated_at=now()
      where id=a.id and organisation_id=a.organisation_id;
    update public.club_membership_billing_obligations set provider_type='stripe',payment_method_family='recurring_card',provider_customer_reference=flow.stripe_customer_id,provider_subscription_reference=p_subscription_id,updated_at=now()
      where organisation_id=flow.organisation_id and membership_id=flow.membership_id and state='upcoming' and next_due_at=flow.next_due_at;
    update public.club_existing_member_payment_flows set state='active',stripe_subscription_id=p_subscription_id,updated_at=now() where id=flow.id returning * into flow;
  elsif flow.action_kind='obligation_payment' and p_event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded') then
    if p_payment_status is distinct from 'paid' or p_payment_intent_id is null or p_amount_minor is distinct from flow.amount_minor or upper(coalesce(p_currency,''))<>flow.currency then
      raise exception 'Signed payment does not match the outstanding membership obligation' using errcode='22023';
    end if;
    select * into o from public.club_membership_billing_obligations where id=flow.obligation_id and organisation_id=flow.organisation_id for update;
    if not found or o.state in ('paid','waived','cancelled') then raise exception 'Membership obligation is no longer payable' using errcode='23505'; end if;
    insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
      values(flow.organisation_id,o.id,flow.amount_minor,flow.currency,p_payment_intent_id,p_stripe_event_id,p_occurred_at);
    update public.club_membership_billing_obligations set state='paid',last_paid_at=p_occurred_at,last_payment_reference=p_payment_intent_id,updated_at=now() where id=o.id and organisation_id=flow.organisation_id;
    update public.club_existing_member_payment_flows set state='paid',stripe_payment_intent_id=p_payment_intent_id,updated_at=now() where id=flow.id returning * into flow;
  else raise exception 'Stripe event type does not match the staged membership action' using errcode='22023'; end if;
  insert into public.club_existing_member_stripe_events(organisation_id,flow_id,stripe_event_id,event_type) values(flow.organisation_id,flow.id,p_stripe_event_id,p_event_type);
  insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)
    values(flow.organisation_id,'membership_stripe_'||replace(p_event_type,'.','_'),'club_membership',flow.membership_id,jsonb_build_object('flow_id',flow.id,'action_kind',flow.action_kind,'state',flow.state,'amount_minor',case when flow.action_kind='obligation_payment' then flow.amount_minor else null end,'member_consent',case when flow.action_kind='card_setup' and p_event_type='setup_intent.succeeded' then jsonb_build_object('confirmed',true,'amount_minor',p_consent_amount_minor,'currency',p_consent_currency,'frequency',p_consent_frequency,'next_due_epoch',p_consent_next_due_epoch,'stripe_event_id',p_stripe_event_id) else null end,'access_changed',false));
  return jsonb_build_object('duplicate',false,'state',flow.state,'membership_changed',false,'access_changed',false);
end; $$;

create or replace function public.club_queue_existing_member_payment_email(p_organisation_id uuid,p_flow_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; c public.club_customers%rowtype; n public.club_member_notification_intents%rowtype; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership billing management is not permitted' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id and action_kind='card_setup' and state='pending' for share;
  select * into c from public.club_customers where id=flow.customer_id and organisation_id=p_organisation_id for share;
  if flow.id is null or c.id is null or c.user_id is null or c.email is null or flow.checkout_url is null or flow.checkout_url !~ '^https://checkout\.stripe\.com/'
    or not exists(select 1 from auth.users u where u.id=c.user_id and u.email_confirmed_at is not null and lower(btrim(u.email))=lower(btrim(c.email))) then
    raise exception 'A member-verified email address and payment setup link are required' using errcode='22023'; end if;
  insert into public.club_member_notification_intents(organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,payload,related_type,related_id)
    values(p_organisation_id,c.user_id,lower(btrim(c.email)),'billing','existing_member_payment_setup','pending','existing-member-payment-setup:'||flow.id,now(),'billing',jsonb_build_object('name',c.display_name,'checkoutUrl',flow.checkout_url,'amountMinor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'nextDueAt',flow.next_due_at),'club_existing_member_payment_flow',flow.id)
    on conflict(organisation_id,idempotency_key) do update set state=case when public.club_member_notification_intents.state='sent' then 'sent' else 'pending' end,updated_at=now() returning * into n;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_stripe_payment_setup_email_queued','club_membership',flow.membership_id,jsonb_build_object('flow_id',flow.id,'notification_id',n.id));
  return jsonb_build_object('queued',true,'notification_id',n.id,'state',n.state);
end; $$;

-- Keep payment-setup emails unclaimable until their separate delivery gate is
-- explicitly enabled. The compatibility overload always passes false.
create or replace function public.club_claim_notification_intents_for_worker(
  p_limit integer,p_worker_id text,p_include_member_activation boolean,p_include_madhouse_member_invitations boolean,p_include_existing_member_payment_setup boolean
) returns setof public.club_member_notification_intents
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.role()<>'service_role' then raise exception 'Notification worker access is not permitted' using errcode='42501'; end if;
  update public.club_member_notification_intents set state=case when attempts>=3 then 'failed' else 'scheduled' end,
    not_before=case when attempts>=3 then not_before else now() end,
    failure_code=case when attempts>=3 then 'claim_lease_expired_max_attempts' else 'claim_lease_expired' end,
    failure_message=case when attempts>=3 then 'Delivery claim expired after the maximum attempts; manual review is required.' else 'Delivery claim expired before completion; the notification was safely rescheduled.' end,
    claimed_by=null,claimed_until=null,updated_at=now()
  where state='processing' and (claimed_until is null or claimed_until<=now());
  return query with candidates as (
    select id from public.club_member_notification_intents where target_email is not null and state in ('pending','scheduled')
      and attempts<3 and not_before<=now()
      and (p_include_member_activation or template_key<>'member_activation')
      and (p_include_madhouse_member_invitations or template_key<>'madhouse_member_invitation')
      and (p_include_existing_member_payment_setup or template_key<>'existing_member_payment_setup')
    order by not_before,created_at limit greatest(1,least(coalesce(p_limit,25),100)) for update skip locked
  ) update public.club_member_notification_intents n set state='processing',attempts=n.attempts+1,last_attempt_at=now(),
    claimed_by=p_worker_id,claimed_until=now()+interval '10 minutes',updated_at=now()
    from candidates c where n.id=c.id returning n.*;
end; $$;
create or replace function public.club_claim_notification_intents_for_worker(
  p_limit integer,p_worker_id text,p_include_member_activation boolean,p_include_madhouse_member_invitations boolean
) returns setof public.club_member_notification_intents
language sql security definer set search_path=pg_catalog,public as $$
  select * from public.club_claim_notification_intents_for_worker(p_limit,p_worker_id,p_include_member_activation,p_include_madhouse_member_invitations,false)
$$;
revoke all on function public.club_claim_notification_intents_for_worker(integer,text,boolean,boolean,boolean),
  public.club_claim_notification_intents_for_worker(integer,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.club_claim_notification_intents_for_worker(integer,text,boolean,boolean,boolean),
  public.club_claim_notification_intents_for_worker(integer,text,boolean,boolean) to service_role;

revoke all on function public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text),
  public.club_prepare_existing_member_obligation_checkout(uuid,uuid,uuid,uuid,text,text),
  public.club_store_existing_member_stripe_resource(uuid,text,text,text,text,text,text,text),
  public.club_prepare_existing_member_stripe_subscription_activation(uuid,uuid,text),
  public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint),
  public.club_queue_existing_member_payment_email(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_prepare_existing_member_stripe_card_setup(uuid,uuid,uuid,text),
  public.club_prepare_existing_member_obligation_checkout(uuid,uuid,uuid,uuid,text,text),
  public.club_prepare_existing_member_stripe_subscription_activation(uuid,uuid,text),
  public.club_queue_existing_member_payment_email(uuid,uuid) to authenticated;
grant execute on function public.club_store_existing_member_stripe_resource(uuid,text,text,text,text,text,text,text),
  public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint) to service_role;

commit;
