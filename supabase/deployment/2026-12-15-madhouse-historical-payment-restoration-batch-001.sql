-- First reviewed Madhouse historical-payment restoration batch (45 memberships).
-- This embeds the reviewed candidate selection criteria unchanged. It omits
-- the known invalid diagnostic-only f.payment_failure_reasons output field.
-- It never
-- creates a billing arrangement/obligation, cash ledger entry, credential,
-- invitation, payment or collection. Existing provider rows are linked once;
-- canonical membership validity is extended, never shortened.
-- Run as a single Supabase SQL Editor transaction in Production.
begin;
set transaction isolation level serializable;
select set_config('request.jwt.claim.sub','db8c0932-ec65-40c7-b054-05b820078e5c',true);
select set_config('request.jwt.claim.role','authenticated',true);

do $preflight$
declare v_org constant uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
begin
  if auth.uid() is distinct from 'db8c0932-ec65-40c7-b054-05b820078e5c'::uuid
     or not exists(select 1 from public.club_members cm
       where cm.organisation_id=v_org and cm.user_id=auth.uid() and cm.active
         and cm.role in ('owner','gym_admin'))
     or not public.club_capability_allowed(v_org,auth.uid(),'memberships.assign') then
    raise exception 'Batch 001 requires Peter’s active Madhouse owner/gym_admin identity and membership assignment capability; no records changed';
  end if;
  if not exists(select 1 from public.club_organisations o where o.id=v_org and lower(o.slug)='madhouse-gym') then
    raise exception 'Madhouse organisation guard failed; no records changed';
  end if;
  if to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_membership_access_events') is null
     or to_regclass('public.club_membership_payment_access_suspensions') is null
     or to_regclass('public.club_member_access_projection') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Required historical-payment, membership, access-projection or audit relation is missing; no records changed';
  end if;
end;
$preflight$;

