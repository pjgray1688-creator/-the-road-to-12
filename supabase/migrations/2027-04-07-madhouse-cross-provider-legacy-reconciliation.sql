-- Cross-provider Club Manager reconciliation for Madhouse. This migration
-- preserves the already-applied Stripe hotfix and replaces the review-only
-- eligibility gate with evidence-backed imported membership matching.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

create or replace function public.club_madhouse_imported_recurring_terms(
  p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid
) returns table(amount_minor integer,billing_interval text)
language sql stable security definer set search_path=pg_catalog,public as $$
  with evidence as (
    select ir.id import_row_id,m.id membership_id,m.organisation_id,m.product_id,
      lower(coalesce(ir.normalized_values->>'membershipName',mapping.source_package)) package_name,
      nullif(regexp_replace(coalesce(ir.normalized_values->>'billingAmount',''),'[^0-9.]','','g'),'')::numeric source_amount,
      lower(coalesce(shared.frequency,ir.normalized_values->>'billingInterval',ir.normalized_values->>'frequency','')) source_interval,
      shared.agreed_amount_minor,product.price_minor,lower(product.name) product_name,
      tx.provider_type,tx.provider_account_key,tx.provider_status,tx.provider_customer_reference,
      tx.provider_mandate_reference,tx.amount_minor tx_amount,tx.currency,tx.r12_duplicate
    from public.club_provider_financial_transactions tx
    join public.club_provider_customer_identity_links link on link.organisation_id=tx.organisation_id
      and link.provider_type=tx.provider_type and link.provider_account_key=tx.provider_account_key
      and link.provider_customer_reference=tx.provider_customer_reference and link.customer_id=p_customer_id
    join public.club_member_import_rows ir on ir.organisation_id=tx.organisation_id
      and ir.imported_membership_id=p_membership_id and (ir.imported_customer_id=p_customer_id
        or ir.matched_user_id=(select c.user_id from public.club_customers c where c.id=p_customer_id and c.organisation_id=tx.organisation_id)
        or exists(select 1 from public.club_membership_holders holder where holder.membership_id=p_membership_id
          and holder.organisation_id=tx.organisation_id and holder.user_id=(select c.user_id from public.club_customers c where c.id=p_customer_id and c.organisation_id=tx.organisation_id)))
    join public.club_member_import_batches batch on batch.id=ir.batch_id and batch.organisation_id=ir.organisation_id
      and batch.source_system='clubmanager'
    join public.club_member_import_package_mappings mapping on mapping.batch_id=ir.batch_id
      and mapping.organisation_id=ir.organisation_id and mapping.club_product_id=(select m0.product_id
        from public.club_memberships m0 where m0.id=p_membership_id and m0.organisation_id=tx.organisation_id)
      and lower(mapping.source_package)=lower(ir.normalized_values->>'membershipName') and mapping.status in ('mapped','manual')
    join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
      and m.source='legacy_import' and m.status in ('active','expired') and m.ended_at is null and m.end_requested_at is null
    join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and product.currency='GBP'
    left join public.club_membership_shared_contracts shared on shared.membership_id=m.id and shared.organisation_id=m.organisation_id
    where tx.id=p_provider_transaction_id and m.id=p_membership_id and (tx.customer_id is null or tx.customer_id=p_customer_id)
      and tx.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and tx.provider_type in ('stripe','gocardless') and (tx.provider_type='gocardless' or tx.event_kind='payment')
      and tx.provider_status in ('succeeded','confirmed','paid_out','late_failure_settled')
      and not coalesce(tx.r12_duplicate,false) and upper(tx.currency)='GBP'
      and (exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.organisation_id=m.organisation_id
            and (h.customer_id=p_customer_id or h.user_id=(select c.user_id from public.club_customers c where c.id=p_customer_id and c.organisation_id=m.organisation_id)))
        or exists(select 1 from public.club_membership_shared_contracts sh where sh.membership_id=m.id and sh.organisation_id=m.organisation_id and sh.responsible_payer_customer_id=p_customer_id))
      and not exists(select 1 from public.club_legacy_membership_review review where review.organisation_id=ir.organisation_id and review.import_row_id=ir.id
        and (review.review_state<>'reviewed' or review.person_identity_state<>'verified' or review.billing_evidence_state<>'verified'))
      and (tx.provider_type<>'gocardless' or tx.provider_mandate_reference is not null)
  ), priced as (
    select e.*,case
      when e.agreed_amount_minor>0 then e.agreed_amount_minor
      when e.source_amount>0 then round(e.source_amount*100)::integer
      when e.price_minor>0 then e.price_minor else null end agreed_minor,
      case
        when e.source_interval in ('weekly','fortnightly','monthly','quarterly','annual') then e.source_interval
        when e.package_name like '%fortnight%' then 'fortnightly'
        when e.package_name like '%weekly%' then 'weekly'
        when e.package_name like '%quarter%' then 'quarterly'
        when e.package_name ~ '(annual|yearly)' then 'annual'
        when e.package_name like '%month%' then 'monthly'
        when e.product_name in ('standard monthly','concession monthly','couples membership','family membership','off peak','off peak membership') then 'monthly'
        else null end interval_value
    from evidence e
  )
  select p.agreed_minor,p.interval_value from priced p
   where p.agreed_minor=p.tx_amount and p.interval_value is not null
     and (p.agreed_amount_minor is null or p.agreed_amount_minor<=0 or p.agreed_amount_minor=p.tx_amount)
     and (p.source_amount is null or p.source_amount<=0 or round(p.source_amount*100)::integer=p.tx_amount)
     and (p.price_minor<=0 or p.price_minor=p.tx_amount)
     and not exists(select 1 from public.club_legacy_membership_review reviewed
       where reviewed.organisation_id=p.organisation_id and reviewed.import_row_id=p.import_row_id
         and reviewed.review_state='reviewed' and (reviewed.person_identity_state<>'verified'
           or reviewed.billing_evidence_state<>'verified' or reviewed.verified_recurring_amount_minor<>p.tx_amount
           or reviewed.billing_interval<>p.interval_value))
