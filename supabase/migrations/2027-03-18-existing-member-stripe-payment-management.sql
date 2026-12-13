-- Complete the staff-facing existing-member Stripe payment workflow.
-- Payment method details are a masked display projection from Stripe's API,
-- written only after a signed SetupIntent event has been verified.
begin;

do $preflight$
begin
  if to_regclass('public.club_existing_member_payment_flows') is null
    or to_regclass('public.club_existing_member_stripe_events') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Existing-member payment management prerequisites are missing';
  end if;
end;
$preflight$;

alter table public.club_existing_member_payment_flows
  add column if not exists stripe_payment_method_type text,
  add column if not exists stripe_payment_method_brand text,
  add column if not exists stripe_payment_method_last4 text,
  add column if not exists stripe_card_exp_month integer,
  add column if not exists stripe_card_exp_year integer;

alter table public.club_existing_member_payment_flows
  drop constraint if exists club_existing_member_payment_flows_state_check;
alter table public.club_existing_member_payment_flows
  add constraint club_existing_member_payment_flows_state_check
  check (state in ('pending','method_authorized','subscription_pending','active','paid','failed','expired','cancelled','replaced'));
alter table public.club_existing_member_payment_flows
  drop constraint if exists club_existing_member_payment_flows_card_display_check;
alter table public.club_existing_member_payment_flows
  add constraint club_existing_member_payment_flows_card_display_check check (
    (stripe_payment_method_type is null and stripe_payment_method_brand is null and stripe_payment_method_last4 is null and stripe_card_exp_month is null and stripe_card_exp_year is null)
    or (stripe_payment_method_type='card' and stripe_payment_method_brand is not null and stripe_payment_method_brand ~ '^[a-z_]{2,32}$'
      and stripe_payment_method_last4 is not null and stripe_payment_method_last4 ~ '^[0-9]{4}$'
      and stripe_card_exp_month is not null and stripe_card_exp_month between 1 and 12
      and stripe_card_exp_year is not null and stripe_card_exp_year between 2026 and 2200)
  );
do $flow_preflight$
begin
  if exists(select 1 from public.club_existing_member_payment_flows where action_kind='card_setup' and state in ('active','subscription_pending')
    group by organisation_id,membership_id having count(*)>1) then
    raise exception 'Multiple active existing-member Stripe subscription flows require reconciliation before enabling payment management';
  end if;
end;
$flow_preflight$;
create unique index if not exists club_existing_member_single_recurring_flow_uq
  on public.club_existing_member_payment_flows(organisation_id,membership_id)
  where action_kind='card_setup' and state in ('active','subscription_pending');

