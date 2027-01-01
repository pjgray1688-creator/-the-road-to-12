-- Correct the production-side legacy payment hotfix and membership-profile
-- projections without replaying the already-applied 2027-04-05 migration.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

-- Reassert the joining-reference columns required by signed account-scoped
-- GoCardless events. ADD IF NOT EXISTS is safe on the already-upgraded schema.
alter table public.club_membership_join_requests
  add column if not exists gocardless_redirect_flow_id text,
  add column if not exists gocardless_mandate_id text,
  add column if not exists gocardless_account_key text;
alter table public.club_membership_join_requests
  drop constraint if exists club_membership_join_requests_gocardless_account_check;
alter table public.club_membership_join_requests
  add constraint club_membership_join_requests_gocardless_account_check
  check(gocardless_account_key is null or gocardless_account_key in ('carlton','rotherham'));

create table if not exists public.club_madhouse_stripe_connect_application_bindings (
  merchant_entity text not null check(merchant_entity in ('madhouse_franchise','madhouse_products_services')),
  stripe_account_id text not null check(stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  connect_application_id text not null check(connect_application_id ~ '^ca_[A-Za-z0-9]+$'),
  evidence text not null,
  created_at timestamptz not null default now(),
  primary key(merchant_entity,stripe_account_id,connect_application_id)
);
alter table public.club_madhouse_stripe_connect_application_bindings enable row level security;
revoke all on public.club_madhouse_stripe_connect_application_bindings from public,anon,authenticated,service_role;

-- The earlier signed, durable Club Manager Connect events are the identity
-- source. Register an app only when that account has exactly one observed app.
insert into public.club_madhouse_stripe_connect_application_bindings(merchant_entity,stripe_account_id,connect_application_id,evidence)
select c.merchant_entity,c.stripe_account_id,min(c.connect_application_id),
  'Unique application on signed historical Club Manager Connect PaymentIntent webhook events'
from public.club_stripe_webhook_classifications c
where c.classification='external_connect_payment'
  and c.stripe_event_type in ('payment_intent.payment_failed','payment_intent.processing','payment_intent.succeeded')
  and c.connect_application_id is not null
group by c.merchant_entity,c.stripe_account_id
having count(distinct c.connect_application_id)=1
on conflict do nothing;

create or replace function public.club_madhouse_stripe_connect_application_verified(
  p_merchant_entity text,p_stripe_account_id text,p_application_id text
) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.club_madhouse_stripe_connect_application_bindings b
    where b.merchant_entity=p_merchant_entity and b.stripe_account_id=p_stripe_account_id
      and b.connect_application_id=p_application_id)
$$;
alter function public.club_madhouse_stripe_connect_application_verified(text,text,text) owner to postgres;
revoke all on function public.club_madhouse_stripe_connect_application_verified(text,text,text) from public,anon,authenticated;
grant execute on function public.club_madhouse_stripe_connect_application_verified(text,text,text) to service_role;

