-- Disposable PostgreSQL acceptance coverage for migration 04-57.
-- The workflow runs this only against its isolated PostgreSQL service.
begin;
set local statement_timeout = '30s';

insert into public.club_organisations(id,name,slug,active)
values ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','Madhouse reconciliation fixture','madhouse-gym',true)
on conflict(id) do nothing;
insert into public.club_locations(id,organisation_id,name,active) values
  ('57000000-0000-4000-8000-000000000001','fa44592a-1593-4ad3-a621-63a4a4bcbceb','CI Rotherham home preference',true),
  ('57000000-0000-4000-8000-000000000002','fa44592a-1593-4ad3-a621-63a4a4bcbceb','CI Carlton home preference',true)
on conflict(id) do nothing;
insert into auth.users(id,email) values
  ('57000000-0000-4000-8000-000000000010','ci-home-manager@example.invalid'),
  ('57000000-0000-4000-8000-000000000011','ci-home-member@example.invalid'),
  ('57000000-0000-4000-8000-000000000012','ci-shared-holder@example.invalid'),
  ('57000000-0000-4000-8000-000000000013','ci-gc-failed@example.invalid'),
  ('57000000-0000-4000-8000-000000000014','ci-gc-cancelled@example.invalid'),
  ('57000000-0000-4000-8000-000000000015','ci-gc-legacy@example.invalid'),
  ('57000000-0000-4000-8000-000000000016','ci-gc-replaced@example.invalid'),
  ('57000000-0000-4000-8000-000000000017','ci-gc-ambiguous-a@example.invalid'),
  ('57000000-0000-4000-8000-000000000018','ci-gc-ambiguous-b@example.invalid'),
  ('57000000-0000-4000-8000-000000000019','ci-gc-expired@example.invalid'),
  ('57000000-0000-4000-8000-000000000020','ci-home-member-without-customer@example.invalid')
on conflict(id) do nothing;
insert into public.club_members(organisation_id,user_id,role,active,preferred_location_id) values
  ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000010','owner',true,'57000000-0000-4000-8000-000000000001'),
  ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011','member',true,'57000000-0000-4000-8000-000000000001'),
  ('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000020','member',true,'57000000-0000-4000-8000-000000000001')