$$;
alter function public.club_madhouse_imported_recurring_terms(uuid,uuid,uuid) owner to postgres;
revoke all on function public.club_madhouse_imported_recurring_terms(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_madhouse_imported_recurring_terms(uuid,uuid,uuid) to service_role;

create or replace function public.club_is_verified_imported_stripe_membership_payment(
  p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid,
  p_stripe_account_id text,p_connect_application_id text
) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.club_provider_financial_transactions tx
    where tx.id=p_provider_transaction_id and tx.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and tx.provider_type='stripe' and tx.provider_account_key in ('madhouse_franchise','madhouse_products_services')
      and public.club_madhouse_stripe_connect_application_verified(tx.provider_account_key,p_stripe_account_id,p_connect_application_id)
      and exists(select 1 from public.club_madhouse_imported_recurring_terms(tx.id,p_membership_id,p_customer_id)))
$$;
alter function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) to service_role;

create or replace function public.club_madhouse_imported_payment_evidence(
  p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid,p_provider_evidence jsonb
) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.club_madhouse_imported_recurring_terms(p_provider_transaction_id,p_membership_id,p_customer_id))
    and exists(select 1 from public.club_provider_financial_transactions tx
      where tx.id=p_provider_transaction_id and tx.provider_type='gocardless'
        and tx.provider_account_key in ('carlton','rotherham') and tx.provider_mandate_reference is not null
        and tx.provider_mandate_reference=p_provider_evidence->>'mandate_reference'
        and tx.provider_customer_reference=p_provider_evidence->>'provider_customer_reference'
        and (p_provider_evidence->>'amount_minor')=tx.amount_minor::text and upper(p_provider_evidence->>'currency')='GBP')
    or exists(select 1 from public.club_is_verified_imported_stripe_membership_payment(
      p_provider_transaction_id,p_membership_id,p_customer_id,p_provider_evidence->>'stripe_account_id',p_provider_evidence->>'connect_application_id'))
$$;
alter function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) owner to postgres;
revoke all on function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) to service_role;