create or replace function public.club_store_existing_member_stripe_payment_method_details(
  p_flow_id uuid,p_stripe_event_id text,p_stripe_account_id text,p_customer_id text,p_setup_intent_id text,
  p_payment_method_id text,p_payment_method_type text,p_card_brand text,p_card_last4 text,p_card_exp_month integer,p_card_exp_year integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype;
begin
  if auth.role()<>'service_role' or p_stripe_event_id !~ '^evt_[A-Za-z0-9]+$'
    or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$' or p_customer_id !~ '^cus_[A-Za-z0-9]+$'
    or p_setup_intent_id !~ '^seti_[A-Za-z0-9]+$' or p_payment_method_id !~ '^pm_[A-Za-z0-9]+$'
    or p_payment_method_type<>'card' or p_card_brand !~ '^[a-z_]{2,32}$'
    or p_card_last4 !~ '^[0-9]{4}$' or p_card_exp_month not between 1 and 12 or p_card_exp_year not between 2026 and 2200 then
    raise exception 'Stripe card display evidence is invalid' using errcode='22023';
  end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and action_kind='card_setup' for update;
  if not found or flow.stripe_account_id is distinct from p_stripe_account_id
    or flow.stripe_customer_id is distinct from p_customer_id
    or (flow.stripe_setup_intent_id is not null and flow.stripe_setup_intent_id is distinct from p_setup_intent_id)
    or (flow.stripe_payment_method_id is not null and flow.stripe_payment_method_id is distinct from p_payment_method_id)
    or flow.state not in ('pending','method_authorized','subscription_pending','active') then
    raise exception 'Stripe card does not match an open isolated member payment setup' using errcode='42501';
  end if;
  update public.club_existing_member_payment_flows set stripe_setup_intent_id=p_setup_intent_id,stripe_payment_method_id=p_payment_method_id,
    stripe_payment_method_type=p_payment_method_type,stripe_payment_method_brand=p_card_brand,stripe_payment_method_last4=p_card_last4,
    stripe_card_exp_month=p_card_exp_month,stripe_card_exp_year=p_card_exp_year,updated_at=now() where id=flow.id;
  return jsonb_build_object('stored',true,'flow_id',flow.id);
end; $$;
revoke all on function public.club_store_existing_member_stripe_payment_method_details(uuid,text,text,text,text,text,text,text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.club_store_existing_member_stripe_payment_method_details(uuid,text,text,text,text,text,text,text,text,integer,integer) to service_role;

create or replace function public.club_record_existing_member_stripe_setup_expiry(
  p_flow_id uuid,p_stripe_event_id text,p_event_type text,p_stripe_account_id text,p_provider_object_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; next_state text;
begin
  if auth.role()<>'service_role' or p_stripe_event_id !~ '^evt_[A-Za-z0-9]+$' or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$'
    or p_event_type not in ('checkout.session.expired','setup_intent.canceled') then raise exception 'Stripe setup status event is invalid' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and action_kind='card_setup' for update;
  if not found or flow.stripe_account_id is distinct from p_stripe_account_id
    or (p_event_type='checkout.session.expired' and flow.stripe_checkout_session_id is distinct from p_provider_object_id)
    or (p_event_type='setup_intent.canceled' and flow.stripe_setup_intent_id is not null and flow.stripe_setup_intent_id is distinct from p_provider_object_id) then
    raise exception 'Expired Stripe setup does not match the member flow' using errcode='42501';
  end if;
  if exists(select 1 from public.club_existing_member_stripe_events where stripe_event_id=p_stripe_event_id) then
    return jsonb_build_object('duplicate',true,'state',flow.state);
  end if;
  next_state:=case when p_event_type='checkout.session.expired' then 'expired' else 'failed' end;
  if flow.state='pending' then update public.club_existing_member_payment_flows set state=next_state,stripe_setup_intent_id=case when p_event_type='setup_intent.canceled' then coalesce(stripe_setup_intent_id,p_provider_object_id) else stripe_setup_intent_id end,updated_at=now() where id=flow.id returning * into flow; end if;
  insert into public.club_existing_member_stripe_events(organisation_id,flow_id,stripe_event_id,event_type)
    values(flow.organisation_id,flow.id,p_stripe_event_id,p_event_type);
  insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)
    values(flow.organisation_id,'membership_stripe_'||replace(p_event_type,'.','_'),'club_membership',flow.membership_id,
      jsonb_build_object('flow_id',flow.id,'state',flow.state,'access_changed',false,'collection_started',false));
  return jsonb_build_object('duplicate',false,'state',flow.state);
end; $$;
revoke all on function public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text) to service_role;

create or replace function public.club_list_customer_existing_member_stripe_flows(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership payment details are not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c join public.club_memberships m on m.organisation_id=c.organisation_id and m.customer_id=c.id
      where c.id=p_customer_id and c.organisation_id=p_organisation_id) then raise exception 'Member payment details are unavailable' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id',f.id,'membership_id',f.membership_id,'state',f.state,'action_kind',f.action_kind,'amount_minor',f.amount_minor,
      'currency',f.currency,'frequency',f.frequency,'next_due_at',f.next_due_at,'checkout_url',case when f.state='pending' then f.checkout_url else null end,
      'payment_method_type',f.stripe_payment_method_type,'card_brand',f.stripe_payment_method_brand,'card_last4',f.stripe_payment_method_last4,
      'card_exp_month',f.stripe_card_exp_month,'card_exp_year',f.stripe_card_exp_year,'created_at',f.created_at,'updated_at',f.updated_at)
      order by f.created_at desc) from public.club_existing_member_payment_flows f where f.organisation_id=p_organisation_id and f.customer_id=p_customer_id), '[]'::jsonb);