on conflict(organisation_id,user_id) do update set active=true,role=excluded.role;
insert into public.club_customers(id,organisation_id,user_id,display_name,email,status,preferred_location_id) values
  ('57000000-0000-4000-8000-000000000101','fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011','CI Home Gym Member','ci-home-member@example.invalid','member','57000000-0000-4000-8000-000000000001'),
  ('57000000-0000-4000-8000-000000000102','fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000012','CI Shared Holder','ci-shared-holder@example.invalid','member','57000000-0000-4000-8000-000000000001'),
  ('57000000-0000-4000-8000-000000000103','fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,'CI Unlinked Payer','ci-unlinked-payer@example.invalid','member','57000000-0000-4000-8000-000000000001')
on conflict(id) do nothing;

do $$
declare
  request_active uuid := '57000000-0000-4000-8000-000000000201';
  request_failed uuid := '57000000-0000-4000-8000-000000000202';
  request_cancelled uuid := '57000000-0000-4000-8000-000000000203';
  request_legacy uuid := '57000000-0000-4000-8000-000000000204';
  request_replaced uuid := '57000000-0000-4000-8000-000000000205';
  request_ambiguous_a uuid := '57000000-0000-4000-8000-000000000206';
  request_ambiguous_b uuid := '57000000-0000-4000-8000-000000000207';
  request_expired uuid := '57000000-0000-4000-8000-000000000208';
  response uuid;
  denied boolean := false;
begin
  insert into public.club_membership_join_requests(id,organisation_id,user_id,customer_id,product_id,status,idempotency_key,gocardless_account_key,gocardless_redirect_flow_id,gocardless_mandate_id,recurring_authority_state)
  values
    (request_active,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-active','rotherham','RECI_ACTIVE','MD_CI_ACTIVE','confirmed'),
    (request_failed,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000013','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-failed','rotherham','RECI_FAILED','MD_CI_FAILED','failed'),
    (request_cancelled,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000014','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','cancelled','ci-gc-cancelled','carlton','RECI_CANCELLED','MD_CI_CANCELLED','failed'),
    (request_legacy,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000015','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-legacy',null,'RECI_LEGACY','MD_CI_LEGACY','pending'),
    (request_replaced,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000016','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-replaced','carlton','RECI_OLD','MD_CI_OLD','failed'),
    (request_ambiguous_a,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000017','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-amb-a','carlton','RECI_AMBIGUOUS',null,'pending'),
    (request_ambiguous_b,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000018','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-amb-b','carlton',null,'RECI_AMBIGUOUS','pending'),
    -- Expired is a provider-side mandate status, not a join-request enum;
    -- retain the valid local failure state while proving its reference lookup.
    (request_expired,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000019','57000000-0000-4000-8000-000000000101','10000000-0000-4000-8000-000000000001','payment_required','ci-gc-expired','rotherham','RECI_EXPIRED','MD_CI_EXPIRED','failed')
  on conflict(id) do nothing;
  update public.club_membership_join_requests set gocardless_redirect_flow_id='RECI_NEW',gocardless_mandate_id='MD_CI_NEW'
    where id=request_replaced;

  perform set_config('request.jwt.claim.role','service_role',true);
  response := public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','rotherham','RECI_ACTIVE');
  if response is distinct from request_active then raise exception 'Active Rotherham join flow lookup failed'; end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','rotherham','MD_CI_FAILED') is distinct from request_failed then raise exception 'Failed mandate lookup failed'; end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','carlton','RECI_CANCELLED') is distinct from request_cancelled then raise exception 'Cancelled Carlton mandate lookup failed'; end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,'MD_CI_LEGACY') is distinct from request_legacy then raise exception 'Legacy unassigned-account reference lookup failed'; end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','carlton','RECI_OLD') is not null
     or public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','carlton','RECI_NEW') is distinct from request_replaced then
    raise exception 'Replaced mandate reference was not isolated';
  end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','rotherham','RECI_ACTIVE') is distinct from request_active then
    raise exception 'GoCardless account isolation regressed';
  end if;
  if public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','rotherham','MD_CI_EXPIRED') is distinct from request_expired then
    raise exception 'Expired mandate lookup failed';
  end if;
  begin
    perform public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','carlton','RECI_AMBIGUOUS');
  exception when unique_violation then denied:=true;
  end;
  if not denied then raise exception 'Ambiguous cross-column references must be rejected'; end if;
  perform set_config('request.jwt.claim.role','authenticated',true);
  denied:=false;
  begin
    perform public.club_lookup_gocardless_join_request('fa44592a-1593-4ad3-a621-63a4a4bcbceb','rotherham','RECI_ACTIVE');
  exception when insufficient_privilege then denied:=true;
  end;
  if not denied then raise exception 'Authenticated users must not execute the service lookup'; end if;
  if has_table_privilege('service_role','public.club_membership_join_requests','SELECT')
     or has_table_privilege('authenticated','public.club_membership_join_requests','SELECT') then
    raise exception 'GoCardless scoped lookup must not depend on broad join-request SELECT grants';
  end if;

  -- Failed provider reconciliation is durable, account-scoped and retriable;
  -- resolving the exception removes it from the due queue without touching
  -- provider payment records or allocations.
  perform set_config('request.jwt.claim.role','service_role',true);
  perform public.club_record_madhouse_stripe_reconciliation_failure(
    'madhouse_franchise','pi_CIWorkerFailure','ch_CIWorkerFailure','cus_CIWorkerFailure',
    'acct_CIFixture','ca_CIFixture',2700,now(),100,'57000');
  perform public.club_record_madhouse_stripe_reconciliation_failure(
    'madhouse_franchise','pi_CIWorkerFailure','ch_CIWorkerFailure','cus_CIWorkerFailure',
    'acct_CIFixture','ca_CIFixture',2700,now(),100,'57001');
  if (select attempt_count from public.club_madhouse_stripe_reconciliation_failures where payment_intent_reference='pi_CIWorkerFailure')<>2 then
    raise exception 'Repeated Stripe exception did not update one durable retry row';
  end if;
  update public.club_madhouse_stripe_reconciliation_failures set next_attempt_at=now() where payment_intent_reference='pi_CIWorkerFailure';
  if not exists(select 1 from public.club_list_madhouse_stripe_reconciliation_failures('madhouse_franchise',10) where payment_intent_reference='pi_CIWorkerFailure')
     or exists(select 1 from public.club_list_madhouse_stripe_reconciliation_failures('madhouse_products_services',10) where payment_intent_reference='pi_CIWorkerFailure') then
    raise exception 'Stripe retry exception was lost or crossed merchant account boundary';
  end if;
  if not public.club_resolve_madhouse_stripe_reconciliation_failure('madhouse_franchise','pi_CIWorkerFailure','review_required')
     or exists(select 1 from public.club_list_madhouse_stripe_reconciliation_failures('madhouse_franchise',10) where payment_intent_reference='pi_CIWorkerFailure') then
    raise exception 'Resolved Stripe exception remained in the due retry queue';
  end if;

  -- Home preference set/change/clear stays synchronised across customer and
  -- member rows, with no membership lifecycle mutation.
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub','57000000-0000-4000-8000-000000000010',true);
  perform public.club_set_member_home_location('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011','57000000-0000-4000-8000-000000000002');
  if (select preferred_location_id from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and user_id='57000000-0000-4000-8000-000000000011') is distinct from '57000000-0000-4000-8000-000000000002'::uuid
     or (select preferred_location_id from public.club_customers where id='57000000-0000-4000-8000-000000000101') is distinct from '57000000-0000-4000-8000-000000000002'::uuid then
    raise exception 'Home preference was not synchronised on change';
  end if;
  -- Changing again to Rotherham proves both venue values persist on reload.
  perform public.club_set_member_home_location('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011','57000000-0000-4000-8000-000000000001');
  if (select preferred_location_id from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and user_id='57000000-0000-4000-8000-000000000011') is distinct from '57000000-0000-4000-8000-000000000001'::uuid
     or (select preferred_location_id from public.club_customers where id='57000000-0000-4000-8000-000000000101') is distinct from '57000000-0000-4000-8000-000000000001'::uuid then raise exception 'Rotherham preference did not persist'; end if;
  -- A Club member record with no customer row is still editable and persists.
  perform public.club_set_member_home_location('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000020','57000000-0000-4000-8000-000000000002');
  if (select preferred_location_id from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and user_id='57000000-0000-4000-8000-000000000020') is distinct from '57000000-0000-4000-8000-000000000002'::uuid then raise exception 'Unlinked member home preference did not persist'; end if;
  perform public.club_set_member_home_location('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000020',null);
  if (select preferred_location_id from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and user_id='57000000-0000-4000-8000-000000000020') is not null then raise exception 'Unlinked member home preference did not clear'; end if;
  perform public.club_set_member_home_location('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000011',null);
  if (select preferred_location_id from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and user_id='57000000-0000-4000-8000-000000000011') is not null
     or (select preferred_location_id from public.club_customers where id='57000000-0000-4000-8000-000000000101') is not null then
    raise exception 'Home preference was not synchronised on clear';
  end if;
end;
$$;

do $$
declare
  result jsonb;
  payment_count integer;
  review_reason text;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into public.club_madhouse_stripe_connect_application_bindings(merchant_entity,stripe_account_id,connect_application_id,evidence)
  values('madhouse_franchise','acct_CIFixture','ca_CIFixture','Disposable SQL reconciliation acceptance fixture') on conflict do nothing;

  -- Missing identity must enter the existing review queue before it can scan
  -- imported memberships. Replaying the event keeps one provider ledger row.
  result:=public.club_reconcile_stripe_legacy_payment_intent_v2('ci:no-identity:1','madhouse_franchise','acct_CIFixture','pi_CINoIdentity','ch_CINoIdentity','cus_CIUnlinked',2700,'GBP',now(),'ca_CIFixture',100);
  if result->>'reason' is distinct from 'no_verified_provider_customer_identity' then raise exception 'Missing Stripe identity was not queued for review: %',result; end if;
  result:=public.club_reconcile_stripe_legacy_payment_intent_v2('ci:no-identity:1','madhouse_franchise','acct_CIFixture','pi_CINoIdentity','ch_CINoIdentity','cus_CIUnlinked',2700,'GBP',now(),'ca_CIFixture',100);
  select count(*) into payment_count from public.club_provider_financial_transactions where payment_intent_reference='pi_CINoIdentity';
  select reason_code into review_reason from public.club_membership_legacy_payment_coverage_review review
    join public.club_provider_financial_transactions tx on tx.id=review.provider_transaction_id where tx.payment_intent_reference='pi_CINoIdentity';
  if payment_count<>1 or review_reason is distinct from 'no_verified_provider_customer_identity' then
    raise exception 'Stripe replay duplicated or lost the missing-identity review';
  end if;
end;
$$;

do $$
declare
  payer_customer uuid := '57000000-0000-4000-8000-000000000101';
  membership_id uuid := '57000000-0000-4000-8000-000000000301';
  batch_id uuid := '57000000-0000-4000-8000-000000000401';
  import_id uuid := '57000000-0000-4000-8000-000000000411';
  result jsonb;
  first_elapsed_ms numeric;
  payment_count integer;
  allocation_count integer;
  started timestamptz;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source)
  values(membership_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','10000000-0000-4000-8000-000000000001','active','2026-12-01 00:00:00+00','2027-01-31 23:59:59+00','legacy_import');
  insert into public.club_membership_holders(membership_id,organisation_id,user_id,customer_id,coverage_role) values
    (membership_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,payer_customer,'adult'),
    (membership_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,'57000000-0000-4000-8000-000000000102','adult');
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,imported,agreed_amount_minor,currency,frequency,billing_state,paid_through_date,provider_reconciliation_state)
  values(membership_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','couple',payer_customer,true,2700,'GBP','monthly','active','2027-01-31','reconciled');
  insert into public.club_member_import_batches(id,organisation_id,source_system,original_filename,uploaded_by,status)
  values(batch_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb','clubmanager','disposable stripe candidate fixture.csv','57000000-0000-4000-8000-000000000010','completed');
  insert into public.club_member_import_rows(id,organisation_id,batch_id,source_row_number,raw_values,normalized_values,imported_customer_id,imported_membership_id)
  values(import_id,'fa44592a-1593-4ad3-a621-63a4a4bcbceb',batch_id,2,'{"membership":"Standard Monthly","expiry_date":"2027-01-31","email":"ci-home-member@example.invalid"}'::jsonb,
    '{"membershipName":"Standard Monthly","billingAmount":"27.00","billingInterval":"monthly","endDate":"2027-01-31"}'::jsonb,
    payer_customer,membership_id);
  insert into public.club_member_import_package_mappings(organisation_id,batch_id,source_package,club_product_id,status)
  values('fa44592a-1593-4ad3-a621-63a4a4bcbceb',batch_id,'Standard Monthly','10000000-0000-4000-8000-000000000001','mapped');
  insert into public.club_legacy_membership_review(organisation_id,import_row_id,customer_id,canonical_product_id,
    person_identity_state,billing_evidence_state,billing_interval,verified_recurring_amount_minor,
    responsible_payer_customer_id,evidence_note,review_state,reviewed_by,reviewed_at)
  values('fa44592a-1593-4ad3-a621-63a4a4bcbceb',import_id,payer_customer,'10000000-0000-4000-8000-000000000001',
    'verified','verified','monthly',2700,payer_customer,'Disposable verified shared-contract evidence','reviewed',
    '57000000-0000-4000-8000-000000000010',now());
  insert into public.club_provider_customer_identity_links(organisation_id,provider_type,provider_account_key,
    provider_customer_reference,customer_id,match_basis,reason,verified_by)
  values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','stripe','madhouse_franchise','cus_CIShared',payer_customer,
    'manual_verified','Disposable verified test identity link','57000000-0000-4000-8000-000000000010');

  -- A large set of unrelated imported rows must not expand the provider-customer
  -- candidate set or invoke the expensive evidence function per imported row.
  insert into public.club_member_import_rows(organisation_id,batch_id,source_row_number,raw_values,normalized_values,imported_customer_id)
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb',batch_id,seq+2,'{}'::jsonb,'{}'::jsonb,'57000000-0000-4000-8000-000000000103'
    from generate_series(1,2000) seq;
  started:=clock_timestamp();
  result:=public.club_reconcile_stripe_legacy_payment_intent_v2('ci:shared:1','madhouse_franchise','acct_CIFixture','pi_CIShared','ch_CIShared','cus_CIShared',2700,'GBP','2027-02-01 12:00:00+00','ca_CIFixture',100);
  first_elapsed_ms:=extract(epoch from (clock_timestamp()-started))*1000;
  if result->>'reason' is distinct from 'allocated' and coalesce((result->>'allocated')::boolean,false)=false then
    raise exception 'Verified shared household payment was not reconciled: %, frequency %, imported membership %, imported end date %',result,
      (select sh.frequency from public.club_membership_shared_contracts sh where sh.membership_id='57000000-0000-4000-8000-000000000301'),
      (select ir.normalized_values->>'membershipName' from public.club_member_import_rows ir where ir.id=import_id),
      (select normalized_values->>'endDate' from public.club_member_import_rows where id=import_id);
  end if;
  if first_elapsed_ms>30000 then raise exception 'Indexed shared membership candidate pass exceeded test limit: % ms',first_elapsed_ms; end if;
  result:=public.club_reconcile_stripe_legacy_payment_intent_v2('ci:shared:1','madhouse_franchise','acct_CIFixture','pi_CIShared','ch_CIShared','cus_CIShared',2700,'GBP','2027-02-01 12:00:00+00','ca_CIFixture',100);
  select count(*) into payment_count from public.club_provider_financial_transactions where payment_intent_reference='pi_CIShared';
  select count(*) into allocation_count from public.club_membership_legacy_payment_allocations allocation
    join public.club_provider_financial_transactions tx on tx.id=allocation.provider_transaction_id where tx.payment_intent_reference='pi_CIShared' and allocation.reversed_at is null;
  if payment_count<>1 or allocation_count>1 then raise exception 'Stripe replay created duplicate transactions or household allocations'; end if;

  insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source)
  values('57000000-0000-4000-8000-000000000302','fa44592a-1593-4ad3-a621-63a4a4bcbceb','10000000-0000-4000-8000-000000000001','active','2026-12-01 00:00:00+00','2027-01-31 23:59:59+00','legacy_import');
  insert into public.club_membership_holders(membership_id,organisation_id,user_id,customer_id,coverage_role) values
    ('57000000-0000-4000-8000-000000000302','fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,payer_customer,'adult'),
    ('57000000-0000-4000-8000-000000000302','fa44592a-1593-4ad3-a621-63a4a4bcbceb',null,'57000000-0000-4000-8000-000000000102','adult');
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,imported,agreed_amount_minor,currency,frequency,billing_state,paid_through_date,provider_reconciliation_state)
  values('57000000-0000-4000-8000-000000000302','fa44592a-1593-4ad3-a621-63a4a4bcbceb','couple',payer_customer,true,2700,'GBP','monthly','active','2027-01-31','reconciled');
  insert into public.club_member_import_rows(id,organisation_id,batch_id,source_row_number,raw_values,normalized_values,imported_customer_id,imported_membership_id)
  values('57000000-0000-4000-8000-000000000412','fa44592a-1593-4ad3-a621-63a4a4bcbceb',batch_id,2003,'{"membership":"Standard Monthly","expiry_date":"2027-01-31","email":"ci-home-member@example.invalid"}'::jsonb,
    '{"membershipName":"Standard Monthly","billingAmount":"27.00","billingInterval":"monthly","endDate":"2027-01-31"}'::jsonb,
    payer_customer,'57000000-0000-4000-8000-000000000302');
  insert into public.club_legacy_membership_review(organisation_id,import_row_id,customer_id,canonical_product_id,
    person_identity_state,billing_evidence_state,billing_interval,verified_recurring_amount_minor,
    responsible_payer_customer_id,evidence_note,review_state,reviewed_by,reviewed_at)
  values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','57000000-0000-4000-8000-000000000412',payer_customer,'10000000-0000-4000-8000-000000000001',
    'verified','verified','monthly',2700,payer_customer,'Disposable second verified shared-contract evidence','reviewed',
    '57000000-0000-4000-8000-000000000010',now());
  result:=public.club_reconcile_stripe_legacy_payment_intent_v2('ci:ambiguous:1','madhouse_franchise','acct_CIFixture','pi_CIAmbiguous','ch_CIAmbiguous','cus_CIShared',2700,'GBP','2027-02-01 12:00:00+00','ca_CIFixture',100);
  if result->>'reason' is distinct from 'multiple_memberships_need_manager_match' then
    raise exception 'Ambiguous imported household match was not held for review: %',result;
  end if;
end;
$$;

rollback;
