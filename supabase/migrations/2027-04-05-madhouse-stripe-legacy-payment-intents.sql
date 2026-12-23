-- Reconcile standalone Club Manager Connect PaymentIntents through the
-- existing verified legacy membership allocator. No collection is initiated.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $patch_allocator$
declare definition text; original text; replacement text; pi_evidence text;
begin
  select pg_get_functiondef('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure) into definition;
  pi_evidence := '(tx.provider_type=''stripe'' and nullif(tx.invoice_reference,'''') is null and nullif(tx.payment_intent_reference,'''') is not null and p_provider_evidence->>''payment_intent_reference''=tx.payment_intent_reference and p_provider_evidence->>''connect_application_id'' ~ ''^ca_[A-Za-z0-9]+$'' and (p_provider_evidence->>''application_fee_minor'') ~ ''^[1-9][0-9]*$'')';
  original := 'or nullif(tx.invoice_reference,'''') is null';
  replacement := 'or (nullif(tx.invoice_reference,'''') is null and not '||pi_evidence||')';
  if position(original in definition)=0 then raise exception 'Stripe allocator invoice guard has changed'; end if;
  definition:=replace(definition,original,replacement);
  original := 'or p_provider_evidence->>''billing_reason''<>''subscription_cycle''';
  replacement := 'or (p_provider_evidence->>''billing_reason''<>''subscription_cycle'' and not '||pi_evidence||')';
  if position(original in definition)=0 then raise exception 'Stripe allocator billing guard has changed'; end if;
  definition:=replace(definition,original,replacement);
  original := 'or nullif(p_provider_evidence->>''subscription_reference'','''') is null then';
  replacement := 'or (nullif(p_provider_evidence->>''subscription_reference'','''') is null and not '||pi_evidence||') then';
  if position(original in definition)=0 then raise exception 'Stripe allocator subscription guard has changed'; end if;
  definition:=replace(definition,original,replacement);
  execute definition;
end;
$patch_allocator$;

create or replace function public.club_reconcile_stripe_legacy_payment_intent(
  p_provider_event_key text,p_account_key text,p_payment_intent_reference text,p_charge_reference text,
  p_customer_reference text,p_amount_minor integer,p_currency text,p_created_at timestamptz,
  p_connect_application_id text,p_application_fee_minor integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'; tx public.club_provider_financial_transactions%rowtype;
  linked_customer uuid; candidate_ids uuid[]; membership_row public.club_memberships%rowtype;
  review_row public.club_legacy_membership_review%rowtype; cover_start timestamptz; cover_end timestamptz;
  evidence jsonb; result jsonb; canonical_ref text; link_count integer; matching_rows integer;
begin
  if auth.role() is distinct from 'service_role' or nullif(btrim(p_provider_event_key),'') is null
     or p_account_key not in ('madhouse_franchise','madhouse_products_services')
     or coalesce(p_payment_intent_reference,'') !~ '^pi_[A-Za-z0-9]+$'
     or coalesce(p_charge_reference,'') !~ '^ch_[A-Za-z0-9]+$'
     or coalesce(p_customer_reference,'') !~ '^cus_[A-Za-z0-9]+$'
     or p_amount_minor is null or p_amount_minor<=0 or upper(coalesce(p_currency,''))<>'GBP'
     or p_created_at is null or coalesce(p_connect_application_id,'') !~ '^ca_[A-Za-z0-9]+$'
     or p_application_fee_minor is null or p_application_fee_minor<=0 then
    raise exception 'Successful legacy Stripe payment evidence is invalid' using errcode='22023';
  end if;
  canonical_ref:=coalesce(p_charge_reference,p_payment_intent_reference);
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
      select org_id,t.id,'duplicate_provider_payment_intent',jsonb_build_object('payment_intent_reference',p_payment_intent_reference,
        'provider_event_key',p_provider_event_key,'amount_minor',p_amount_minor,'currency','GBP'),'open',now()
       from public.club_provider_financial_transactions t where t.organisation_id=org_id and t.provider_type='stripe'
        and t.provider_account_key=p_account_key and t.payment_intent_reference=p_payment_intent_reference and t.event_kind='payment'
      on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
        provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','duplicate_provider_payment_intent');
  end if;
  select * into tx from public.club_provider_financial_transactions t where t.organisation_id=org_id and t.provider_type='stripe'
    and t.provider_account_key=p_account_key and t.payment_intent_reference=p_payment_intent_reference and t.event_kind='payment' for update;
  if not found then
    insert into public.club_provider_financial_transactions(organisation_id,provider_type,provider_account_key,
      provider_transaction_reference,provider_customer_reference,provider_status,amount_minor,currency,provider_created_at,
      provider_status_updated_at,event_kind,payment_intent_reference,charge_reference,gross_minor,provider_metadata,
      source_reason,reconciliation_state)
    values(org_id,'stripe',p_account_key,canonical_ref,p_customer_reference,'succeeded',p_amount_minor,'GBP',p_created_at,now(),
      'payment',p_payment_intent_reference,p_charge_reference,p_amount_minor,
      jsonb_build_object('source','club_manager_payment_intent','connect_application_id',p_connect_application_id,
        'application_fee_minor',p_application_fee_minor,'event_id',p_provider_event_key),
      'Signed Club Manager PaymentIntent reconciliation','unmatched') returning * into tx;
  elsif tx.provider_customer_reference is distinct from p_customer_reference or tx.amount_minor<>p_amount_minor
     or tx.currency<>'GBP' or tx.provider_status<>'succeeded' or coalesce(tx.r12_duplicate,false)
     or tx.charge_reference is distinct from p_charge_reference then
    raise exception 'Successful PaymentIntent conflicts with imported Stripe financial history' using errcode='23505';
  else
    update public.club_provider_financial_transactions set last_seen_at=now(),provider_metadata=provider_metadata||
      jsonb_build_object('last_webhook_event_id',p_provider_event_key) where id=tx.id returning * into tx;
  end if;
  if exists(select 1 from public.club_membership_legacy_payment_allocations a
    where a.organisation_id=org_id and a.provider_transaction_id=tx.id) then
    return jsonb_build_object('allocated',true,'already_allocated',true,'provider_transaction_id',tx.id);
  end if;
  evidence:=jsonb_build_object('provider_transaction_reference',tx.provider_transaction_reference,
    'provider_customer_reference',p_customer_reference,'payment_intent_reference',p_payment_intent_reference,
    'amount_minor',p_amount_minor::text,'currency','GBP','connect_application_id',p_connect_application_id,
    'application_fee_minor',p_application_fee_minor::text,'provider_event_key',p_provider_event_key);
  select count(*),(array_agg(link.customer_id))[1] into link_count,linked_customer from public.club_provider_customer_identity_links link
    where link.organisation_id=org_id and link.provider_type='stripe' and link.provider_account_key=p_account_key
      and link.provider_customer_reference=p_customer_reference;
  select array_agg(distinct m.id order by m.id) into candidate_ids
    from public.club_provider_customer_identity_links link
    join public.club_legacy_membership_review r on r.organisation_id=link.organisation_id
      and r.review_state='reviewed' and r.person_identity_state='verified' and r.billing_evidence_state='verified'
      and r.verified_recurring_amount_minor=p_amount_minor and r.billing_interval in ('weekly','fortnightly','monthly','quarterly','annual')
      and (r.customer_id=link.customer_id or r.responsible_payer_customer_id=link.customer_id
        or exists(select 1 from public.club_membership_shared_contracts sh where sh.membership_id=ir.imported_membership_id
          and sh.organisation_id=org_id and sh.responsible_payer_customer_id=link.customer_id))
    join public.club_member_import_rows ir on ir.id=r.import_row_id and ir.organisation_id=r.organisation_id
    join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
   where link.organisation_id=org_id and link.provider_type='stripe' and link.provider_account_key=p_account_key
     and link.provider_customer_reference=p_customer_reference and p.kind='membership' and p.billing='recurring' and not p.is_lifetime
     and m.status in ('active','expired') and m.ended_at is null and m.end_requested_at is null
     and (exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.organisation_id=org_id
         and (h.customer_id=link.customer_id or h.user_id=(select c.user_id from public.club_customers c where c.id=link.customer_id and c.organisation_id=org_id)))
       or exists(select 1 from public.club_membership_shared_contracts s where s.membership_id=m.id and s.organisation_id=org_id and s.responsible_payer_customer_id=link.customer_id));
  if coalesce(cardinality(candidate_ids),0)<>1 then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end,
      coalesce(candidate_ids,'{}'::uuid[]),evidence,'open',now()) on conflict(organisation_id,provider_transaction_id) do update
      set reason_code=excluded.reason_code,candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,
          review_state=case when club_membership_legacy_payment_coverage_review.review_state='resolved' then 'resolved' else 'open' end,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason',case when coalesce(cardinality(candidate_ids),0)=0 then 'no_verified_membership_match' else 'multiple_memberships_need_manager_match' end);
  end if;
  select m.* into membership_row from public.club_memberships m where m.id=candidate_ids[1] and m.organisation_id=org_id;
  select r.* into review_row from public.club_legacy_membership_review r join public.club_member_import_rows ir on ir.id=r.import_row_id
    where ir.organisation_id=org_id and ir.imported_membership_id=membership_row.id and r.review_state='reviewed'
      and r.person_identity_state='verified' and r.billing_evidence_state='verified' and r.verified_recurring_amount_minor=p_amount_minor
      and (r.customer_id=linked_customer or r.responsible_payer_customer_id=linked_customer)
    order by r.reviewed_at desc limit 1;
  cover_start:=greatest(coalesce(membership_row.ends_at,membership_row.starts_at),p_created_at);
  cover_end:=public.club_next_membership_billing_due(cover_start,review_row.billing_interval);
  if review_row.billing_interval is null or cover_end is null then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'verified_contract_period_unavailable',candidate_ids,evidence,'open',now()) on conflict(organisation_id,provider_transaction_id) do update
      set reason_code=excluded.reason_code,provider_evidence=excluded.provider_evidence,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','verified_contract_period_unavailable');
  end if;
  result:=public.club_allocate_verified_legacy_membership_payment(null,org_id,tx.id,candidate_ids[1],cover_start,cover_end,evidence,
    'Signed verified provider webhook: standalone Club Manager Stripe PaymentIntent');
  return result;
end;
$$;
alter function public.club_reconcile_stripe_legacy_payment_intent(text,text,text,text,text,integer,text,timestamptz,text,integer) owner to postgres;
revoke all on function public.club_reconcile_stripe_legacy_payment_intent(text,text,text,text,text,integer,text,timestamptz,text,integer) from public,anon,authenticated;
grant execute on function public.club_reconcile_stripe_legacy_payment_intent(text,text,text,text,text,integer,text,timestamptz,text,integer) to service_role;
commit;
