-- Isolated PostgreSQL behavioural checks for the renewal-state classifier.
-- All values are synthetic and this transaction rolls back.
begin;
do $$
declare
  due_at timestamptz:=timestamptz '2027-01-01 00:00:00 Europe/London';
  after_grace timestamptz:=timestamptz '2027-01-09 00:00:00 Europe/London';
  state text;
begin
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,due_at+interval '6 days',true,null,0);
  if state<>'within_grace' then raise exception 'Verified previous recurring payment did not enter seven-day grace'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,after_grace,true,null,0);
  if state<>'grace_expired' then raise exception 'Verified previous recurring payment did not expire after seven calendar days'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,due_at+interval '2 days',true,'submitted',1);
  if state<>'payment_pending' then raise exception 'Submitted collection was not distinguished as pending'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,due_at+interval '2 days',true,'failed',1);
  if state<>'payment_overdue' then raise exception 'Failed provider payment was not distinguished from pending'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,due_at+interval '2 days',false,'succeeded',1);
  if state<>'payment_verification_required' then raise exception 'Unallocated provider success was treated as paid'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at,due_at+interval '2 days',false,'submitted',2);
  if state<>'payment_verification_required' then raise exception 'Ambiguous provider candidates were not routed to review'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(due_at+interval '20 days',due_at,true,null,0);
  if state<>'payment_setup_required' then raise exception 'Upcoming imported renewal without arrangement was hidden'; end if;
  state:=public.club_madhouse_imported_renewal_attention_state(null,due_at,false,null,0);
  if state<>'payment_verification_required' then raise exception 'Missing coverage was silently accepted'; end if;
end $$;

-- Exercise the live-facing queue with a synthetic shared membership whose
-- contract is current through yesterday but has no billing arrangement,
-- obligation or provider allocation. The member is visible for review, but
-- access is not fabricated. Add one exact prior allocation and verify that
-- both household holders receive the bounded grace projection.
insert into auth.users(id,email) values
 ('96000000-0000-4000-8000-000000000001','renewal-owner@example.test'),
 ('96000000-0000-4000-8000-000000000002','renewal-payer@example.test'),
 ('96000000-0000-4000-8000-000000000003','renewal-holder@example.test');
insert into public.club_organisations(id,name,slug,active)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','Madhouse Gym CI fixture','madhouse-gym',true)
on conflict(id) do nothing;
insert into public.club_members(organisation_id,user_id,role,active)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000001','owner',true);
insert into public.club_customers(id,organisation_id,user_id,display_name,email,status)
values
 ('96000000-0000-4000-8000-000000000010','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000002','Synthetic renewal payer','renewal-payer@example.test','member'),
 ('96000000-0000-4000-8000-000000000011','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000003','Synthetic shared holder','renewal-holder@example.test','member');
