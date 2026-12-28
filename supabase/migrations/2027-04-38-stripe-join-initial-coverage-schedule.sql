-- Reconcile the new Stripe membership arrangement to the provider-confirmed
-- first paid invoice period. Checkout activation can precede the subscription
-- invoice event and seed the arrangement with the initial payment timestamp;
-- the verified invoice allocation is the authoritative renewal boundary.
-- This only updates the billing schedule after a matching paid initial invoice
-- and is idempotent. It never creates or retries a Stripe charge.
begin;
set local lock_timeout='5s';

do $stripe_initial_coverage$
declare
  definition text;
  needle text;
  replacement text;
begin
  if to_regprocedure('public.club_record_stripe_join_financial_event(uuid,text,text,text)') is null then
    raise exception 'Stripe join financial event function is unavailable';
  end if;

  select pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure)
    into definition;

  needle := $needle$
        if o.id is not null then
          insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at,billing_period_start,billing_period_end)
$needle$;
  replacement := $replacement$
        if o.id is not null then
          if o.provider_type='stripe' and o.membership_id=r.membership_id
             and o.amount_minor=r.first_period_minor and o.currency=p.currency
             and (o.last_payment_reference is null
               or o.last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id)) then
            update public.club_membership_billing_obligations
              set state='paid',last_paid_at=paid_e.provider_occurred_at,
                  last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id),
                  coverage_start_at=coalesce(paid_e.period_start,paid_e.provider_occurred_at),
                  coverage_end_at=case when paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at)
                    then paid_e.period_end else r.paid_through_at end,
                  next_due_at=coalesce(paid_e.period_end,r.paid_through_at),
                  provider_subscription_reference=r.stripe_subscription_id,updated_at=now()
              where id=o.id and organisation_id=r.organisation_id and arrangement_id=a.id
                and state not in ('cancelled','waived')
                and (last_payment_reference is null
                  or last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id))
              returning * into o;
          end if;
          if o.state='paid'
             and o.last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id)
             and o.coverage_start_at is not null and o.coverage_end_at>o.coverage_start_at then
            update public.club_membership_billing_arrangements
              set initial_paid_through_at=greatest(coalesce(initial_paid_through_at,o.coverage_end_at),o.coverage_end_at),
                  coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,o.coverage_end_at),o.coverage_end_at),
                  next_due_at=greatest(coalesce(next_due_at,o.coverage_end_at),o.coverage_end_at),
                  updated_at=now()
              where id=a.id and organisation_id=r.organisation_id and membership_id=r.membership_id
                and provider_type='stripe' and provider_subscription_reference=r.stripe_subscription_id;
          end if;
          insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at,billing_period_start,billing_period_end)
$replacement$;

  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then
      raise exception 'Stripe initial invoice allocation block changed; refusing schedule correction';
    end if;
    definition := replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$stripe_initial_coverage$;

do $postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure)
    into definition;
  if position('o.coverage_end_at>o.coverage_start_at' in definition)=0
     or position('provider_subscription_reference=r.stripe_subscription_id' in definition)=0
     or position('initial_paid_through_at=greatest' in definition)=0
     or position('coverage_paid_through_at=greatest' in definition)=0
     or position('next_due_at=greatest' in definition)=0
     or position('state not in (''cancelled'',''waived'')' in definition)=0
     or position('o.last_payment_reference is null' in definition)=0 then
    raise exception 'Stripe initial invoice coverage schedule postflight failed';
  end if;
end;
$postflight$;

commit;