-- Upgrade the shared allocator in place. The membership-specific fallback is
-- checked against the provider identity, import mapping, payment amount and
-- recurring cadence by the helper above. It never creates review records.
do $allocator$
declare d text; n text; r text;
begin
  select pg_get_functiondef('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure) into d;
  n:='  if p_membership_id is null then'||E'\n';
  r:='  if p_membership_id is not null and public.club_madhouse_imported_payment_evidence(tx.id,p_membership_id,customer_row.id,p_provider_evidence) then'||E'\n'
    ||'    candidate_ids:=array_append(coalesce(candidate_ids,''{}''::uuid[]),p_membership_id);'||E'\n'
    ||'  end if;'||E'\n'||n;
  if position(n in d)=0 then raise exception 'Allocator membership decision point changed; refusing migration'; end if;
  d:=replace(d,n,r);
  n:='  if coalesce(cardinality(expected_amount),0)<>1 or expected_amount[1]<>tx.amount_minor'||E'\n';
  r:='  if coalesce(cardinality(expected_amount),0)=0 and p_membership_id is not null then'||E'\n'
    ||'    select array_agg(distinct terms.amount_minor),array_agg(distinct terms.billing_interval)'||E'\n'
    ||'      into expected_amount,expected_interval from public.club_madhouse_imported_recurring_terms(tx.id,membership_row.id,customer_row.id) terms;'||E'\n'
    ||'  end if;'||E'\n'||n;
  if position(n in d)=0 then raise exception 'Allocator amount decision point changed; refusing migration'; end if;
  d:=replace(d,n,r);
  n:='or tx.provider_status<>''paid_out''';
  r:='or tx.provider_status not in (''confirmed'',''paid_out'',''late_failure_settled'')';
  if position(n in d)=0 then raise exception 'Allocator GoCardless settlement guard changed; refusing migration'; end if;
  d:=replace(d,n,r);
  n:='or tx.provider_subscription_reference is null';
  r:='or (tx.provider_subscription_reference is null and tx.provider_mandate_reference is null)';
  if position(n in d)=0 then raise exception 'Allocator GoCardless mandate guard changed; refusing migration'; end if;
  d:=replace(d,n,r);
  n:='or tx.provider_subscription_reference is distinct from p_provider_evidence->>''provider_subscription_reference''';
  r:='or (tx.provider_subscription_reference is not null and tx.provider_subscription_reference is distinct from p_provider_evidence->>''provider_subscription_reference'')'||E'\n'
    ||'       or tx.provider_mandate_reference is distinct from p_provider_evidence->>''mandate_reference''';
  if position(n in d)=0 then raise exception 'Allocator GoCardless subscription evidence guard changed; refusing migration'; end if;
  d:=replace(d,n,r);
  n:='  ends_after:=greatest(coalesce(membership_row.ends_at,membership_row.starts_at),p_coverage_end_at);';
  r:='  if exists(select 1 from public.club_provider_financial_transactions duplicate'||E'\n'
    ||'      where duplicate.organisation_id=p_organisation_id and duplicate.id<>tx.id'||E'\n'
    ||'        and duplicate.provider_type in (''stripe'',''gocardless'') and duplicate.provider_status in (''succeeded'',''confirmed'',''paid_out'',''late_failure_settled'')'||E'\n'
    ||'        and not coalesce(duplicate.r12_duplicate,false) and duplicate.amount_minor=tx.amount_minor'||E'\n'
    ||'        and coalesce(duplicate.customer_id,(select identity.customer_id from public.club_provider_customer_identity_links identity'||E'\n'
    ||'          where identity.organisation_id=duplicate.organisation_id and identity.provider_type=duplicate.provider_type'||E'\n'
    ||'            and identity.provider_account_key=duplicate.provider_account_key and identity.provider_customer_reference=duplicate.provider_customer_reference))=customer_row.id'||E'\n'
    ||'        and coalesce(duplicate.charge_date::timestamp at time zone ''UTC'',duplicate.provider_created_at)>=p_coverage_start_at'||E'\n'
    ||'        and coalesce(duplicate.charge_date::timestamp at time zone ''UTC'',duplicate.provider_created_at)<p_coverage_end_at'||E'\n'
    ||'        and exists(select 1 from public.club_madhouse_imported_recurring_terms(duplicate.id,membership_row.id,customer_row.id))'||E'\n'
    ||'        and not exists(select 1 from public.club_membership_legacy_payment_allocations allocated where allocated.organisation_id=p_organisation_id'||E'\n'
    ||'          and allocated.provider_transaction_id=duplicate.id and allocated.reversed_at is null)) then'||E'\n'
    ||'    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)'||E'\n'
    ||'    values(p_organisation_id,tx.id,''multiple_successful_payments_in_one_billing_period'',array[membership_row.id],p_provider_evidence,''open'',now())'||E'\n'
    ||'    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();'||E'\n'
    ||'    return jsonb_build_object(''allocated'',false,''reason'',''multiple_successful_payments_in_one_billing_period'');'||E'\n'
    ||'  end if;'||E'\n'
    ||'  if exists(select 1 from public.club_membership_legacy_payment_allocations other'||E'\n'
    ||'      where other.organisation_id=p_organisation_id and other.membership_id=membership_row.id'||E'\n'
    ||'        and other.provider_transaction_id<>tx.id and other.reversed_at is null'||E'\n'
    ||'        and tstzrange(other.coverage_start_at,other.coverage_end_at,''[)'') && tstzrange(p_coverage_start_at,p_coverage_end_at,''[)''))'||E'\n'
    ||'     or exists(select 1 from public.club_manual_membership_payment_allocations manual'||E'\n'
    ||'      where manual.organisation_id=p_organisation_id and manual.membership_id=membership_row.id'||E'\n'
    ||'        and manual.billing_period_start::timestamp at time zone ''Europe/London''<p_coverage_end_at'||E'\n'
    ||'        and (manual.billing_period_end+1)::timestamp at time zone ''Europe/London''>p_coverage_start_at)'||E'\n'
    ||'     or exists(select 1 from public.club_membership_billing_obligations obligation'||E'\n'
    ||'      where obligation.organisation_id=p_organisation_id and obligation.membership_id=membership_row.id'||E'\n'
    ||'        and obligation.state=''paid'' and tstzrange(obligation.coverage_start_at,obligation.coverage_end_at,''[)'') && tstzrange(p_coverage_start_at,p_coverage_end_at,''[)'')) then'||E'\n'
    ||'    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)'||E'\n'
    ||'    values(p_organisation_id,tx.id,''billing_period_already_covered_or_overlapping'',array[membership_row.id],p_provider_evidence,''open'',now())'||E'\n'
    ||'    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();'||E'\n'
    ||'    return jsonb_build_object(''allocated'',false,''reason'',''billing_period_already_covered_or_overlapping'');'||E'\n'
    ||'  end if;'||E'\n'||n;
  if position(n in d)=0 then raise exception 'Allocator coverage write point changed; refusing migration'; end if;
  d:=replace(d,n,r);
  execute d;
end;
$allocator$;

do $reversal_patch$
declare d text;n text;r text;
begin
  select pg_get_functiondef('public.club_reconcile_legacy_membership_payment_reversal()'::regprocedure) into d;
  n:='reverse_payment:=new.provider_status in (''refunded'',''charged_back'');';
  r:='reverse_payment:=new.provider_status in (''refunded'',''charged_back'',''failed'',''cancelled'');';
  if position(n in d)>0 then d:=replace(d,n,r); execute d;
  elsif position('reverse_payment:=new.provider_status in (''refunded'',''charged_back'',''failed'',''cancelled'')' in d)=0 then
    raise exception 'Provider reversal trigger changed; refusing migration';
  end if;
end;
$reversal_patch$;

-- Reconcile the activated-account user_id hotfix into the deployed Stripe
-- v2 selector without replacing its remaining Stripe safeguards.
do $stripe_holder_patch$
declare d text;n text;r text;
begin
  select pg_get_functiondef('public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer)'::regprocedure) into d;
  n:='where m.organisation_id=org_id and ir.imported_customer_id=linked_customer';
  r:='where m.organisation_id=org_id and (ir.imported_customer_id=linked_customer'||E'\n'
    ||'        or ir.matched_user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)'||E'\n'
    ||'        or exists(select 1 from public.club_membership_holders holder where holder.membership_id=m.id and holder.organisation_id=org_id'||E'\n'
    ||'          and holder.user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)))';
  if position(n in d)>0 then d:=replace(d,n,r);
  elsif position('ir.matched_user_id=(select c.user_id' in d)=0 then raise exception 'Stripe imported membership selector changed; refusing migration'; end if;
  n:='  select array_agg(distinct eligible.membership_id order by eligible.membership_id) into candidate_ids from (';
  r:='  update public.club_provider_financial_transactions set customer_id=linked_customer'||E'\n'
    ||'    where id=tx.id and organisation_id=org_id and customer_id is null;'||E'\n'||n;
  if position(n in d)>0 then d:=replace(d,n,r);
  elsif position('update public.club_provider_financial_transactions set customer_id=linked_customer' in d)=0 then raise exception 'Stripe transaction identity link point changed; refusing migration'; end if;
  n:='and ir.imported_customer_id=linked_customer order by ir.updated_at desc limit 1;';
  r:='and ir.imported_membership_id=membership_row.id and (ir.imported_customer_id=linked_customer'||E'\n'
    ||'      or ir.matched_user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)'||E'\n'
    ||'      or exists(select 1 from public.club_membership_holders holder where holder.membership_id=membership_row.id and holder.organisation_id=org_id'||E'\n'
    ||'        and holder.user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)))'||E'\n'
    ||'    order by ir.updated_at desc limit 1;';
  if position(n in d)>0 then d:=replace(d,n,r);
  elsif position('and ir.imported_membership_id=membership_row.id and (ir.imported_customer_id=linked_customer' in d)=0 then
    raise exception 'Stripe imported period anchor selector changed; refusing migration';
  end if;
  n:='when lower(coalesce(import_row.normalized_values->>''membershipName'','''')) like ''%month%'' then ''monthly'' else null end;';
  r:='when lower(coalesce(import_row.normalized_values->>''membershipName'','''')) like ''%month%'' then ''monthly'''||E'\n'
    ||'    when exists(select 1 from public.club_products product where product.id=membership_row.product_id'||E'\n'
    ||'      and lower(product.name) in (''standard monthly'',''concession monthly'',''couples membership'',''family membership'',''off peak'',''off peak membership'')) then ''monthly'' else null end;';
  if position(n in d)>0 then d:=replace(d,n,r);
  elsif position('standard monthly' in lower(d))=0 and position('product.id=membership_row.product_id' in lower(d))=0 then
    raise exception 'Stripe monthly package fallback changed; refusing migration';
  end if;
  execute d;
end;
$stripe_holder_patch$;

alter table public.club_provider_customer_identity_links alter column verified_by drop not null;

create or replace function public.club_reconcile_gocardless_legacy_payment_v2(
  p_provider_event_key text default null,p_account_key text default null,p_provider_payment_reference text default null,
  p_provider_customer_reference text default null,p_provider_mandate_reference text default null,
  p_provider_status text default null,p_amount_minor integer default null,p_currency text default null,
  p_charge_date date default null,p_provider_updated_at timestamptz default null,
  p_customer_email text default null,p_customer_name text default null,p_mandate_customer_reference text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'; event_row public.club_gocardless_account_events%rowtype;
  tx public.club_provider_financial_transactions%rowtype; linked_customer uuid; email_matches uuid[];
  membership_ids uuid[]; membership_row public.club_memberships%rowtype; terms record;
  interval_anchor timestamptz; coverage_start timestamptz; coverage_end timestamptz;
  evidence jsonb; result jsonb; interval_sql text; conflict_count integer; status_at timestamptz;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'GoCardless reconciliation is service-only' using errcode='42501'; end if;
  if p_provider_event_key is not null then
    select * into event_row from public.club_gocardless_account_events where provider_event_key=p_provider_event_key
      and organisation_id=org_id and resource_type='payments' order by received_at desc limit 1;
    if not found then return jsonb_build_object('allocated',false,'reason','event_not_found'); end if;
    p_account_key:=event_row.account_key; p_provider_payment_reference:=event_row.resource_id;
    p_provider_customer_reference:=event_row.customer_id; p_provider_mandate_reference:=event_row.mandate_id;
    p_provider_status:=event_row.provider_status; p_amount_minor:=event_row.amount_minor;
    p_currency:=event_row.currency; p_charge_date:=event_row.charge_date; p_provider_updated_at:=event_row.occurred_at;
  end if;
  if coalesce(p_account_key,'') not in ('carlton','rotherham') or coalesce(p_provider_payment_reference,'') !~ '^PM[A-Za-z0-9_-]+$'
     or coalesce(p_provider_customer_reference,'') !~ '^CU[A-Za-z0-9_-]+$'
     or coalesce(p_provider_mandate_reference,'') !~ '^MD[A-Za-z0-9_-]+$'
     or coalesce(p_provider_status,'') not in ('created','pending_customer_approval','pending_submission','submitted','confirmed','paid_out','failed','cancelled','charged_back','refunded','partially_refunded','late_failure_settled','customer_approval_denied','resubmission_requested','retry_scheduled')
     or p_amount_minor is null or p_amount_minor<=0 or upper(coalesce(p_currency,''))<>'GBP'
     or (p_provider_status in ('confirmed','paid_out','late_failure_settled') and p_charge_date is null) then
    raise exception 'GoCardless payment evidence is incomplete or invalid' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtext(org_id::text),hashtext(p_account_key||':'||p_provider_payment_reference));
  select * into tx from public.club_provider_financial_transactions where organisation_id=org_id and provider_type='gocardless'
    and provider_account_key=p_account_key and provider_transaction_reference=p_provider_payment_reference for update;
  status_at:=coalesce(p_provider_updated_at,now());
  if not found then
    insert into public.club_provider_financial_transactions(organisation_id,provider_type,provider_account_key,
      provider_transaction_reference,provider_customer_reference,provider_mandate_reference,provider_status,amount_minor,currency,
      charge_date,provider_created_at,provider_status_updated_at,event_kind,provider_metadata,source_reason,reconciliation_state)
    values(org_id,'gocardless',p_account_key,p_provider_payment_reference,p_provider_customer_reference,p_provider_mandate_reference,
      p_provider_status,p_amount_minor,'GBP',p_charge_date,status_at,status_at,'payment',jsonb_build_object('source','verified_gocardless_webhook_or_read_only_sweep'),
      'Verified GoCardless provider payment evidence','unmatched') returning * into tx;
  else
    if tx.provider_customer_reference is distinct from p_provider_customer_reference or tx.provider_mandate_reference is distinct from p_provider_mandate_reference
       or tx.amount_minor<>p_amount_minor or tx.currency<>'GBP' then raise exception 'GoCardless payment conflicts with financial ledger evidence' using errcode='23505'; end if;
    if ((tx.provider_status not in ('paid_out','late_failure_settled','refunded','charged_back')
         or p_provider_status in ('refunded','charged_back','failed','cancelled'))
        and (tx.provider_status_updated_at is null or status_at>=tx.provider_status_updated_at))
       or (p_provider_status in ('paid_out','late_failure_settled') and tx.provider_status not in ('refunded','charged_back')) then
      update public.club_provider_financial_transactions set provider_status=p_provider_status,provider_status_updated_at=status_at,
        charge_date=coalesce(p_charge_date,charge_date),last_seen_at=now() where id=tx.id returning * into tx;
    else
      update public.club_provider_financial_transactions set last_seen_at=now() where id=tx.id returning * into tx;
    end if;
  end if;
  if tx.provider_status not in ('confirmed','paid_out','late_failure_settled') then
    return jsonb_build_object('allocated',false,'reason','provider_payment_not_successful','status',tx.provider_status);
  end if;
  if p_mandate_customer_reference is distinct from p_provider_customer_reference then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
      candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'mandate_customer_identity_conflict','{}'::uuid[],jsonb_build_object('payment_customer_reference',p_provider_customer_reference,
      'mandate_customer_reference',p_mandate_customer_reference,'mandate_reference',p_provider_mandate_reference,'account_key',p_account_key),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
      provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','mandate_customer_identity_conflict');
  end if;
  if exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=org_id
      and o.provider_type='gocardless' and o.provider_account_key=p_account_key and o.provider_payment_reference=p_provider_payment_reference) then
    return jsonb_build_object('allocated',false,'reason','r12_payment_excluded');
  end if;
  select link.customer_id into linked_customer from public.club_provider_customer_identity_links link
   where link.organisation_id=org_id and link.provider_type='gocardless' and link.provider_account_key=p_account_key
     and link.provider_customer_reference=p_provider_customer_reference;
  if linked_customer is null then
    perform pg_advisory_xact_lock(hashtext(org_id::text),hashtext(p_account_key||':customer:'||p_provider_customer_reference));
    select link.customer_id into linked_customer from public.club_provider_customer_identity_links link
     where link.organisation_id=org_id and link.provider_type='gocardless' and link.provider_account_key=p_account_key
       and link.provider_customer_reference=p_provider_customer_reference;
  end if;
  if linked_customer is null and nullif(lower(btrim(p_customer_email)),'') is not null then
    select array_agg(c.id order by c.id) into email_matches from public.club_customers c
     where c.organisation_id=org_id and lower(btrim(c.email))=lower(btrim(p_customer_email));
    if coalesce(cardinality(email_matches),0)=1 then
      linked_customer:=email_matches[1];
      if exists(select 1 from public.club_provider_customer_identity_links link where link.organisation_id=org_id
        and link.provider_type='gocardless' and link.provider_account_key=p_account_key and link.customer_id=linked_customer
        and link.provider_customer_reference<>p_provider_customer_reference) then
        linked_customer:=null;
      else
        insert into public.club_provider_customer_identity_links(organisation_id,provider_type,provider_account_key,
          provider_customer_reference,customer_id,match_basis,reason,verified_by)
        values(org_id,'gocardless',p_account_key,p_provider_customer_reference,linked_customer,'corroborated_identity',
          'Exact unique email from authenticated GoCardless customer record matched the organisation customer',null)
        on conflict(organisation_id,provider_type,provider_account_key,provider_customer_reference) do nothing;
        if not exists(select 1 from public.club_provider_customer_identity_links link where link.organisation_id=org_id
          and link.provider_type='gocardless' and link.provider_account_key=p_account_key
          and link.provider_customer_reference=p_provider_customer_reference and link.customer_id=linked_customer) then
          linked_customer:=null;
        end if;
      end if;
      if linked_customer is not null then
        update public.club_provider_financial_transactions set customer_id=linked_customer,reconciliation_state='matched'
         where id=tx.id and organisation_id=org_id and (customer_id is null or customer_id=linked_customer);
        insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
        select org_id,null,'system','gocardless.provider_customer_identity_auto_linked','customer',linked_customer,
          'Exact unique provider customer email match',jsonb_build_object('account_key',p_account_key,'provider_customer_reference',p_provider_customer_reference)
        where not exists(select 1 from public.club_audit_events e where e.organisation_id=org_id
          and e.action='gocardless.provider_customer_identity_auto_linked'
          and e.metadata->>'provider_customer_reference'=p_provider_customer_reference);
      end if;
    end if;
  end if;
  if linked_customer is null then
    update public.club_provider_financial_transactions set reconciliation_state='ambiguous',last_seen_at=now() where id=tx.id;
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
      candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,case when coalesce(cardinality(email_matches),0)>1 then 'provider_customer_email_ambiguous' else 'provider_customer_identity_unlinked' end,
      '{}'::uuid[],jsonb_build_object('account_key',p_account_key,'provider_customer_reference',p_provider_customer_reference,
        'mandate_reference',p_provider_mandate_reference,'amount_minor',p_amount_minor,'currency','GBP','provider_customer_name',p_customer_name),
      'open',now()) on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
      provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','provider_customer_identity_unlinked');
  end if;
  update public.club_provider_financial_transactions set customer_id=linked_customer where id=tx.id and organisation_id=org_id;
  select array_agg(distinct m.id order by m.id) into membership_ids
    from public.club_member_import_rows ir join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
   where ir.organisation_id=org_id and (ir.imported_customer_id=linked_customer
     or ir.matched_user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)
     or exists(select 1 from public.club_membership_holders holder where holder.membership_id=m.id and holder.organisation_id=org_id
       and holder.user_id=(select c.user_id from public.club_customers c where c.id=linked_customer and c.organisation_id=org_id)))
     and exists(select 1 from public.club_madhouse_imported_recurring_terms(tx.id,m.id,linked_customer));
  if coalesce(cardinality(membership_ids),0)<>1 then
    update public.club_provider_financial_transactions set reconciliation_state=case when cardinality(membership_ids)>1 then 'ambiguous' else 'unmatched' end where id=tx.id;
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
      candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,case when cardinality(membership_ids)>1 then 'multiple_memberships_need_manager_match' else 'no_verified_membership_match' end,
      coalesce(membership_ids,'{}'::uuid[]),jsonb_build_object('account_key',p_account_key,'provider_customer_reference',p_provider_customer_reference,
        'mandate_reference',p_provider_mandate_reference,'amount_minor',p_amount_minor,'currency','GBP','charge_date',p_charge_date),
      'open',now()) on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
      candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','membership_match_not_unique','candidate_count',coalesce(cardinality(membership_ids),0));
  end if;
  select * into membership_row from public.club_memberships where id=membership_ids[1] and organisation_id=org_id for update;
  select * into terms from public.club_madhouse_imported_recurring_terms(tx.id,membership_row.id,linked_customer);
  interval_sql:=terms.billing_interval;
  interval_anchor:=coalesce((select case when ir.normalized_values->>'endDate' ~ '^\d{4}-\d{2}-\d{2}$'
      then (ir.normalized_values->>'endDate')::date+1 end from public.club_member_import_rows ir
    where ir.organisation_id=org_id and ir.imported_membership_id=membership_row.id and ir.imported_customer_id=linked_customer
    order by ir.updated_at desc limit 1), (membership_row.starts_at at time zone 'Europe/London')::date)::timestamp at time zone 'Europe/London';
  select period_start into coverage_start from generate_series(-120,120) offsets(n)
   cross join lateral (select interval_anchor+(offsets.n*case interval_sql when 'weekly' then interval '1 week'
      when 'fortnightly' then interval '2 weeks' when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months' else interval '1 year' end) period_start) p
   order by abs(extract(epoch from (period_start-((p_charge_date::timestamp at time zone 'UTC')+interval '12 hours')))) limit 1;
  coverage_end:=public.club_next_membership_billing_due(coverage_start,interval_sql);
  if coverage_end is null or abs(extract(epoch from (coverage_start-((p_charge_date::timestamp at time zone 'UTC')+interval '12 hours'))))>10*86400 then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
      candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'payment_date_not_near_billing_boundary',membership_ids,jsonb_build_object('charge_date',p_charge_date,
      'coverage_start_at',coverage_start,'coverage_end_at',coverage_end),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','payment_date_not_near_billing_boundary');
  end if;
  perform pg_advisory_xact_lock(hashtext(org_id::text),hashtext(membership_row.id::text||':'||coverage_start::text||':'||coverage_end::text));
  select count(*) into conflict_count from public.club_membership_legacy_payment_allocations a
   where a.organisation_id=org_id and a.membership_id=membership_row.id and a.provider_transaction_id<>tx.id and a.reversed_at is null
     and tstzrange(a.coverage_start_at,a.coverage_end_at,'[)') && tstzrange(coverage_start,coverage_end,'[)');
  if conflict_count>0 or exists(select 1 from public.club_manual_membership_payment_allocations a where a.organisation_id=org_id
      and a.membership_id=membership_row.id and a.billing_period_start::timestamp at time zone 'Europe/London'<coverage_end
      and (a.billing_period_end+1)::timestamp at time zone 'Europe/London'>coverage_start)
     or exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=org_id and o.membership_id=membership_row.id
      and o.state='paid' and tstzrange(o.coverage_start_at,o.coverage_end_at,'[)') && tstzrange(coverage_start,coverage_end,'[)')) then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
      candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'billing_period_already_covered_or_overlapping',membership_ids,jsonb_build_object('coverage_start_at',coverage_start,'coverage_end_at',coverage_end),'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','billing_period_already_covered_or_overlapping');
  end if;
  evidence:=jsonb_build_object('provider_transaction_reference',tx.provider_transaction_reference,'provider_customer_reference',p_provider_customer_reference,
    'mandate_reference',p_provider_mandate_reference,'amount_minor',tx.amount_minor::text,'currency','GBP',
    'charge_date',p_charge_date,'provider_updated_at',status_at,'source','verified GoCardless account webhook or read-only reconciliation sweep');
  result:=public.club_allocate_verified_legacy_membership_payment(null,org_id,tx.id,membership_row.id,coverage_start,coverage_end,evidence,
    'Signed verified provider webhook: GoCardless legacy payment or authenticated read-only recovery sweep');
  if coalesce((result->>'allocated')::boolean,false) then
    update public.club_provider_financial_transactions set membership_id=membership_row.id,customer_id=linked_customer,
      reconciliation_state='matched',last_seen_at=now() where id=tx.id;
  end if;
  return result;
end;
$$;
alter function public.club_reconcile_gocardless_legacy_payment_v2(text,text,text,text,text,text,integer,text,date,timestamptz,text,text,text) owner to postgres;
revoke all on function public.club_reconcile_gocardless_legacy_payment_v2(text,text,text,text,text,text,integer,text,date,timestamptz,text,text,text) from public,anon,authenticated;
grant execute on function public.club_reconcile_gocardless_legacy_payment_v2(text,text,text,text,text,text,integer,text,date,timestamptz,text,text,text) to service_role;

notify pgrst,'reload schema';
commit;