-- The whole-population holder model stores identity links, not validity dates.
-- Membership ends_at remains the canonical contract boundary; its installed
-- trigger refreshes projections. No holder or grant row is modified here.
create temporary table _mh_batch_candidates on commit drop as
with
cfg as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id
), payments as (
  select t.organisation_id,t.provider_type,t.provider_account_key,t.provider_transaction_reference,
    t.customer_id,t.provider_customer_reference,t.provider_mandate_reference,
    t.provider_subscription_reference,
    coalesce(t.provider_subscription_reference,
      t.provider_metadata #>> '{stripe_metadata,payment_intent,subscription}',
      t.provider_metadata #>> '{stripe_metadata,charge,subscription}') observed_subscription_reference,
    coalesce(nullif(t.provider_metadata->>'stripe_description',''),
      nullif(t.provider_metadata->>'payment_intent_description',''),
      nullif(t.provider_metadata->>'description','')) observed_payment_description,
    t.payment_intent_reference,t.invoice_reference,
    t.provider_status,t.event_kind,t.amount_minor,t.currency,
    case when t.provider_type='gocardless' then t.charge_date::timestamp at time zone 'Europe/London'
         else t.provider_created_at end paid_at,
    t.provider_metadata
  from public.club_provider_financial_transactions t join cfg c using(organisation_id)
  where t.customer_id is not null and t.currency='GBP'
    and ((t.provider_type='gocardless' and t.provider_status='paid_out' and t.charge_date is not null)
      or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded'
        and t.provider_created_at is not null and not coalesce(t.r12_duplicate,false)
        and not exists(select 1 from public.club_provider_financial_transactions x
          where x.organisation_id=t.organisation_id and x.provider_type='stripe'
            and x.provider_account_key=t.provider_account_key and x.payment_intent_reference=t.payment_intent_reference
            and t.payment_intent_reference is not null and x.event_kind in ('refund','dispute'))))
), payment_states as (
  -- Compare recoveries by mandate/subscription, not price. A later successful
  -- retry clears an earlier failed collection; settled retries are not failures.
  select t.provider_type,t.provider_account_key,t.customer_id,
    t.provider_mandate_reference,
    coalesce(t.provider_subscription_reference,t.provider_metadata #>> '{stripe_metadata,payment_intent,subscription}',t.provider_metadata #>> '{stripe_metadata,charge,subscription}') observed_subscription_reference,
    max(case when (t.provider_type='gocardless' and t.provider_status in ('failed','cancelled','retry_scheduled','resubmission_requested'))
          or (t.provider_type='stripe' and (t.event_kind='failed_attempt' or t.provider_status in ('failed','canceled')))
      then coalesce(t.charge_date::timestamp at time zone 'Europe/London',t.provider_created_at) end) latest_collection_failure_at,
    max(case when (t.provider_type='gocardless' and t.provider_status in ('charged_back','refunded','partially_refunded'))
          or (t.provider_type='stripe' and (t.event_kind in ('refund','dispute') or t.provider_status in ('refunded','partially_refunded','disputed')))
      then coalesce(t.charge_date::timestamp at time zone 'Europe/London',t.provider_created_at) end) latest_reversal_at,
    max(case when (t.provider_type='gocardless' and t.provider_status='paid_out')
          or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded')
      then coalesce(t.charge_date::timestamp at time zone 'Europe/London',t.provider_created_at) end) latest_success_at
  from public.club_provider_financial_transactions t join cfg c using(organisation_id)
  where t.customer_id is not null and t.currency='GBP'
  group by t.provider_type,t.provider_account_key,t.customer_id,t.provider_mandate_reference,
    coalesce(t.provider_subscription_reference,t.provider_metadata #>> '{stripe_metadata,payment_intent,subscription}',t.provider_metadata #>> '{stripe_metadata,charge,subscription}')
), membership_rows as (
  select m.id membership_id,m.organisation_id,m.product_id,m.status,m.starts_at,m.ends_at as current_expiry,
    p.name product_name,p.kind product_kind,p.billing product_billing,p.duration_days,
    coalesce(p.is_lifetime,false) is_lifetime,
    coalesce(h.people_count,0) holder_count,h.customer_ids,h.user_ids,
    coalesce(s.blocked,false) blocked
  from cfg c join public.club_memberships m on m.organisation_id=c.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_product_entitlements pe on pe.product_id=p.id and pe.organisation_id=p.organisation_id and pe.entitlement_key='gym_access'
  left join lateral (
    select count(distinct coalesce('c:'||x.customer_id::text,'u:'||x.user_id::text)) people_count,
      array_agg(distinct x.customer_id) filter(where x.customer_id is not null) customer_ids,
      array_agg(distinct x.user_id) filter(where x.user_id is not null) user_ids
    from public.club_membership_holders x where x.membership_id=m.id
  ) h on true
  left join lateral (
    select exists(select 1 from public.club_membership_payment_access_suspensions x
      where x.organisation_id=m.organisation_id and x.membership_id=m.id and x.active) blocked
  ) s on true
), raw_candidates as (
  select distinct p.provider_type,p.provider_account_key,p.provider_transaction_reference,
    p.customer_id,p.provider_customer_reference,p.provider_mandate_reference,p.provider_subscription_reference,
    p.observed_subscription_reference,p.observed_payment_description,p.payment_intent_reference,p.invoice_reference,p.amount_minor,p.currency,p.paid_at,p.provider_metadata,
    m.membership_id,m.status membership_status,m.starts_at,m.current_expiry,m.product_id,
    m.product_name,m.product_kind,m.product_billing,m.duration_days,m.is_lifetime,m.holder_count,
    m.customer_ids,m.user_ids,m.blocked,
    a.id arrangement_id,a.frequency arrangement_frequency,a.amount_minor arrangement_amount,
    r.review_state,r.person_identity_state,r.billing_evidence_state,r.billing_interval,r.verified_recurring_amount_minor,
    period.coverage_end_at as contractual_coverage_end_at,
    period.observed_collection_date,
    case when a.id is not null
      and ((p.provider_type='gocardless' and a.provider_type='gocardless'
        and a.provider_account_key=p.provider_account_key
        and a.provider_customer_reference=p.provider_customer_reference
        and a.provider_subscription_reference=p.provider_mandate_reference)
       or (p.provider_type='stripe' and a.provider_type='stripe'
        and a.provider_account_key=p.provider_account_key
        and a.provider_customer_reference=p.provider_customer_reference
        and a.provider_subscription_reference=p.provider_subscription_reference)) then true else false end exact_provider_reference,
    case when a.id is not null and a.amount_minor=p.amount_minor
      and ((p.provider_type='gocardless' and a.provider_type='gocardless'
        and a.provider_account_key=p.provider_account_key
        and a.provider_customer_reference=p.provider_customer_reference
        and a.provider_subscription_reference=p.provider_mandate_reference)
       or (p.provider_type='stripe' and a.provider_type='stripe'
        and a.provider_account_key=p.provider_account_key
        and a.provider_customer_reference=p.provider_customer_reference
        and a.provider_subscription_reference=p.provider_subscription_reference)) then true else false end exact_ref_and_amount,
    pat.payment_count,pat.interval_count,pat.min_gap_days,pat.max_gap_days,pat.avg_gap_days,pat.distinct_amount_count,pat.observed_amounts,pat.legacy_payment_count,pat.legacy_interval_count,pat.legacy_min_gap_days,pat.legacy_max_gap_days,
    shared.agreed_amount_minor shared_amount_minor,ps.latest_collection_failure_at,ps.latest_reversal_at,ps.latest_success_at
  from payments p join public.club_customers c on c.id=p.customer_id and c.organisation_id=p.organisation_id
  join membership_rows m on
    exists(select 1 from public.club_membership_holders hx
      where hx.organisation_id=p.organisation_id and hx.membership_id=m.membership_id
        and (hx.customer_id=c.id or (c.user_id is not null and hx.user_id=c.user_id)))
    or exists(select 1 from public.club_membership_shared_contracts sc
      where sc.organisation_id=p.organisation_id and sc.membership_id=m.membership_id
        and sc.responsible_payer_customer_id=c.id and sc.provider_reconciliation_state='reconciled')
  left join lateral (
    select hx.customer_id,hx.user_id
    from public.club_membership_holders hx
    where hx.organisation_id=p.organisation_id and hx.membership_id=m.membership_id
      and (hx.customer_id=c.id or (c.user_id is not null and hx.user_id=c.user_id))
    limit 1
  ) h on true
  left join lateral (
    select a0.* from public.club_membership_billing_arrangements a0
    where a0.organisation_id=p.organisation_id and a0.membership_id=m.membership_id
      and a0.provider_type=p.provider_type and a0.provider_account_key=p.provider_account_key
      and a0.provider_customer_reference=p.provider_customer_reference
      and ((p.provider_type='gocardless' and a0.provider_subscription_reference=p.provider_mandate_reference)
        or (p.provider_type='stripe' and a0.provider_subscription_reference=p.provider_subscription_reference))
    order by a0.created_at desc limit 1
  ) a on true
  left join lateral (
    select rv.review_state,rv.person_identity_state,rv.billing_evidence_state,rv.billing_interval,rv.verified_recurring_amount_minor
    from public.club_member_import_rows ir join public.club_legacy_membership_review rv
      on rv.import_row_id=ir.id and rv.organisation_id=ir.organisation_id
    where ir.organisation_id=p.organisation_id and ir.imported_membership_id=m.membership_id
      and rv.canonical_product_id=m.product_id order by rv.updated_at desc limit 1
  ) r on true
  left join lateral (
    select sc.agreed_amount_minor
    from public.club_membership_shared_contracts sc
    where sc.organisation_id=p.organisation_id and sc.membership_id=m.membership_id
      and sc.responsible_payer_customer_id=c.id and sc.provider_reconciliation_state='reconciled'
    order by sc.updated_at desc limit 1
  ) shared on true
  left join lateral (
    -- Assess only distinct recent paid collection dates. The rolling 120-day
    -- window ignores stale irregular history; amount changes are reported, not
    -- treated as missed collections. Stripe series are scoped by subscription,
    -- or by a repeated invoice/description/amount evidence tuple.
    with all_history_rows as (
      select distinct history.paid_at::date collection_date,history.amount_minor
      from payments history
      where history.provider_type=p.provider_type and history.provider_account_key=p.provider_account_key
        and history.customer_id=p.customer_id and history.currency=p.currency
        and history.paid_at<=p.paid_at
        and ((p.provider_type='gocardless' and (p.provider_mandate_reference is null
              or history.provider_mandate_reference=p.provider_mandate_reference))
          or (p.provider_type='stripe' and p.observed_subscription_reference is not null
              and history.observed_subscription_reference=p.observed_subscription_reference)
          or (p.provider_type='stripe' and p.observed_subscription_reference is null
              and p.invoice_reference is not null and history.invoice_reference is not null
              and nullif(btrim(p.observed_payment_description),'') is not null
              and lower(history.observed_payment_description)=lower(p.observed_payment_description)
              and (lower(p.observed_payment_description) like '%membership%'
                or lower(p.observed_payment_description) like any(array['%standard monthly%','%concession%','%couples%','%family%','%off peak%'])))
          or (p.provider_type='stripe' and p.observed_subscription_reference is null
              and p.amount_minor=any(array[a.amount_minor,r.verified_recurring_amount_minor,shared.agreed_amount_minor])
              and nullif(btrim(p.observed_payment_description),'') is not null
              and lower(history.observed_payment_description)=lower(p.observed_payment_description)))
        and not exists (
          select 1 from public.club_membership_holders h2
          join public.club_memberships m2 on m2.id=h2.membership_id and m2.organisation_id=h2.organisation_id
          where h2.organisation_id=p.organisation_id and m2.product_id=m.product_id
            and m2.starts_at>m.starts_at and m2.starts_at<=history.paid_at
            and ((h.customer_id is not null and h2.customer_id=h.customer_id)
              or (h.user_id is not null and h2.user_id=h.user_id)
              or exists(select 1 from public.club_membership_shared_contracts sc1
                join public.club_membership_shared_contracts sc2
                  on sc2.organisation_id=sc1.organisation_id
                 and sc2.responsible_payer_customer_id=sc1.responsible_payer_customer_id
                where sc1.organisation_id=p.organisation_id and sc1.membership_id=m.membership_id
                  and sc2.membership_id=m2.id and sc1.responsible_payer_customer_id=c.id
                  and sc1.provider_reconciliation_state='reconciled' and sc2.provider_reconciliation_state='reconciled'))
            and m2.status in ('active','expired','lapsed')
        )
    ), recent_history as (
      select * from all_history_rows where collection_date>p.paid_at::date-120
    ), recent_dates as (
      select collection_date,collection_date-lag(collection_date) over(order by collection_date) gap_days
      from (select distinct collection_date from recent_history) d
    ), legacy_dates as (
      select collection_date,collection_date-lag(collection_date) over(order by collection_date) gap_days
      from (select distinct collection_date from all_history_rows where amount_minor=p.amount_minor) d
    ), recent_metrics as (
      select count(*) payment_count,count(gap_days) interval_count,min(gap_days) min_gap_days,
        max(gap_days) max_gap_days,avg(gap_days::numeric) avg_gap_days
      from recent_dates
    ), legacy_metrics as (
      select count(*) legacy_payment_count,count(gap_days) legacy_interval_count,
        min(gap_days) legacy_min_gap_days,max(gap_days) legacy_max_gap_days
      from legacy_dates
    )
    select recent_metrics.*,legacy_metrics.*,
      (select count(distinct amount_minor) from recent_history) distinct_amount_count,
      (select array_agg(distinct amount_minor order by amount_minor) from recent_history) observed_amounts
    from recent_metrics cross join legacy_metrics
  ) pat on true
  left join lateral (
    select public.club_next_membership_billing_due(p.paid_at,'monthly') as coverage_end_at,
      p.paid_at as observed_collection_date
    where p.provider_type in ('gocardless','stripe')
      and lower(m.product_billing)='recurring'
      and lower(m.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak')
      and ((pat.payment_count>=3 and pat.interval_count>=2
        and pat.min_gap_days between 25 and 38 and pat.max_gap_days between 25 and 38)
        or (pat.legacy_payment_count>=3 and pat.legacy_interval_count>=2
          and pat.legacy_min_gap_days between 25 and 38 and pat.legacy_max_gap_days between 25 and 38))
      and (p.provider_type='gocardless' or p.observed_subscription_reference is not null
        or coalesce(p.observed_payment_description,'') ilike '%membership%'
        or coalesce(p.observed_payment_description,'') ilike any(array['%standard monthly%','%concession%','%couples%','%family%','%off peak%'])
        or p.amount_minor in (a.amount_minor,r.verified_recurring_amount_minor,shared.agreed_amount_minor))
  ) period on true
  left join payment_states ps on ps.provider_type=p.provider_type and ps.provider_account_key=p.provider_account_key
    and ps.customer_id=p.customer_id
    and ps.provider_mandate_reference is not distinct from p.provider_mandate_reference
    and ps.observed_subscription_reference is not distinct from p.observed_subscription_reference
  where (m.starts_at<=p.paid_at or (p.provider_type in ('gocardless','stripe')
      and lower(m.product_billing)='recurring'
      and lower(m.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak')
      and ((pat.payment_count>=3 and pat.interval_count>=2
        and pat.min_gap_days between 25 and 38 and pat.max_gap_days between 25 and 38)
        or (pat.legacy_payment_count>=3 and pat.legacy_interval_count>=2
          and pat.legacy_min_gap_days between 25 and 38 and pat.legacy_max_gap_days between 25 and 38))
      and (p.provider_type='gocardless' or p.observed_subscription_reference is not null or p.invoice_reference is not null
        or coalesce(p.observed_payment_description,'') ilike '%membership%'
        or coalesce(p.observed_payment_description,'') ilike any(array['%standard monthly%','%concession%','%couples%','%family%','%off peak%'])
        or p.amount_minor in (a.amount_minor,r.verified_recurring_amount_minor,shared.agreed_amount_minor))))
    and not (m.product_kind in ('day_pass','week_pass','pass'))
    -- Treat a later same-product membership as the continuing term for payments
    -- after its start. Preserve the older candidate when it has its own exact
    -- mandate/subscription match; other products remain genuine alternatives.
    and (a.id is not null or not exists(
      select 1 from public.club_membership_holders h2
      join public.club_memberships m2 on m2.id=h2.membership_id and m2.organisation_id=h2.organisation_id
      where h2.organisation_id=p.organisation_id and m2.product_id=m.product_id
        and m2.starts_at>m.starts_at and m2.starts_at<=p.paid_at
        and ((h.customer_id is not null and h2.customer_id=h.customer_id)
          or (h.user_id is not null and h2.user_id=h.user_id)
          or exists(select 1 from public.club_membership_shared_contracts sc1
            join public.club_membership_shared_contracts sc2
              on sc2.organisation_id=sc1.organisation_id
             and sc2.responsible_payer_customer_id=sc1.responsible_payer_customer_id
            where sc1.organisation_id=p.organisation_id and sc1.membership_id=m.membership_id
              and sc2.membership_id=m2.id and sc1.responsible_payer_customer_id=c.id
              and sc1.provider_reconciliation_state='reconciled' and sc2.provider_reconciliation_state='reconciled'))
        and m2.status in ('active','expired','lapsed')
    ))
), candidate_counts as (
  select provider_type,provider_account_key,provider_transaction_reference,
    count(distinct membership_id) candidate_count,
    count(distinct membership_id) filter(where exact_provider_reference) exact_reference_candidate_count
  from raw_candidates group by provider_type,provider_account_key,provider_transaction_reference
), classified as (
  select r.*,case when cc.exact_reference_candidate_count>0 then cc.exact_reference_candidate_count else cc.candidate_count end candidate_count,
    (cc.exact_reference_candidate_count=0 or r.exact_provider_reference) as selected_candidate,
    coalesce(r.arrangement_frequency,r.billing_interval,
      case when lower(r.product_billing) like '%month%' then 'monthly'
           when lower(r.product_billing)='recurring' and lower(r.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak') and (coalesce(r.payment_count>=3 and r.interval_count>=2 and r.min_gap_days between 25 and 38 and r.max_gap_days between 25 and 38,false) or coalesce(r.legacy_payment_count>=3 and r.legacy_interval_count>=2 and r.legacy_min_gap_days between 25 and 38 and r.legacy_max_gap_days between 25 and 38,false)) and (r.provider_type='gocardless' or r.observed_subscription_reference is not null or r.invoice_reference is not null) then 'monthly'
           when lower(r.product_billing) like '%week%' then 'weekly'
           when lower(r.product_billing) like '%quarter%' then 'quarterly'
           when lower(r.product_billing) like '%annual%' or lower(r.product_billing) like '%year%' then 'annual' end) frequency,
    case
      when (case when cc.exact_reference_candidate_count>0 then cc.exact_reference_candidate_count else cc.candidate_count end)<>1
        then 'ambiguous: multiple temporal/product membership candidates'
      when r.membership_status in ('cancelled','ended','former','inactive') then 'excluded: cancelled or ended membership'
      when r.blocked or r.membership_status in ('paused','suspended','frozen') then 'manual review: suspension or freeze'
      when r.latest_reversal_at>r.latest_success_at then 'manual review: a refund or chargeback follows the latest successful collection'
      when r.latest_collection_failure_at>r.latest_success_at then 'manual review: unresolved collection failure remains after the latest success'
      when r.exact_provider_reference and not r.exact_ref_and_amount then 'manual review: exact provider reference conflicts with recorded amount'
      when r.exact_ref_and_amount and r.contractual_coverage_end_at is not null then 'high: exact provider identity, contracted amount and observed coverage boundary'
      when r.exact_ref_and_amount then 'reviewable: exact provider identity and amount, but recurring coverage boundary is not established'
      when r.provider_type in ('gocardless','stripe') and r.product_kind='membership'
        and coalesce(r.arrangement_frequency,r.billing_interval,case when lower(r.product_billing) like '%month%' then 'monthly' when lower(r.product_billing)='recurring' and lower(r.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak') then 'monthly' end)='monthly'
        and (coalesce(r.payment_count>=3 and r.interval_count>=2 and r.min_gap_days between 25 and 38 and r.max_gap_days between 25 and 38,false)
          or coalesce(r.legacy_payment_count>=3 and r.legacy_interval_count>=2 and r.legacy_min_gap_days between 25 and 38 and r.legacy_max_gap_days between 25 and 38,false))
        and r.contractual_coverage_end_at is not null
        and (r.provider_type='gocardless' or r.observed_subscription_reference is not null
          or coalesce(r.observed_payment_description,'') ilike '%membership%'
          or coalesce(r.observed_payment_description,'') ilike any(array['%standard monthly%','%concession%','%couples%','%family%','%off peak%'])
          or r.amount_minor in (r.arrangement_amount,r.verified_recurring_amount_minor,r.shared_amount_minor))
        then case when r.provider_type='gocardless'
          then 'provisional: unique continuing monthly membership and recent consistent paid-out GoCardless pattern'
          else 'provisional: unique continuing monthly membership with a Stripe subscription or membership-purpose series' end
      when r.provider_type='stripe' and (
        r.review_state='reviewed' and r.person_identity_state='verified' and r.billing_evidence_state='verified'
        or r.observed_subscription_reference is not null or r.invoice_reference is not null
        or coalesce(r.observed_payment_description,'') ilike '%membership%'
      ) then 'reviewable: Stripe payment has membership-purpose evidence; verify amount and coverage'
      else 'manual review: customer identity alone or payment pattern does not establish membership purpose'
    end confidence
  from raw_candidates r join candidate_counts cc using(provider_type,provider_account_key,provider_transaction_reference)
), classified_with_reason as (
  select c.*,
    case
      when not c.selected_candidate then 'Superseded same-product membership candidate; retained only as contextual history'
      when c.candidate_count>1 then 'Ambiguous: payment matches multiple continuing membership candidates'
      when c.membership_status in ('cancelled','ended','former','inactive') then 'Inactive/cancelled membership; payment history must not reactivate it'
      when c.blocked or c.membership_status in ('paused','suspended','frozen') then 'Active freeze or access suspension requires manual review'
      when c.latest_reversal_at>c.latest_success_at then 'A refund or chargeback follows the latest successful collection'
      when c.latest_collection_failure_at>c.latest_success_at then 'An unresolved failed collection remains after the latest success'
      when c.exact_provider_reference and not c.exact_ref_and_amount then 'Exact provider reference found but payment amount conflicts with the recorded arrangement'
      when c.confidence like 'high:%' or c.confidence like 'provisional:%' then null
      when c.provider_type='stripe' and c.confidence like 'reviewable:%' then 'Stripe membership-purpose reference exists, but coverage still requires manual verification'
      when c.exact_ref_and_amount then 'Provider payment is linked to the membership, but historical cadence does not establish its coverage boundary'
      when c.provider_type in ('gocardless','stripe') and c.product_kind='membership'
        and lower(c.product_billing)='recurring'
        and lower(c.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak')
        and not (coalesce(c.payment_count>=3 and c.interval_count>=2,false)
          or coalesce(c.legacy_payment_count>=3 and c.legacy_interval_count>=2,false))
        then 'Fewer than three distinct successful collection dates in the recent or prior comparable series'
      when c.provider_type in ('gocardless','stripe') and c.product_kind='membership'
        and lower(c.product_billing)='recurring'
        and lower(c.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak')
        and not (coalesce(c.payment_count>=3 and c.interval_count>=2 and c.min_gap_days between 25 and 38 and c.max_gap_days between 25 and 38,false)
          or coalesce(c.legacy_payment_count>=3 and c.legacy_interval_count>=2 and c.legacy_min_gap_days between 25 and 38 and c.legacy_max_gap_days between 25 and 38,false))
        then 'Collection dates remain irregular after separating the recent window; inspect arrears and retries'
      when c.provider_type in ('gocardless','stripe') and c.product_kind='membership'
        and lower(c.product_billing)='recurring'
        and lower(c.product_name) in ('standard monthly','concession monthly','couples membership','family membership','off peak')
        and c.contractual_coverage_end_at is null then 'No consistent recent monthly collection schedule supports a provisional period boundary'
      when c.provider_type='stripe' then 'Stripe customer payment lacks sufficient membership-purpose evidence'
      else 'Product billing frequency or historical membership terms are not established'
    end as payment_failure_reason
  from classified c
), latest_by_membership as (
  select membership_id,max(paid_at) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_paid_at,
    max(paid_at) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_paid_at,
    max(paid_at) latest_candidate_payment_at,
    max(contractual_coverage_end_at) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_coverage_end_at,
    max(contractual_coverage_end_at) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_coverage_end_at,
    max(frequency) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_frequency,
    max(frequency) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_frequency,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_confidence,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_confidence,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'reviewable:%') reviewable_confidence,
    max(latest_collection_failure_at) latest_collection_failure_at,
    max(latest_reversal_at) latest_reversal_at,
    max(latest_success_at) latest_success_at,
    array_agg(distinct payment_failure_reason) filter(where selected_candidate and payment_failure_reason is not null) payment_failure_reasons,
    jsonb_agg(jsonb_build_object('provider',provider_type,'account',provider_account_key,
      'reference',provider_transaction_reference,'customer_id',customer_id,'amount_minor',amount_minor,
      'paid_at',paid_at,'frequency',frequency,'candidate_count',candidate_count,'confidence',confidence,
      'selected_candidate',selected_candidate,'exact_provider_reference',exact_provider_reference,
      'contractual_coverage_end_at',contractual_coverage_end_at,
      'observed_collection_date',observed_collection_date,
      'coverage_basis',case when confidence like 'provisional:%'
        then case when provider_type='gocardless' then 'recent observed GoCardless collection series' else 'recent Stripe subscription or membership-purpose series' end
        when confidence like 'high:%' then 'exact provider reference, contracted amount and observed collection cadence'
        else 'not sufficient for automatic coverage determination' end,
      'payment_failure_reason',payment_failure_reason,
      'mandate_reference',provider_mandate_reference,'subscription_reference',observed_subscription_reference,
      'payment_description',observed_payment_description,
      'payment_intent_reference',payment_intent_reference,'invoice_reference',invoice_reference,
      'recent_distinct_amount_count',distinct_amount_count,'recent_observed_amounts',observed_amounts,
      'latest_collection_failure_at',latest_collection_failure_at,'latest_reversal_at',latest_reversal_at,'latest_success_at',latest_success_at,
      'earlier_collection_failure_recovered',latest_collection_failure_at is not null and latest_success_at>=latest_collection_failure_at,
      'recent_collection_dates',payment_count,'recent_interval_count',interval_count,
      'recent_min_gap_days',min_gap_days,'recent_max_gap_days',max_gap_days,
      'prior_same_amount_dates',legacy_payment_count,'prior_same_amount_intervals',legacy_interval_count,
      'prior_same_amount_min_gap_days',legacy_min_gap_days,'prior_same_amount_max_gap_days',legacy_max_gap_days)
      order by paid_at desc) evidence
  from classified_with_reason group by membership_id
), entitlement_rows as (
  select g.membership_id,
    case when bool_or(g.ends_at is null) filter(where g.entitlement_key='gym_access') then null
         else max(g.ends_at) filter(where g.entitlement_key='gym_access') end current_entitlement_expiry,
    count(*) filter(where g.entitlement_key='gym_access') gym_access_grant_count
  from public.club_entitlement_grants g join cfg c using(organisation_id)
  where g.membership_id is not null group by g.membership_id
), membership_preview as (
  select m.*,l.high_paid_at,l.provisional_paid_at,l.high_confidence,l.provisional_confidence,l.reviewable_confidence,
    l.latest_candidate_payment_at,l.latest_collection_failure_at,l.latest_reversal_at,l.latest_success_at,
    coalesce(l.high_frequency,l.provisional_frequency) accepted_frequency,l.evidence,
    e.current_entitlement_expiry,e.gym_access_grant_count,
    case when m.is_lifetime then null
      when m.current_expiry is null then null
      when m.status='active' and not m.blocked and l.high_paid_at is not null and l.high_frequency is not null
        and coalesce(l.latest_collection_failure_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
        and coalesce(l.latest_reversal_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
        then l.high_coverage_end_at
      when m.status='active' and not m.blocked and l.provisional_paid_at is not null and l.provisional_frequency is not null
        and coalesce(l.latest_collection_failure_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
        and coalesce(l.latest_reversal_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
        then l.provisional_coverage_end_at
      else m.current_expiry end proposed_expiry
  from membership_rows m left join latest_by_membership l using(membership_id)
  left join entitlement_rows e using(membership_id)
), membership_final as (
  select p.*,
    case when p.high_confidence is not null then p.high_confidence
         when p.provisional_confidence is not null then p.provisional_confidence
         when p.reviewable_confidence is not null then p.reviewable_confidence
         when p.evidence is not null then 'manual review: candidate payment evidence is unresolved'
         else 'no customer-linked payment candidate' end match_confidence,
    case when p.is_lifetime then null
         when p.current_expiry is null then null
         when p.proposed_expiry is null then p.current_expiry
         else greatest(p.current_expiry,p.proposed_expiry) end never_shorten_expiry,
    case when p.status<>'active' or p.starts_at>now() then false
         when p.is_lifetime or p.current_expiry is null then true
         else p.current_expiry>now() end as valid_before,
    case when p.status<>'active' or p.starts_at>now() then false
         when p.is_lifetime or p.current_expiry is null then true
         when p.proposed_expiry is null then p.current_expiry>now()
         else greatest(p.current_expiry,p.proposed_expiry)>now() end as valid_after
  from membership_preview p
), unmatched_reasoned as (
  select p.provider_type,p.provider_account_key,p.provider_transaction_reference,p.amount_minor,
    case
      when exists(select 1 from public.club_customers c
        join public.club_membership_holders h on h.organisation_id=c.organisation_id
          and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
        where c.id=p.customer_id and c.organisation_id=p.organisation_id
          and product.kind in ('day_pass','week_pass','pass'))
        then 'Fixed-term day/week pass history; not a recurring membership renewal'
      when exists(select 1 from public.club_customers c
        join public.club_membership_holders h on h.organisation_id=c.organisation_id
          and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
        where c.id=p.customer_id and c.organisation_id=p.organisation_id
          and not exists(select 1 from public.club_product_entitlements pe
            where pe.product_id=product.id and pe.organisation_id=product.organisation_id and pe.entitlement_key='gym_access'))
        then 'Only historical/non-gym-access membership products are linked; no automatic reactivation'
      when exists(select 1 from public.club_membership_holders h
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        where h.organisation_id=p.organisation_id and m.starts_at>p.paid_at
          and (h.customer_id=p.customer_id or exists(select 1 from public.club_customers c
            where c.id=p.customer_id and c.user_id is not null and h.user_id=c.user_id)))
        then 'Payment predates recorded membership start; imported start-date evidence requires review'
      else 'No holder or reconciled shared-payer membership match'
    end as failure_reason
  from payments p
  where not exists(select 1 from raw_candidates r where r.provider_type=p.provider_type
    and r.provider_account_key=p.provider_account_key and r.provider_transaction_reference=p.provider_transaction_reference)
), unmatched as (
  select provider_type,provider_account_key,failure_reason,count(*) payment_count,
    sum(amount_minor)::bigint amount_minor
  from unmatched_reasoned group by provider_type,provider_account_key,failure_reason
), candidate_failures as (
  select provider_type,provider_account_key,payment_failure_reason failure_reason,
    count(*) payment_count,sum(amount_minor)::bigint amount_minor
  from (
    select distinct provider_type,provider_account_key,provider_transaction_reference,
      amount_minor,payment_failure_reason
    from classified_with_reason
    where selected_candidate and payment_failure_reason is not null
  ) f group by provider_type,provider_account_key,payment_failure_reason
)

select f.membership_id,f.product_name,f.status membership_status,f.starts_at,
  f.current_expiry current_membership_expiry,lp.paid_at latest_successful_payment_at,
  lp.provider_type,lp.provider_account_key,lp.provider_transaction_reference,
  lp.amount_minor latest_payment_amount_minor,lp.contractual_coverage_end_at proposed_paid_through,
  f.proposed_expiry proposed_membership_expiry,f.current_entitlement_expiry,
  case when f.current_entitlement_expiry is null then null
       when f.proposed_expiry is null then f.current_entitlement_expiry
       else greatest(f.current_entitlement_expiry,f.proposed_expiry) end proposed_entitlement_expiry,
  f.match_confidence,payer.identities payment_customer_identity,lp.evidence latest_payment_evidence,
  jsonb_build_object('latest_collection_failure_at',f.latest_collection_failure_at,
    'latest_reversal_at',f.latest_reversal_at,'latest_success_at',f.latest_success_at,
    'access_suspended',f.blocked,
    'membership_payment_evidence',f.evidence) review_evidence,
  case when f.blocked then 'manual review: active access suspension'
    when f.latest_reversal_at>f.latest_success_at then 'manual review: refund or chargeback follows latest success'
    when f.latest_collection_failure_at>f.latest_success_at then 'manual review: failed collection follows latest success'
    when f.proposed_expiry<=now() then 'latest evidenced paid period is already expired'
    else 'provisional preview only; verify contractual coverage and household allocation' end unresolved_issue
from membership_final f
left join lateral (
  select e as evidence,(e->>'paid_at')::timestamptz paid_at,e->>'provider' provider_type,
    e->>'account' provider_account_key,e->>'reference' provider_transaction_reference,
    nullif(e->>'amount_minor','')::bigint amount_minor,
    nullif(e->>'contractual_coverage_end_at','')::timestamptz contractual_coverage_end_at
  from jsonb_array_elements(coalesce(f.evidence,'[]'::jsonb)) e
  where e->>'selected_candidate'='true' and e->>'confidence' like 'provisional:%'
  order by (e->>'paid_at')::timestamptz desc limit 1
) lp on true
left join lateral (
  select jsonb_agg(distinct jsonb_build_object('customer_id',c.id,'display_name',c.display_name,
    'email',c.email,'user_id',c.user_id,'status',c.status)) identities
  from jsonb_array_elements(coalesce(f.evidence,'[]'::jsonb)) e
  join public.club_customers c on c.id=(e->>'customer_id')::uuid and c.organisation_id=f.organisation_id
  where e->>'selected_candidate'='true' and e->>'confidence' like 'provisional:%'
) payer on true
where f.status='active' and f.provisional_confidence like 'provisional:%'
  and not f.valid_before and f.valid_after
order by f.product_name,lp.paid_at desc,f.membership_id
;
create temporary table _mh_batch_result(metric text not null, row_count bigint not null, detail text not null) on commit drop;

do $apply$
declare
  v_org constant uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  v_batch_key constant text:='madhouse-historical-gocardless-restoration-batch-001-2026-12-15';
  v_candidate_count integer;
  v_unique_memberships integer;
  v_unique_payments integer;
  v_total_minor bigint;
  v_standard integer;
  v_concession integer;
  v_couples integer;
  v_carlton integer;
  v_rotherham integer;
  v_existing_events integer;
  v_existing_targets integer;
  v_payment_links integer:=0;
  v_membership_updates integer:=0;
  v_shared_coverage integer:=0;
  v_audit_rows integer:=0;
  v_projection_rows integer:=0;
  v_customer_only_memberships integer:=0;
  v_missing_linked_grants integer:=0;
  v_open_ended_grants integer:=0;
  v_finite_grants integer:=0;
  v_invitation_eligible integer:=0;
  v_actor_role text;
begin
  -- Serializes retries of this exact batch without affecting other workflows.
  perform pg_advisory_xact_lock(hashtext(v_batch_key),hashtext(v_org::text));
  select count(*)::integer,count(distinct e.target_id)::integer
    into v_existing_events,v_existing_targets
  from public.club_audit_events e
  where e.organisation_id=v_org and e.action='membership.historical_payment_reconciled'
    and e.target_type='membership' and e.metadata->>'batch_key'=v_batch_key;
  if v_existing_events>0 then
    if v_existing_events<>45 or v_existing_targets<>45 then
      raise exception 'Batch audit marker is partial or duplicated (% rows, % memberships); stop for manual review',v_existing_events,v_existing_targets;
    end if;
    if exists(
      select 1 from public.club_audit_events e
      left join public.club_provider_financial_transactions t
        on t.organisation_id=e.organisation_id
       and t.provider_type=e.metadata->>'provider_type'
       and t.provider_account_key=e.metadata->>'provider_account_key'
       and t.provider_transaction_reference=e.metadata->>'provider_transaction_reference'
      left join public.club_memberships m on m.id=e.target_id and m.organisation_id=e.organisation_id
      where e.organisation_id=v_org and e.action='membership.historical_payment_reconciled'
        and e.target_type='membership' and e.metadata->>'batch_key'=v_batch_key
        and (t.id is null or t.membership_id is distinct from e.target_id
          or m.ends_at is null or m.ends_at<(e.metadata->>'new_membership_expiry')::timestamptz
          or (coalesce((e.metadata->>'shared_contract_paid_through_updated')::boolean,false)
            and not exists (
              select 1 from public.club_membership_shared_contracts sc
              where sc.organisation_id=v_org and sc.membership_id=e.target_id
                and sc.paid_through_date>=(e.metadata->>'coverage_end_local_date')::date
            )
          )
        )
    ) then
      raise exception 'Previously applied Batch 001 evidence no longer matches linked payments or membership validity; manual review required';
    end if;
    select coalesce((public.club_preview_madhouse_member_activation_invitations(v_org)->>'eligible_count')::integer,0)
      into v_invitation_eligible;
    insert into _mh_batch_result values
      ('Memberships restored',45,'Batch 001 was already applied; no records changed on this retry.'),
      ('Provider payment associations',45,'Existing imported GoCardless rows remain linked; no new financial transaction was inserted.'),
      ('Currently invitation-eligible recipients',v_invitation_eligible,'Current count from the protected deployed invitation classifier.'),
      ('New billing arrangements or collection authority',0,'None created.'),
      ('Access credentials generated',0,'None generated.');
    return;
  end if;

  select count(*)::integer,count(distinct c.membership_id)::integer,
    count(distinct (c.provider_type||'|'||c.provider_account_key||'|'||c.provider_transaction_reference))::integer,
    coalesce(sum(c.latest_payment_amount_minor),0)::bigint,
    count(*) filter(where c.product_name='Standard Monthly')::integer,
    count(*) filter(where c.product_name='Concession Monthly')::integer,
    count(*) filter(where c.product_name='Couples Membership')::integer,
    count(*) filter(where lower(c.provider_account_key) like '%carlton%')::integer,
    count(*) filter(where lower(c.provider_account_key) like '%rotherham%')::integer
  into v_candidate_count,v_unique_memberships,v_unique_payments,v_total_minor,
    v_standard,v_concession,v_couples,v_carlton,v_rotherham
  from _mh_batch_candidates c;

  if v_candidate_count<>45 or v_unique_memberships<>45 or v_unique_payments<>45
     or v_standard<>28 or v_concession<>13 or v_couples<>4 or v_total_minor<>122200
     or v_carlton<>27 or v_rotherham<>18 then
    raise exception 'Reviewed Batch 001 preflight mismatch: rows %, memberships %, payments %, Standard %, Concession %, Couples %, total minor units %, Carlton %, Rotherham %. Expected 45/45/45, 28/13/4, 122200, 27/18. No records changed',
      v_candidate_count,v_unique_memberships,v_unique_payments,v_standard,v_concession,v_couples,v_total_minor,v_carlton,v_rotherham;
  end if;
  if exists(select 1 from _mh_batch_candidates c where c.provider_type<>'gocardless'
      or c.match_confidence not like 'provisional:%'
      or c.current_membership_expiry is null or c.proposed_membership_expiry<=c.current_membership_expiry
      or (c.proposed_membership_expiry at time zone 'Europe/London')::date not between date '2026-12-23' and date '2027-01-09'
      or c.latest_payment_evidence->>'provider'<>'gocardless'
      or c.latest_payment_evidence->>'customer_id' is null
      or c.latest_payment_evidence->>'paid_at' is null
      or c.proposed_paid_through is distinct from public.club_next_membership_billing_due(
        (c.latest_payment_evidence->>'paid_at')::timestamptz,'monthly')) then
    raise exception 'Batch 001 contains non-GoCardless, non-GBP, non-provisional, non-extending or inconsistent coverage evidence; no records changed';
  end if;
  if exists(select 1 from _mh_batch_candidates c where
      c.latest_payment_amount_minor is distinct from case c.product_name
        when 'Standard Monthly' then 2700 when 'Concession Monthly' then 2200
        when 'Couples Membership' then 4500 else null end) then
    raise exception 'Historical payment amount no longer matches the reviewed product cohort; no records changed';
  end if;
  if exists(select 1 from _mh_batch_candidates c
      join public.club_memberships m on m.id=c.membership_id and m.organisation_id=v_org
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      where m.status<>'active' or m.ended_at is not null or m.end_requested_at is not null
        or m.ends_at is distinct from c.current_membership_expiry
        or p.kind<>'membership' or p.billing<>'recurring'
        or exists(select 1 from public.club_membership_payment_access_suspensions s
          where s.organisation_id=v_org and s.membership_id=m.id and s.active)
        or exists(select 1 from public.club_membership_access_events ev
          where ev.organisation_id=v_org and ev.membership_id=m.id and ev.new_status='paused'
            and not exists(select 1 from public.club_membership_access_events later
              where later.organisation_id=ev.organisation_id and later.membership_id=ev.membership_id
                and later.created_at>ev.created_at and later.new_status='active'))
        or exists(select 1 from public.club_membership_billing_obligations o
          where o.organisation_id=v_org and o.membership_id=m.id
            and o.state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')))
    then raise exception 'A candidate has cancellation, freeze, status, product, validity or unresolved-collection changes; no records changed'; end if;

  -- Household payments are allocated once to a single reconciled contract and
  -- its designated payer; a second holder never receives duplicate income.
  if exists(select 1 from _mh_batch_candidates c
      join public.club_membership_shared_contracts sc on sc.organisation_id=v_org and sc.membership_id=c.membership_id
      where sc.provider_reconciliation_state<>'reconciled'
        or sc.responsible_payer_customer_id is distinct from (c.latest_payment_evidence->>'customer_id')::uuid)
     or exists(select 1 from _mh_batch_candidates c
       where (select count(distinct coalesce('u:'||h.user_id::text,'c:'||h.customer_id::text))
         from public.club_membership_holders h where h.organisation_id=v_org and h.membership_id=c.membership_id)>1
       and not exists(select 1 from public.club_membership_shared_contracts sc
         where sc.organisation_id=v_org and sc.membership_id=c.membership_id
           and sc.provider_reconciliation_state='reconciled'
           and sc.responsible_payer_customer_id=(c.latest_payment_evidence->>'customer_id')::uuid)) then
    raise exception 'Household payer or shared-contract allocation is no longer uniquely verified; no records changed';
  end if;

  -- Lock the reviewed memberships and their original provider rows before the
  -- final checks. SERIALIZABLE isolation rejects concurrent conflicting writes.
  perform m.id from public.club_memberships m join _mh_batch_candidates c on c.membership_id=m.id
    where m.organisation_id=v_org order by m.id for update of m;
  perform t.id from public.club_provider_financial_transactions t join _mh_batch_candidates c
    on t.organisation_id=v_org and t.provider_type=c.provider_type
      and t.provider_account_key=c.provider_account_key
      and t.provider_transaction_reference=c.provider_transaction_reference
    order by t.id for update of t;
  perform sc.membership_id from public.club_membership_shared_contracts sc
    join _mh_batch_candidates c on c.membership_id=sc.membership_id
    where sc.organisation_id=v_org order by sc.membership_id for update of sc;
  if exists(select 1 from _mh_batch_candidates c
      left join public.club_provider_financial_transactions t on t.organisation_id=v_org
       and t.provider_type=c.provider_type and t.provider_account_key=c.provider_account_key
       and t.provider_transaction_reference=c.provider_transaction_reference
      where t.id is null or t.provider_status<>'paid_out' or t.currency<>'GBP'
        or t.amount_minor is distinct from c.latest_payment_amount_minor
        or t.membership_id is not null or t.reconciliation_state not in ('unmatched','ambiguous','matched')
        or t.customer_id is distinct from (c.latest_payment_evidence->>'customer_id')::uuid
        or t.charge_date is null
        or (t.charge_date::timestamp at time zone 'Europe/London') is distinct from (c.latest_payment_evidence->>'paid_at')::timestamptz
        or (t.arrangement_id is not null and not exists(select 1 from public.club_membership_billing_arrangements a
           where a.id=t.arrangement_id and a.organisation_id=v_org and a.membership_id=c.membership_id))) then
    raise exception 'Imported GoCardless transaction changed, is already allocated, or no longer matches the reviewed payer/amount/date; no records changed';
  end if;
  if exists(select 1 from _mh_batch_candidates c
      where exists(select 1 from public.club_provider_financial_transactions later
        where later.organisation_id=v_org and later.provider_type=c.provider_type
          and later.provider_account_key=c.provider_account_key
          and later.customer_id=(c.latest_payment_evidence->>'customer_id')::uuid
          and later.provider_mandate_reference is not distinct from (c.latest_payment_evidence->>'mandate_reference')
          and ((later.provider_status in ('failed','cancelled','retry_scheduled','resubmission_requested')
                and coalesce(later.charge_date::timestamp at time zone 'Europe/London',later.provider_created_at)>
                  (c.latest_payment_evidence->>'paid_at')::timestamptz)
            or (later.provider_status in ('charged_back','refunded','partially_refunded')
                and coalesce(later.charge_date::timestamp at time zone 'Europe/London',later.provider_created_at)<=
                  (c.latest_payment_evidence->>'paid_at')::timestamptz)))
      or coalesce((c.latest_payment_evidence->>'latest_collection_failure_at')::timestamptz,'-infinity'::timestamptz)>
          coalesce((c.latest_payment_evidence->>'latest_success_at')::timestamptz,'-infinity'::timestamptz)
      or coalesce((c.latest_payment_evidence->>'latest_reversal_at')::timestamptz,'-infinity'::timestamptz)>
          coalesce((c.latest_payment_evidence->>'latest_success_at')::timestamptz,'-infinity'::timestamptz)
      or (c.latest_payment_evidence->>'latest_success_at')::timestamptz is distinct from
          (c.latest_payment_evidence->>'paid_at')::timestamptz) then
    raise exception 'A latest-payment, later failure/reversal, or retry-recovery check no longer agrees with the reviewed evidence; no records changed';
  end if;

  select role into v_actor_role from public.club_members
    where organisation_id=v_org and user_id=auth.uid() and active;

  update public.club_provider_financial_transactions t
    set membership_id=c.membership_id,reconciliation_state='matched'
  from _mh_batch_candidates c
  where t.organisation_id=v_org and t.provider_type=c.provider_type
    and t.provider_account_key=c.provider_account_key
    and t.provider_transaction_reference=c.provider_transaction_reference
    and t.membership_id is null and t.reconciliation_state in ('unmatched','ambiguous','matched');
  get diagnostics v_payment_links=row_count;
  if v_payment_links<>45 then raise exception 'Expected 45 existing payment rows to link, updated %; transaction rolled back',v_payment_links; end if;

  update public.club_memberships m set ends_at=greatest(m.ends_at,c.proposed_membership_expiry)
  from _mh_batch_candidates c
  where m.organisation_id=v_org and m.id=c.membership_id
    and m.status='active' and m.ended_at is null and m.end_requested_at is null
    and m.ends_at=c.current_membership_expiry;
  get diagnostics v_membership_updates=row_count;
  if v_membership_updates<>45 then raise exception 'Expected 45 active contract dates to extend, updated %; transaction rolled back',v_membership_updates; end if;

  update public.club_membership_shared_contracts sc
    set paid_through_date=greatest(sc.paid_through_date,(c.proposed_paid_through at time zone 'Europe/London')::date),updated_at=now()
  from _mh_batch_candidates c
  where sc.organisation_id=v_org and sc.membership_id=c.membership_id
    and sc.provider_reconciliation_state='reconciled'
    and sc.responsible_payer_customer_id=(c.latest_payment_evidence->>'customer_id')::uuid
    and (sc.paid_through_date is null or sc.paid_through_date<(c.proposed_paid_through at time zone 'Europe/London')::date);
  get diagnostics v_shared_coverage=row_count;

  -- Audit every contract/payment association with the verified human operator
  -- and before/after dates. Payment rows are reused; no sales ledger rows are
  -- inserted, so webhook retries cannot double-count revenue.
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  select v_org,auth.uid(),v_actor_role,'membership.historical_payment_reconciled','membership',c.membership_id,
    'Reviewed Batch 001: verified continuing GoCardless monthly collection series; no collection authority changed.',
    jsonb_build_object('batch_key',v_batch_key,'provider_type',c.provider_type,
      'provider_account_key',c.provider_account_key,'provider_transaction_reference',c.provider_transaction_reference,
      'customer_id',c.latest_payment_evidence->>'customer_id','amount_minor',c.latest_payment_amount_minor,
      'currency','GBP','paid_at',c.latest_payment_evidence->>'paid_at',
      'coverage_end',c.proposed_paid_through,
      'coverage_end_local_date',(c.proposed_paid_through at time zone 'Europe/London')::date,
      'match_confidence',c.match_confidence,
      'previous_membership_expiry',c.current_membership_expiry,
      'new_membership_expiry',greatest(c.current_membership_expiry,c.proposed_membership_expiry),
      'shared_contract_paid_through_updated',exists(select 1 from public.club_membership_shared_contracts sc
        where sc.organisation_id=v_org and sc.membership_id=c.membership_id
          and sc.provider_reconciliation_state='reconciled'
          and sc.responsible_payer_customer_id=(c.latest_payment_evidence->>'customer_id')::uuid
          and sc.paid_through_date>=(c.proposed_paid_through at time zone 'Europe/London')::date))
  from _mh_batch_candidates c;
  get diagnostics v_audit_rows=row_count;
  if v_audit_rows<>45 then raise exception 'Expected 45 audit records, inserted %; transaction rolled back',v_audit_rows; end if;

  select count(distinct p.customer_id)::integer into v_projection_rows
  from public.club_member_access_projection p
  join public.club_customers customer on customer.organisation_id=p.organisation_id and customer.id=p.customer_id
  join public.club_membership_holders h on h.organisation_id=customer.organisation_id
    and h.membership_id in (select c.membership_id from _mh_batch_candidates c)
    and (h.customer_id=customer.id or (h.user_id is not null and h.user_id=customer.user_id))
  join _mh_batch_candidates c on c.membership_id=h.membership_id
  where p.organisation_id=v_org and p.membership_id=c.membership_id
    and p.valid_until is not distinct from (select m.ends_at from public.club_memberships m where m.id=c.membership_id);

  -- Explain grant state without touching grants: their installed INSERT/UPDATE
  -- trigger can issue PIN/QR credentials, which this batch is prohibited from doing.
  select count(distinct c.membership_id) filter(where not exists(
      select 1 from public.club_membership_holders h left join public.club_customers customer
        on customer.id=h.customer_id and customer.organisation_id=h.organisation_id
      where h.organisation_id=v_org and h.membership_id=c.membership_id
        and coalesce(h.user_id,customer.user_id) is null))::integer,
    count(distinct c.membership_id) filter(where exists(
      select 1 from public.club_membership_holders h left join public.club_customers customer
        on customer.id=h.customer_id and customer.organisation_id=h.organisation_id
      where h.organisation_id=v_org and h.membership_id=c.membership_id
        and coalesce(h.user_id,customer.user_id) is not null
        and not exists(select 1 from public.club_entitlement_grants g where g.organisation_id=v_org
          and g.membership_id=c.membership_id and g.user_id=coalesce(h.user_id,customer.user_id)
          and g.entitlement_key='gym_access')))::integer,
    count(distinct c.membership_id) filter(where exists(
      select 1 from public.club_membership_holders h left join public.club_customers customer
        on customer.id=h.customer_id and customer.organisation_id=h.organisation_id
      join public.club_entitlement_grants g on g.organisation_id=v_org
        and g.membership_id=c.membership_id and g.user_id=coalesce(h.user_id,customer.user_id)
        and g.entitlement_key='gym_access' and g.ends_at is null
      where h.organisation_id=v_org and h.membership_id=c.membership_id))::integer,
    count(distinct c.membership_id) filter(where exists(
      select 1 from public.club_membership_holders h left join public.club_customers customer
        on customer.id=h.customer_id and customer.organisation_id=h.organisation_id
      join public.club_entitlement_grants g on g.organisation_id=v_org
        and g.membership_id=c.membership_id and g.user_id=coalesce(h.user_id,customer.user_id)
        and g.entitlement_key='gym_access' and g.ends_at is not null
      where h.organisation_id=v_org and h.membership_id=c.membership_id))::integer
  into v_customer_only_memberships,v_missing_linked_grants,v_open_ended_grants,v_finite_grants
  from _mh_batch_candidates c;

  select coalesce((public.club_preview_madhouse_member_activation_invitations(v_org)->>'eligible_count')::integer,0)
    into v_invitation_eligible;
  if exists(select 1 from _mh_batch_candidates c
      join public.club_memberships m on m.id=c.membership_id and m.organisation_id=v_org
      where m.ends_at<greatest(c.current_membership_expiry,c.proposed_membership_expiry)
        or m.status<>'active') then
    raise exception 'Postflight membership validity did not persist exactly; transaction rolled back';
  end if;
  if exists(select 1 from _mh_batch_candidates c
      join public.club_membership_shared_contracts sc on sc.organisation_id=v_org and sc.membership_id=c.membership_id
      where sc.provider_reconciliation_state<>'reconciled'
        or sc.responsible_payer_customer_id is distinct from (c.latest_payment_evidence->>'customer_id')::uuid
        or sc.paid_through_date is null
        or sc.paid_through_date<(c.proposed_paid_through at time zone 'Europe/London')::date) then
    raise exception 'Postflight shared-contract coverage did not persist for its verified responsible payer; transaction rolled back';
  end if;
  if (select count(*) from _mh_batch_candidates c
      join public.club_provider_financial_transactions t on t.organisation_id=v_org
       and t.provider_type=c.provider_type and t.provider_account_key=c.provider_account_key
       and t.provider_transaction_reference=c.provider_transaction_reference
       and t.membership_id=c.membership_id and t.reconciliation_state='matched')<>45
     or (select count(*) from public.club_audit_events e where e.organisation_id=v_org
       and e.action='membership.historical_payment_reconciled'
       and e.target_type='membership' and e.metadata->>'batch_key'=v_batch_key)<>45 then
    raise exception 'Postflight payment links or audit evidence count is not 45; transaction rolled back';
  end if;

  insert into _mh_batch_result values
    ('Memberships restored',v_membership_updates,'Active contracts extended through the reviewed provisional paid-through boundary; never shortened.'),
    ('Existing provider payments associated',v_payment_links,'Existing GoCardless rows linked once to their unique membership; no new transaction rows.'),
    ('Shared contract paid-through records advanced',v_shared_coverage,'Only reconciled household contracts with the verified responsible payer.'),
    ('Access projections matching corrected validity',v_projection_rows,'Refreshed by the membership validity trigger; no PIN/QR issuance.'),
    ('Customer-only holders pending R12 account link',v_customer_only_memberships,'Membership holder identities retained; no account or credential created.'),
    ('Linked memberships missing gym_access grant',v_missing_linked_grants,'Reported only; grants were not inserted because their trigger can issue physical credentials.'),
    ('Existing open-ended gym_access grants preserved',v_open_ended_grants,'No open-ended grant was shortened or changed.'),
    ('Linked memberships with finite gym_access grants preserved',v_finite_grants,'No grant rows were updated; canonical membership end date drives projection refresh.'),
    ('Currently invitation-eligible recipients',v_invitation_eligible,'Current result from deployed protected invitation classifier.'),
    ('New billing arrangements or collection authority',0,'None created.'),
    ('Financial ledger entries inserted',0,'None inserted; no revenue double-counting.'),
    ('Credentials generated',0,'None generated.');
end;
$apply$;

select metric,row_count,detail from _mh_batch_result order by metric;
commit;