create or replace function public.club_is_verified_imported_stripe_membership_payment(
  p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid,
  p_stripe_account_id text,p_connect_application_id text
) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(
    select 1
    from public.club_provider_financial_transactions tx
    join public.club_provider_customer_identity_links link
      on link.organisation_id=tx.organisation_id and link.provider_type='stripe'
      and link.provider_account_key=tx.provider_account_key
      and link.provider_customer_reference=tx.provider_customer_reference and link.customer_id=p_customer_id
    join public.club_member_import_rows ir on ir.organisation_id=tx.organisation_id
      and ir.imported_customer_id=p_customer_id and ir.imported_membership_id=p_membership_id
    join public.club_member_import_batches batch on batch.id=ir.batch_id and batch.organisation_id=ir.organisation_id
      and batch.source_system='clubmanager'
    join public.club_member_import_package_mappings mapping on mapping.batch_id=ir.batch_id
      and mapping.organisation_id=ir.organisation_id and mapping.club_product_id=(select m.product_id from public.club_memberships m
        where m.id=p_membership_id and m.organisation_id=tx.organisation_id)
      and lower(mapping.source_package)=lower(ir.normalized_values->>'membershipName') and mapping.status in ('mapped','manual')
    join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
      and m.id=p_membership_id and m.source='legacy_import' and m.status in ('active','expired')
      and m.ended_at is null and m.end_requested_at is null
    join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and product.currency='GBP'
    left join public.club_membership_shared_contracts shared on shared.membership_id=m.id and shared.organisation_id=m.organisation_id
    where tx.id=p_provider_transaction_id and tx.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and tx.provider_type='stripe' and tx.provider_account_key in ('madhouse_franchise','madhouse_products_services')
      and tx.event_kind='payment' and tx.provider_status='succeeded' and not coalesce(tx.r12_duplicate,false)
      and tx.amount_minor=coalesce(shared.agreed_amount_minor,product.price_minor) and upper(tx.currency)='GBP'
      and public.club_madhouse_stripe_connect_application_verified(tx.provider_account_key,p_stripe_account_id,p_connect_application_id)
      and not exists(select 1 from public.club_legacy_membership_review review
        where review.organisation_id=ir.organisation_id and review.import_row_id=ir.id)
      and (exists(select 1 from public.club_membership_holders holder where holder.membership_id=m.id
          and holder.organisation_id=m.organisation_id and holder.customer_id=p_customer_id)
        or exists(select 1 from public.club_membership_shared_contracts payer where payer.membership_id=m.id
          and payer.organisation_id=m.organisation_id and payer.responsible_payer_customer_id=p_customer_id))
      and lower(coalesce(shared.frequency,ir.normalized_values->>'membershipName',mapping.source_package)) ~ '(monthly|month|quarterly|annual|yearly|weekly|fortnightly)'
  )
$$;
alter function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) to service_role;