insert into public.club_products(id,organisation_id,name,kind,price_minor,currency,billing,duration_days,sellable)
values('96000000-0000-4000-8000-000000000020','fa44592a-1593-4ad3-a621-63a4a4bcbceb','Synthetic Imported Monthly','membership',2700,'GBP','recurring',null,true);
insert into public.club_product_entitlements(product_id,organisation_id,position,entitlement_key,scope,location_ids)
values('96000000-0000-4000-8000-000000000020','fa44592a-1593-4ad3-a621-63a4a4bcbceb',0,'gym_access','organisation','{}');
insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source,assignment_idempotency_key)
values('96000000-0000-4000-8000-000000000030','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000020','active',now()-interval '40 days',
  ((now() at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London'),'legacy_import','synthetic-imported-renewal');
insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source,assignment_idempotency_key)
values('96000000-0000-4000-8000-000000000032','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000020','active',now()-interval '40 days',
  ((now() at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London'),'staff','synthetic-unimported-renewal');
insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,imported,paid_through_date,agreed_amount_minor,currency,frequency,billing_state)
values('96000000-0000-4000-8000-000000000030','fa44592a-1593-4ad3-a621-63a4a4bcbceb','couple','96000000-0000-4000-8000-000000000010',true,
  (now() at time zone 'Europe/London')::date-1,2700,'GBP','monthly','active');
insert into public.club_membership_holders(membership_id,organisation_id,user_id,coverage_role)
values
 ('96000000-0000-4000-8000-000000000030','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000002','adult'),
 ('96000000-0000-4000-8000-000000000030','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000003','adult'),
 ('96000000-0000-4000-8000-000000000032','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000002','adult');
insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,starts_at,ends_at,source)
values
 ('96000000-0000-4000-8000-000000000002','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000030','gym_access','organisation','{}',now()-interval '40 days',
  ((now() at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London'),'legacy_import'),
 ('96000000-0000-4000-8000-000000000003','fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000030','gym_access','organisation','{}',now()-interval '40 days',
  ((now() at time zone 'Europe/London')::date::timestamp at time zone 'Europe/London'),'legacy_import');

select set_config('request.jwt.claim.sub','96000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
do $$
declare row_value jsonb; due_at timestamptz;
begin
  select value into row_value from jsonb_array_elements(public.club_list_madhouse_membership_payment_attention(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null)) value
  where value->>'membership_id'='96000000-0000-4000-8000-000000000030';
  if row_value is null or row_value->>'state'<>'payment_verification_required'
    or row_value->>'access_status'<>'payment verification required; no access change made'
    or (row_value->>'holder_count')::integer<>2
    or jsonb_array_length(row_value->'covered_members')<>2 then
    raise exception 'Expired shared import with no billing/payment evidence was not visible without fabricated access';
  end if;
  select value into row_value from jsonb_array_elements(public.club_list_madhouse_membership_payment_attention(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null)) value
  where value->>'membership_id'='96000000-0000-4000-8000-000000000032';
  if row_value is null or row_value->>'state'<>'payment_verification_required'
    or row_value->>'access_status'<>'payment verification required; no access change made' then
    raise exception 'Expired non-imported recurring membership without a billing row was silently omitted';
  end if;
  due_at:=(row_value->>'next_due_at')::timestamptz;
  if exists(select 1 from public.club_membership_billing_arrangements where membership_id='96000000-0000-4000-8000-000000000030')
    or exists(select 1 from public.club_membership_billing_obligations where membership_id='96000000-0000-4000-8000-000000000030') then
    raise exception 'Review listing created an arrangement or obligation';
  end if;
  insert into public.club_provider_financial_transactions(
    id,organisation_id,provider_type,provider_account_key,provider_transaction_reference,
    provider_customer_reference,provider_status,amount_minor,currency,charge_date,provider_created_at,
    provider_status_updated_at,membership_id,customer_id,source_reason,event_kind)
  values('96000000-0000-4000-8000-000000000040','fa44592a-1593-4ad3-a621-63a4a4bcbceb','stripe','madhouse_franchise',
    'pi_synthetic_prior_period','cus_synthetic_payer','succeeded',2700,'GBP',(due_at-interval '30 days')::date,
    due_at-interval '30 days',due_at-interval '30 days','96000000-0000-4000-8000-000000000030',
    '96000000-0000-4000-8000-000000000010','Synthetic verified prior membership payment','payment');
  insert into public.club_membership_legacy_payment_allocations(
    organisation_id,provider_transaction_id,provider_type,provider_account_key,provider_transaction_reference,
    membership_id,customer_id,coverage_start_at,coverage_end_at,amount_minor,currency,provider_evidence,
    reason,ends_at_after)
  values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000040','stripe','madhouse_franchise',
    'pi_synthetic_prior_period','96000000-0000-4000-8000-000000000030','96000000-0000-4000-8000-000000000010',
    due_at-interval '30 days',due_at,2700,'GBP','{"synthetic":true}'::jsonb,
    'Synthetic verified prior period allocation',due_at);
  perform public.club_refresh_customer_access_projection('fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000010');
  perform public.club_refresh_customer_access_projection('fa44592a-1593-4ad3-a621-63a4a4bcbceb','96000000-0000-4000-8000-000000000011');
  select value into row_value from jsonb_array_elements(public.club_list_madhouse_membership_payment_attention(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null)) value
  where value->>'membership_id'='96000000-0000-4000-8000-000000000030';
  if row_value->>'state'<>'within_grace' or row_value->>'grace_category'<>'within_grace'
    or row_value->>'access_status'<>'access retained during verified seven-day grace'
    or exists(select 1 from public.club_member_access_projection where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
      and customer_id in ('96000000-0000-4000-8000-000000000010','96000000-0000-4000-8000-000000000011')
      and not access_allowed) then
    raise exception 'Verified previous household payment did not preserve both holders during grace';
  end if;
  insert into public.club_provider_financial_transactions(
    id,organisation_id,provider_type,provider_account_key,provider_transaction_reference,
    provider_customer_reference,provider_status,amount_minor,currency,charge_date,provider_created_at,
    provider_status_updated_at,membership_id,customer_id,source_reason,event_kind)
  values('96000000-0000-4000-8000-000000000041','fa44592a-1593-4ad3-a621-63a4a4bcbceb','stripe','madhouse_franchise',
    'pi_synthetic_current_pending','cus_synthetic_payer','submitted',2700,'GBP',(due_at+interval '1 day')::date,
    now(),now(),'96000000-0000-4000-8000-000000000030','96000000-0000-4000-8000-000000000010',
    'Synthetic pending current renewal','payment');
  select value into row_value from jsonb_array_elements(public.club_list_madhouse_membership_payment_attention(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null)) value
  where value->>'membership_id'='96000000-0000-4000-8000-000000000030';
  if row_value->>'state'<>'payment_pending' then raise exception 'Provider submission was conflated with a failed payment'; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claim.role','',true);
rollback;