end; $$;
revoke all on function public.club_list_customer_existing_member_stripe_flows(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_list_customer_existing_member_stripe_flows(uuid,uuid) to authenticated;

create or replace function public.club_prepare_existing_member_stripe_payment_method_replacement(p_organisation_id uuid,p_flow_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership billing management is not permitted' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id and action_kind='card_setup' and state='method_authorized' for share;
  if not found or flow.stripe_payment_method_id is null then raise exception 'A signed card authorisation is required' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id for share;
  if not found or a.provider_type<>'stripe' or a.stripe_merchant_entity<>'madhouse_franchise' or a.stripe_account_id is distinct from flow.stripe_account_id
    or a.provider_authority_state<>'active' or a.collection_status<>'ready' or a.collection_control<>'r12'
    or a.provider_subscription_reference is null or a.provider_customer_reference is distinct from flow.stripe_customer_id then
    raise exception 'Only the current R12-managed Stripe subscription can have its saved card replaced' using errcode='22023';
  end if;
  return jsonb_build_object('flow_id',flow.id,'stripe_subscription_id',a.provider_subscription_reference,'stripe_customer_id',flow.stripe_customer_id,'stripe_payment_method_id',flow.stripe_payment_method_id,'stripe_account_id',flow.stripe_account_id);
end; $$;
revoke all on function public.club_prepare_existing_member_stripe_payment_method_replacement(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_prepare_existing_member_stripe_payment_method_replacement(uuid,uuid) to authenticated;

create or replace function public.club_confirm_existing_member_stripe_payment_method_replacement(p_organisation_id uuid,p_flow_id uuid,p_stripe_subscription_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership billing management is not permitted' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id and action_kind='card_setup' and state='method_authorized' for update;
  if not found or flow.stripe_payment_method_id is null then raise exception 'A signed card authorisation is required' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id for update;
  if not found or a.provider_type<>'stripe' or a.stripe_merchant_entity<>'madhouse_franchise' or a.stripe_account_id is distinct from flow.stripe_account_id
    or a.provider_authority_state<>'active' or a.collection_status<>'ready' or a.collection_control<>'r12'
    or a.provider_subscription_reference is distinct from p_stripe_subscription_id or a.provider_customer_reference is distinct from flow.stripe_customer_id then
    raise exception 'The current R12 Stripe subscription changed; the payment method was not recorded' using errcode='40001';
  end if;
  update public.club_membership_billing_arrangements set provider_payment_method_reference=flow.stripe_payment_method_id,updated_at=now() where id=a.id and organisation_id=a.organisation_id;
  update public.club_existing_member_payment_flows set state='replaced',updated_at=now()
    where organisation_id=flow.organisation_id and membership_id=flow.membership_id and action_kind='card_setup' and state='active' and id<>flow.id;
  update public.club_existing_member_payment_flows set state='active',stripe_subscription_id=p_stripe_subscription_id,updated_at=now() where id=flow.id returning * into flow;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_stripe_payment_method_replaced','club_membership',flow.membership_id,
      jsonb_build_object('flow_id',flow.id,'card_brand',flow.stripe_payment_method_brand,'card_last4',flow.stripe_payment_method_last4,'subscription_updated',true,'collection_started',false));
  return jsonb_build_object('updated',true,'flow_id',flow.id,'state',flow.state);
end; $$;
revoke all on function public.club_confirm_existing_member_stripe_payment_method_replacement(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.club_confirm_existing_member_stripe_payment_method_replacement(uuid,uuid,text) to authenticated;

-- One isolated acceptance fixture may use an explicitly synthetic handover.
-- The fixed org/member/customer identity makes this unavailable to Production
-- and keeps the synthetic evidence outside genuine Club Manager imports.
create or replace function public.club_record_isolated_synthetic_member_collection_handover(
  p_organisation_id uuid,p_flow_id uuid,p_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype; actor_role text;
  expected_evidence constant text := 'SYNTHETIC ACCEPTANCE ONLY — isolated Launch Testing fixture; no external collection exists, no genuine Club Manager evidence is represented, and no payment was submitted.';
begin
  if p_organisation_id<>'59a3cef9-13ce-4ce3-b231-8011d3c678d4'::uuid
    or auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Isolated synthetic handover is not permitted' using errcode='42501';
  end if;
  if p_evidence is distinct from expected_evidence then raise exception 'Explicit isolated synthetic evidence is required' using errcode='22023'; end if;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id
    and action_kind='card_setup' and state='method_authorized' for update;
  if not found or flow.customer_id<>'31614680-a955-494c-b42d-b166bfc1d9b0'::uuid
    or flow.membership_id<>'27839fd7-a92c-418e-8242-acef0c047db3'::uuid or flow.stripe_payment_method_id is null then
    raise exception 'This synthetic acceptance is limited to the reviewed fixture and its signed card authorisation' using errcode='42501';
  end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id and customer_id=flow.customer_id for share;
  if not found or a.collection_status<>'blocked' or a.provider_subscription_reference is not null
    or coalesce(a.provider_authority_state,'unknown') in ('active','pending')
    or a.amount_minor<>flow.amount_minor or a.currency<>flow.currency or a.frequency<>flow.frequency or a.next_due_at<>flow.next_due_at
    or exists(select 1 from public.club_membership_billing_obligations where organisation_id=p_organisation_id and membership_id=flow.membership_id and state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')) then
    raise exception 'Synthetic handover requires the fixture’s blocked collection and unchanged, reviewable terms' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'isolated_synthetic_member_collection_handover_accepted','club_membership',flow.membership_id,expected_evidence,
      jsonb_build_object('flow_id',flow.id,'synthetic_only',true,'isolated_project_ref','cpfmddinellyohjcyefu','real_migration_evidence',false,'external_collection_exists',false,'no_collection_submitted',true));
  return jsonb_build_object('recorded',true,'synthetic_only',true,'collection_started',false);
end; $$;
revoke all on function public.club_record_isolated_synthetic_member_collection_handover(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.club_record_isolated_synthetic_member_collection_handover(uuid,uuid,text) to authenticated;

create or replace function public.club_prepare_existing_member_stripe_subscription_activation(
  p_organisation_id uuid,p_flow_id uuid,p_collection_stop_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype;
  synthetic_handover boolean; operational_handover boolean;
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
  select exists(select 1 from public.club_audit_events e where e.organisation_id=p_organisation_id and e.action='isolated_synthetic_member_collection_handover_accepted'
      and e.target_type='club_membership' and e.target_id=flow.membership_id
      and e.metadata->>'flow_id'=flow.id::text and e.metadata->>'synthetic_only'='true'
      and e.metadata->>'isolated_project_ref'='cpfmddinellyohjcyefu' and e.metadata->>'external_collection_exists'='false'
      and e.reason=p_collection_stop_evidence) into synthetic_handover;
  select exists(select 1 from public.club_membership_collection_handovers h where h.organisation_id=p_organisation_id
      and h.current_scheduling_owner is not null and h.confirmed_external_cutoff_at is not null and h.confirmed_external_cutoff_at<=flow.next_due_at
      and h.pending_provider_payments_reviewed_at is not null and nullif(btrim(h.final_collection_reconciliation_evidence),'') is not null
      and h.emergency_suspension_tested_at is not null and h.emergency_suspended_at is null) into operational_handover;
  if not synthetic_handover and (not operational_handover or a.collection_control<>'r12') then
    raise exception 'Verified collection handover, cutoff, reconciliation and R12 ownership are required before activation' using errcode='22023';
  end if;
  if flow.state='method_authorized' then
    update public.club_existing_member_payment_flows set state='subscription_pending',collection_stop_evidence=left(btrim(p_collection_stop_evidence),500),updated_at=now() where id=flow.id returning * into flow;
  end if;
  return jsonb_build_object('flow_id',flow.id,'membership_id',flow.membership_id,'customer_id',flow.customer_id,'stripe_customer_id',flow.stripe_customer_id,'stripe_payment_method_id',flow.stripe_payment_method_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'next_due_at',flow.next_due_at,'state',flow.state,'stripe_checkout_session_id',flow.stripe_checkout_session_id,'checkout_url',flow.checkout_url);
end; $$;
revoke all on function public.club_prepare_existing_member_stripe_subscription_activation(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.club_prepare_existing_member_stripe_subscription_activation(uuid,uuid,text) to authenticated;

-- Once an R12 subscription is confirmed by Stripe, make R12 the recorded
-- collection owner for the arrangement; no transfer occurs before the signed event.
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
      provider_payment_method_reference=flow.stripe_payment_method_id,stripe_merchant_entity='madhouse_franchise',stripe_account_id=p_stripe_account_id,provider_authority_state='active',collection_status='ready',collection_control='r12',state='active',updated_at=now()
      where id=a.id and organisation_id=a.organisation_id;
    update public.club_membership_billing_obligations set provider_type='stripe',payment_method_family='recurring_card',provider_customer_reference=flow.stripe_customer_id,provider_subscription_reference=p_subscription_id,updated_at=now()
      where organisation_id=flow.organisation_id and membership_id=flow.membership_id and state='upcoming' and next_due_at=flow.next_due_at;
    update public.club_existing_member_payment_flows set state='active',stripe_subscription_id=p_subscription_id,updated_at=now() where id=flow.id returning * into flow;
  elsif flow.action_kind='obligation_payment' and p_event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded') then
    if p_payment_status is distinct from 'paid' or p_payment_intent_id is null or p_amount_minor is distinct from flow.amount_minor or upper(coalesce(p_currency,''))<>flow.currency then raise exception 'Signed payment does not match the outstanding membership obligation' using errcode='22023'; end if;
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
revoke all on function public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint) from public,anon,authenticated;
grant execute on function public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint) to service_role;

commit;