-- Add a narrowly checked imported-data fallback to the existing allocator.
-- The review table remains authoritative where a review exists; no synthetic
-- review rows are created. The helper is checked again at allocation time.
do $allocator_patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure) into definition;
  needle := '  if p_membership_id is null then' || E'\n';
  replacement := E'  if tx.provider_type=''stripe'' and p_membership_id is not null\n'
    || '     and public.club_is_verified_imported_stripe_membership_payment(tx.id,p_membership_id,customer_row.id,'
    || 'p_provider_evidence->>''stripe_account_id'',p_provider_evidence->>''connect_application_id'') then' || E'\n'
    || '    candidate_ids:=array_append(coalesce(candidate_ids,''{}''::uuid[]),p_membership_id);' || E'\n'
    || '  end if;' || E'\n' || needle;
  if position(needle in definition)=0 then raise exception 'Production allocator membership selection point has changed'; end if;
  definition:=replace(definition,needle,replacement);
  needle := '  if coalesce(cardinality(expected_amount),0)<>1 or expected_amount[1]<>tx.amount_minor' || E'\n';
  replacement := E'  if coalesce(cardinality(expected_amount),0)=0 and tx.provider_type=''stripe'' and p_membership_id is not null\n'
    || '     and public.club_is_verified_imported_stripe_membership_payment(tx.id,p_membership_id,customer_row.id,'
    || 'p_provider_evidence->>''stripe_account_id'',p_provider_evidence->>''connect_application_id'') then' || E'\n'
    || '    expected_amount:=array[tx.amount_minor];' || E'\n'
    || '    expected_interval:=array[case when lower(coalesce((select shared.frequency from public.club_membership_shared_contracts shared where shared.membership_id=p_membership_id and shared.organisation_id=p_organisation_id),'''')) in (''weekly'',''fortnightly'',''monthly'',''quarterly'',''annual'') then lower((select shared.frequency from public.club_membership_shared_contracts shared where shared.membership_id=p_membership_id and shared.organisation_id=p_organisation_id)) else case when lower(coalesce((select ir.normalized_values->>''membershipName'' from public.club_member_import_rows ir where ir.organisation_id=p_organisation_id and ir.imported_membership_id=p_membership_id limit 1),'''')) like ''%fortnight%'' then ''fortnightly'' when lower(coalesce((select ir.normalized_values->>''membershipName'' from public.club_member_import_rows ir where ir.organisation_id=p_organisation_id and ir.imported_membership_id=p_membership_id limit 1),'''')) like ''%weekly%'' then ''weekly'' when lower(coalesce((select ir.normalized_values->>''membershipName'' from public.club_member_import_rows ir where ir.organisation_id=p_organisation_id and ir.imported_membership_id=p_membership_id limit 1),'''')) like ''%quarter%'' then ''quarterly'' when lower(coalesce((select ir.normalized_values->>''membershipName'' from public.club_member_import_rows ir where ir.organisation_id=p_organisation_id and ir.imported_membership_id=p_membership_id limit 1),'''')) ~ ''(annual|yearly)'' then ''annual'' else ''monthly'' end end];' || E'\n'
    || '  end if;' || E'\n' || needle;
  if position(needle in definition)=0 then raise exception 'Production allocator evidence check has changed'; end if;
  definition:=replace(definition,needle,replacement);
  execute definition;
end;
$allocator_patch$;

-- Reconcile a signed successful PI using a verified Stripe identity and one
-- exact imported recurring membership. Billing period is derived from the
-- immutable Club Manager expiry boundary and actual provider payment time.
create or replace function public.club_reconcile_stripe_legacy_payment_intent_v2(
  p_provider_event_key text,p_account_key text,p_stripe_account_id text,
  p_payment_intent_reference text,p_charge_reference text,p_customer_reference text,
  p_amount_minor integer,p_currency text,p_created_at timestamptz,
  p_connect_application_id text,p_application_fee_minor integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'; tx public.club_provider_financial_transactions%rowtype;
  linked_customer uuid; candidate_ids uuid[]; membership_row public.club_memberships%rowtype;
  import_row public.club_member_import_rows%rowtype; shared_row public.club_membership_shared_contracts%rowtype;
  billing_interval text; anchor_at timestamptz; cover_start timestamptz; cover_end timestamptz;
  evidence jsonb; result jsonb; canonical_ref text; matching_rows integer; period_days integer;
begin
  if auth.role() is distinct from 'service_role' or nullif(btrim(p_provider_event_key),'') is null
     or p_account_key not in ('madhouse_franchise','madhouse_products_services')
     or coalesce(p_stripe_account_id,'') !~ '^acct_[A-Za-z0-9]+$'
     or coalesce(p_payment_intent_reference,'') !~ '^pi_[A-Za-z0-9]+$'
     or coalesce(p_charge_reference,'') !~ '^ch_[A-Za-z0-9]+$'
     or coalesce(p_customer_reference,'') !~ '^cus_[A-Za-z0-9]+$'
     or p_amount_minor is null or p_amount_minor<=0 or upper(coalesce(p_currency,''))<>'GBP'
     or p_created_at is null or coalesce(p_connect_application_id,'') !~ '^ca_[A-Za-z0-9]+$'
     or p_application_fee_minor is null or p_application_fee_minor<=0
     or not public.club_madhouse_stripe_connect_application_verified(p_account_key,p_stripe_account_id,p_connect_application_id) then
    raise exception 'Signed legacy Stripe PaymentIntent is outside the verified Club Manager account and application' using errcode='22023';
  end if;
  canonical_ref:=p_charge_reference;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(org_id::text),pg_catalog.hashtext(p_account_key||':'||p_payment_intent_reference));
  if exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=p_account_key and a.stripe_payment_intent_id=p_payment_intent_reference)
     or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=p_account_key and j.stripe_payment_intent_id=p_payment_intent_reference)
     or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=p_account_key and e.payment_intent_id=p_payment_intent_reference) then
    return jsonb_build_object('allocated',false,'reason','r12_payment_excluded');
  end if;
  select count(*) into matching_rows from public.club_provider_financial_transactions t where t.organisation_id=org_id
    and t.provider_type='stripe' and t.provider_account_key=p_account_key and t.payment_intent_reference=p_payment_intent_reference and t.event_kind='payment';
  if matching_rows>1 then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,provider_evidence,review_state,last_checked_at)
    select org_id,t.id,'duplicate_provider_payment_intent',jsonb_build_object('payment_intent_reference',p_payment_intent_reference,'provider_event_key',p_provider_event_key),'open',now()
      from public.club_provider_financial_transactions t where t.organisation_id=org_id and t.provider_type='stripe'
        and t.provider_account_key=p_account_key and t.payment_intent_reference=p_payment_intent_reference and t.event_kind='payment'
      on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','duplicate_provider_payment_intent');
  end if;
  select * into tx from public.club_provider_financial_transactions t where t.organisation_id=org_id and t.provider_type='stripe'
    and t.provider_account_key=p_account_key and t.payment_intent_reference=p_payment_intent_reference and t.event_kind='payment' for update;
  if not found then
    insert into public.club_provider_financial_transactions(organisation_id,provider_type,provider_account_key,provider_transaction_reference,
      provider_customer_reference,provider_status,amount_minor,currency,provider_created_at,provider_status_updated_at,event_kind,
      payment_intent_reference,charge_reference,gross_minor,provider_metadata,source_reason,reconciliation_state)
    values(org_id,'stripe',p_account_key,canonical_ref,p_customer_reference,'succeeded',p_amount_minor,'GBP',p_created_at,now(),'payment',
      p_payment_intent_reference,p_charge_reference,p_amount_minor,jsonb_build_object('source','club_manager_payment_intent',
      'stripe_account_id',p_stripe_account_id,'connect_application_id',p_connect_application_id,'application_fee_minor',p_application_fee_minor,
      'event_id',p_provider_event_key),'Signed Club Manager PaymentIntent reconciliation','unmatched') returning * into tx;
  elsif tx.provider_customer_reference is distinct from p_customer_reference or tx.amount_minor<>p_amount_minor or tx.currency<>'GBP'
     or tx.provider_status<>'succeeded' or coalesce(tx.r12_duplicate,false) or tx.charge_reference is distinct from p_charge_reference then
    raise exception 'Successful PaymentIntent conflicts with imported Stripe financial history' using errcode='23505';
  else
    update public.club_provider_financial_transactions set last_seen_at=now(),provider_metadata=provider_metadata||
      jsonb_build_object('stripe_account_id',p_stripe_account_id,'connect_application_id',p_connect_application_id,
        'application_fee_minor',p_application_fee_minor,'last_webhook_event_id',p_provider_event_key) where id=tx.id returning * into tx;
  end if;
  if exists(select 1 from public.club_membership_legacy_payment_allocations a where a.organisation_id=org_id and a.provider_transaction_id=tx.id) then
    return jsonb_build_object('allocated',true,'already_allocated',true,'provider_transaction_id',tx.id);
  end if;
  select link.customer_id into linked_customer from public.club_provider_customer_identity_links link
    where link.organisation_id=org_id and link.provider_type='stripe' and link.provider_account_key=p_account_key
      and link.provider_customer_reference=p_customer_reference;
  evidence:=jsonb_build_object('provider_transaction_reference',tx.provider_transaction_reference,'provider_customer_reference',p_customer_reference,
    'payment_intent_reference',p_payment_intent_reference,'amount_minor',p_amount_minor::text,'currency','GBP',
    'connect_application_id',p_connect_application_id,'application_fee_minor',p_application_fee_minor::text,
    'stripe_account_id',p_stripe_account_id,'provider_event_key',p_provider_event_key);
  select array_agg(distinct eligible.membership_id order by eligible.membership_id) into candidate_ids from (
    select m.id membership_id from public.club_legacy_membership_review review
      join public.club_member_import_rows ir on ir.id=review.import_row_id and ir.organisation_id=review.organisation_id
      join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
      join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
      where review.organisation_id=org_id and review.review_state='reviewed' and review.person_identity_state='verified'
        and review.billing_evidence_state='verified' and review.verified_recurring_amount_minor=p_amount_minor
        and review.billing_interval in ('weekly','fortnightly','monthly','quarterly','annual')
        and m.status in ('active','expired') and m.ended_at is null and m.end_requested_at is null
        and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
        and (review.customer_id=linked_customer or review.responsible_payer_customer_id=linked_customer
          or exists(select 1 from public.club_membership_shared_contracts sh where sh.membership_id=m.id and sh.organisation_id=org_id and sh.responsible_payer_customer_id=linked_customer))
        and (exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.organisation_id=org_id and h.customer_id=linked_customer)
          or exists(select 1 from public.club_membership_shared_contracts sh where sh.membership_id=m.id and sh.organisation_id=org_id and sh.responsible_payer_customer_id=linked_customer))
      union
    select m.id membership_id from public.club_member_import_rows ir
      join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
      where m.organisation_id=org_id and ir.imported_customer_id=linked_customer
        and public.club_is_verified_imported_stripe_membership_payment(tx.id,m.id,linked_customer,p_stripe_account_id,p_connect_application_id)
  ) eligible;
  if coalesce(cardinality(candidate_ids),0)<>1 then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
      coalesce(candidate_ids,'{}'::uuid[]),evidence,'open',now()) on conflict(organisation_id,provider_transaction_id) do update
       set reason_code=excluded.reason_code,candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,
         review_state=case when club_membership_legacy_payment_coverage_review.review_state='resolved' then 'resolved' else 'open' end,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason',case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end);
  end if;
  select * into membership_row from public.club_memberships m where m.id=candidate_ids[1] and m.organisation_id=org_id;
  select * into import_row from public.club_member_import_rows ir where ir.organisation_id=org_id and ir.imported_membership_id=membership_row.id
    and ir.imported_customer_id=linked_customer order by ir.updated_at desc limit 1;
  select * into shared_row from public.club_membership_shared_contracts sh where sh.organisation_id=org_id and sh.membership_id=membership_row.id;
  billing_interval:=case when lower(coalesce(shared_row.frequency,'')) in ('weekly','fortnightly','monthly','quarterly','annual') then lower(shared_row.frequency)
    when lower(coalesce(import_row.normalized_values->>'membershipName','')) like '%fortnight%' then 'fortnightly'
    when lower(coalesce(import_row.normalized_values->>'membershipName','')) like '%weekly%' then 'weekly'
    when lower(coalesce(import_row.normalized_values->>'membershipName','')) like '%quarter%' then 'quarterly'
    when lower(coalesce(import_row.normalized_values->>'membershipName','')) ~ '(annual|yearly)' then 'annual'
    when lower(coalesce(import_row.normalized_values->>'membershipName','')) like '%month%' then 'monthly' else null end;
  if billing_interval is null or coalesce(import_row.normalized_values->>'endDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'legacy_billing_period_evidence_incomplete',candidate_ids,evidence,'open',now()) on conflict(organisation_id,provider_transaction_id) do update
      set reason_code=excluded.reason_code,candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','legacy_billing_period_evidence_incomplete');
  end if;
  anchor_at:=((import_row.normalized_values->>'endDate')::date+1)::timestamp at time zone 'Europe/London';
  select period_start into cover_start from generate_series(-120,120) as offsets(months)
    cross join lateral (select anchor_at+(offsets.months*case billing_interval when 'weekly' then interval '1 week' when 'fortnightly' then interval '2 weeks'
      when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months' else interval '1 year' end) period_start) period
    order by abs(extract(epoch from (period_start-p_created_at))) limit 1;
  cover_end:=public.club_next_membership_billing_due(cover_start,billing_interval);
  if cover_end is null or abs(extract(epoch from (cover_start-p_created_at)))>10*86400 then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'payment_date_not_near_billing_boundary',candidate_ids,evidence||jsonb_build_object('coverage_start_at',cover_start,'coverage_end_at',cover_end),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','payment_date_not_near_billing_boundary');
  end if;
  if exists(select 1 from public.club_membership_legacy_payment_allocations prior where prior.organisation_id=org_id
      and prior.membership_id=membership_row.id and prior.provider_transaction_id<>tx.id
      and prior.coverage_start_at=cover_start and prior.coverage_end_at=cover_end and prior.reversed_at is null)
     or exists(select 1 from public.club_manual_membership_payment_allocations allocation
       where allocation.organisation_id=org_id and allocation.membership_id=membership_row.id
         and allocation.billing_period_start::timestamp at time zone 'Europe/London'=cover_start
         and (allocation.billing_period_end+1)::timestamp at time zone 'Europe/London'=cover_end)
     or exists(select 1 from public.club_membership_billing_obligations obligation
       where obligation.organisation_id=org_id and obligation.membership_id=membership_row.id and obligation.state='paid'
         and obligation.coverage_start_at=cover_start and obligation.coverage_end_at=cover_end) then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'billing_period_already_has_payment',candidate_ids,evidence||jsonb_build_object('coverage_start_at',cover_start,'coverage_end_at',cover_end),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','billing_period_already_has_payment');
  end if;
  evidence:=evidence||jsonb_build_object('billing_reason','legacy_payment_intent_cycle','billing_interval',billing_interval,
    'coverage_start_at',cover_start,'coverage_end_at',cover_end);
  result:=public.club_allocate_verified_legacy_membership_payment(null,org_id,tx.id,membership_row.id,cover_start,cover_end,evidence,
    'Signed verified provider webhook: standalone Club Manager Stripe PaymentIntent');
  if coalesce((result->>'allocated')::boolean,false) then
    update public.club_provider_financial_transactions set membership_id=membership_row.id,customer_id=linked_customer,
      reconciliation_state='matched',last_seen_at=now() where id=tx.id and organisation_id=org_id;
  end if;
  return result;
end;
$$;
alter function public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer) owner to postgres;
revoke all on function public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer) from public,anon,authenticated;
grant execute on function public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer) to service_role;

-- Existing profile page calls are not staff actions. Keep historic audit rows,
-- but stop generating them on every profile render and omit those fetch traces.
create or replace function public.club_get_member_emergency_contact(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.club_customers%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    or not public.club_has_active_role(p_organisation_id,array['gym_staff','gym_admin','owner','trainer']) then
    raise exception 'Emergency contact access is not permitted' using errcode='42501';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id;
  if not found then raise exception 'Customer is not in this organisation' using errcode='P0002'; end if;
  return jsonb_build_object('name',c.emergency_contact_name,'phone',c.emergency_contact_phone);
end;
$$;
revoke all on function public.club_get_member_emergency_contact(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_member_emergency_contact(uuid,uuid) to authenticated;

create or replace function public.club_get_member_profile_audit_activity(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    or not exists(select 1 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=auth.uid()
      and staff.active and staff.role in ('owner','gym_admin','gym_staff','trainer')) then
    raise exception 'Member activity is not available' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Member activity is not available' using errcode='P0002';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'at',e.created_at,'action',e.action,'target_type',e.target_type,
    'reason',e.reason,'metadata',e.metadata,'actor_role',e.actor_role,
    'actor_name',case when e.actor_role='system' then null else (select c.display_name from public.club_customers c
      where c.organisation_id=e.organisation_id and c.user_id=e.actor_user_id limit 1) end) order by e.created_at desc),'[]'::jsonb)
    into result
  from (select * from public.club_audit_events e where e.organisation_id=p_organisation_id
    and e.action<>'member.emergency_contact_viewed'
    and (e.target_id=p_customer_id or exists(select 1 from public.club_membership_holders h
      join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=p_organisation_id and m.id=e.target_id
        and (h.customer_id=p_customer_id or exists(select 1 from public.club_customers c
          where c.id=p_customer_id and c.organisation_id=p_organisation_id and c.user_id=h.user_id))))
    and (e.action like 'membership.%' or e.action like 'payment.%' or e.action like 'member.%' or e.target_type in ('membership','customer'))
    order by e.created_at desc limit 100) e;
  return result;
end;
$$;
revoke all on function public.club_get_member_profile_audit_activity(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_member_profile_audit_activity(uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
