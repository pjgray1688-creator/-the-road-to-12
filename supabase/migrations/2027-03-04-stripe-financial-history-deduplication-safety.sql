-- Tighten overlap detection after the audited Stripe history migration.
-- Existing attempt rows are not evidence of a completed R12 payment.
begin;
-- Reclassify historical Stripe rows using outcome evidence, including any
-- refund/dispute events already represented by the commerce event ledger.
update public.club_provider_financial_transactions t
set r12_duplicate=false
where t.provider_type='stripe' and t.event_kind='payment' and t.r12_duplicate
  and t.payment_intent_reference is not null
  and not exists(select 1 from public.club_payment_attempts a
    where a.stripe_merchant_entity=t.provider_account_key and a.stripe_payment_intent_id=t.payment_intent_reference and a.status='paid')
  and not exists(select 1 from public.club_membership_join_requests j
    where j.stripe_merchant_entity=t.provider_account_key and j.stripe_payment_intent_id=t.payment_intent_reference
      and j.upfront_payment_state='confirmed' and not j.stripe_initial_charge_reversed)
  and not exists(select 1 from public.club_stripe_commerce_events e
    where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference and e.event_type='checkout_paid');

update public.club_provider_financial_transactions t
set r12_duplicate=true
where t.provider_type='stripe' and not t.r12_duplicate and t.payment_intent_reference is not null
  and ((t.event_kind='refund' and exists(select 1 from public.club_stripe_commerce_events e
      where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference
        and e.event_type='charge_refunded' and coalesce(e.refunded_minor,0)>=t.amount_minor))
    or (t.event_kind='dispute' and exists(select 1 from public.club_stripe_commerce_events e
      where e.merchant_entity=t.provider_account_key and e.payment_intent_id=t.payment_intent_reference
        and e.event_type in ('dispute_opened','dispute_closed'))));

do $fix$
declare fn regprocedure; definition text; patched text;
  old_block text; new_block text;
begin
  fn:=to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)');
  if fn is null then raise exception 'Stripe financial import function is missing'; end if;
  definition:=pg_get_functiondef(fn);
  old_block:=$old_block$    if kind_value='payment' and nullif(item->>'payment_intent_reference','') is not null and (
      exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=p_account_key and a.stripe_payment_intent_id=item->>'payment_intent_reference')
      or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=p_account_key and j.stripe_payment_intent_id=item->>'payment_intent_reference')
      or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=p_account_key and e.payment_intent_id=item->>'payment_intent_reference')
    ) then
      update public.club_provider_financial_transactions set r12_duplicate=true,last_seen_at=now(),source_reason=btrim(p_reason)
       where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key=p_account_key
         and event_kind='payment' and payment_intent_reference=item->>'payment_intent_reference';
      deduplicated_count:=deduplicated_count+1; continue;
    end if;$old_block$;
  new_block:=$new_block$    if nullif(item->>'payment_intent_reference','') is not null and (
      (kind_value='payment' and (
        exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=p_account_key and a.stripe_payment_intent_id=item->>'payment_intent_reference' and a.status='paid')
        or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=p_account_key and j.stripe_payment_intent_id=item->>'payment_intent_reference' and j.upfront_payment_state='confirmed' and not j.stripe_initial_charge_reversed)
        or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=p_account_key and e.payment_intent_id=item->>'payment_intent_reference' and e.event_type='checkout_paid')
      ))
      or (kind_value='refund' and exists(select 1 from public.club_stripe_commerce_events e
        where e.merchant_entity=p_account_key and e.payment_intent_id=item->>'payment_intent_reference'
          and e.event_type='charge_refunded' and coalesce(e.refunded_minor,0)>=amount_value))
      or (kind_value='dispute' and exists(select 1 from public.club_stripe_commerce_events e
        where e.merchant_entity=p_account_key and e.payment_intent_id=item->>'payment_intent_reference'
          and e.event_type in ('dispute_opened','dispute_closed')))
    ) then
      if kind_value='payment' then
        update public.club_provider_financial_transactions set r12_duplicate=true,last_seen_at=now(),source_reason=btrim(p_reason)
         where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key=p_account_key
           and event_kind='payment' and payment_intent_reference=item->>'payment_intent_reference';
      end if;
      deduplicated_count:=deduplicated_count+1; continue;
    end if;$new_block$;
  if position(old_block in definition)>0 then
    patched:=replace(definition,old_block,new_block);
    execute patched;
  elsif position('a.status=''paid''' in definition)>0
    and position('j.upfront_payment_state=''confirmed''' in definition)>0
    and position('e.event_type=''checkout_paid''' in definition)>0
    and position('e.event_type=''charge_refunded''' in definition)>0
    and position('dispute_opened' in definition)>0 then
    -- Idempotent reapplication after a successful patch.
    null;
  else
    raise exception 'Stripe deduplication function shape differs from the reviewed migration';
  end if;
  definition:=pg_get_functiondef(fn);
  if position('a.status=''paid''' in definition)=0
    or position('j.upfront_payment_state=''confirmed''' in definition)=0
    or position('e.event_type=''checkout_paid''' in definition)=0
    or position('e.event_type=''charge_refunded''' in definition)=0
    or position('dispute_opened' in definition)=0 then
    raise exception 'Stripe deduplication safety postflight failed';
  end if;
end;
$fix$;
commit;
