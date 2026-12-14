-- Read-only Production preview. No rows are written or locked.
-- Provisional GoCardless estimates require one continuing monthly candidate,
-- at least three successful same-amount payments, regular intervals, and no
-- later unresolved failure. Each payment must also align within 7 days before
-- or 10 days after a monthly boundary anchored to membership starts_at. This is
-- a review heuristic, not an automatic contractual determination. Stripe
-- requires explicit membership evidence.
with
cfg as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id
), payments as (
  select t.organisation_id,t.provider_type,t.provider_account_key,t.provider_transaction_reference,
    t.customer_id,t.provider_customer_reference,t.provider_mandate_reference,
    t.provider_subscription_reference,t.payment_intent_reference,t.invoice_reference,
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
  select t.provider_type,t.provider_account_key,t.customer_id,t.amount_minor,
    max(case when (t.provider_type='gocardless' and t.provider_status in ('failed','charged_back','refunded','partially_refunded','late_failure_settled'))
          or (t.provider_type='stripe' and (t.event_kind in ('failed_attempt','refund','dispute') or t.provider_status in ('failed','canceled','refunded','partially_refunded','disputed')))
      then coalesce(t.charge_date::timestamp at time zone 'Europe/London',t.provider_created_at) end) latest_failure_or_reversal_at,
    max(case when (t.provider_type='gocardless' and t.provider_status='paid_out')
          or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded')
      then coalesce(t.charge_date::timestamp at time zone 'Europe/London',t.provider_created_at) end) latest_success_at
  from public.club_provider_financial_transactions t join cfg c using(organisation_id)
  where t.customer_id is not null and t.currency='GBP'
  group by t.provider_type,t.provider_account_key,t.customer_id,t.amount_minor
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
    p.payment_intent_reference,p.invoice_reference,p.amount_minor,p.currency,p.paid_at,p.provider_metadata,
    m.membership_id,m.status membership_status,m.starts_at,m.current_expiry,m.product_id,
    m.product_name,m.product_kind,m.product_billing,m.duration_days,m.is_lifetime,m.holder_count,
    m.customer_ids,m.user_ids,m.blocked,
    a.id arrangement_id,a.frequency arrangement_frequency,a.amount_minor arrangement_amount,
    r.review_state,r.person_identity_state,r.billing_evidence_state,r.billing_interval,r.verified_recurring_amount_minor,
    period.coverage_end_at as contractual_coverage_end_at,
    period.due_boundary as contractual_due_boundary,
    period.payment_offset_days as contractual_due_offset_days,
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
    pat.payment_count,pat.interval_count,pat.min_gap_days,pat.max_gap_days,pat.avg_gap_days,
    ps.latest_failure_or_reversal_at,ps.latest_success_at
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
    select count(*) payment_count,count(gap_days) interval_count,min(gap_days) min_gap_days,
      max(gap_days) max_gap_days,avg(gap_days::numeric) avg_gap_days
    from (
      select history.paid_at::date-lag(history.paid_at::date) over(order by history.paid_at,history.provider_transaction_reference) gap_days
      from payments history
      where history.provider_type=p.provider_type and history.provider_account_key=p.provider_account_key
        and history.customer_id=p.customer_id and history.amount_minor=p.amount_minor
        and history.currency=p.currency and history.paid_at>=m.starts_at and history.paid_at<=p.paid_at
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
            and not exists(select 1 from public.club_membership_billing_arrangements ax
              where ax.organisation_id=history.organisation_id and ax.membership_id=m.membership_id
                and ax.provider_type=history.provider_type and ax.provider_account_key=history.provider_account_key
                and ax.provider_customer_reference=history.provider_customer_reference
                and ((history.provider_type='gocardless' and ax.provider_subscription_reference=history.provider_mandate_reference)
                  or (history.provider_type='stripe' and ax.provider_subscription_reference=history.provider_subscription_reference)))
        )
    ) scoped_history
  ) pat on true
  left join lateral (
    select b.next_boundary as coverage_end_at,b.due_boundary,
      extract(epoch from (p.paid_at-b.due_boundary))/86400.0 as payment_offset_days
    from (
      select (extract(year from p.paid_at at time zone 'Europe/London')::integer
            -extract(year from m.starts_at at time zone 'Europe/London')::integer)*12
            +extract(month from p.paid_at at time zone 'Europe/London')::integer
            -extract(month from m.starts_at at time zone 'Europe/London')::integer as month_index
    ) ix
    cross join lateral generate_series(greatest(0,ix.month_index-1),ix.month_index+1) n(n_month)
    cross join lateral (
      select
        ((date_trunc('month',m.starts_at at time zone 'Europe/London')+(n.n_month||' months')::interval)::date
          + least(extract(day from m.starts_at at time zone 'Europe/London')::integer,
              extract(day from (date_trunc('month',m.starts_at at time zone 'Europe/London')
                +(n.n_month||' months')::interval+interval '1 month - 1 day'))::integer)-1
          + (m.starts_at at time zone 'Europe/London')::time) at time zone 'Europe/London' due_boundary,
        ((date_trunc('month',m.starts_at at time zone 'Europe/London')+((n.n_month+1)||' months')::interval)::date
          + least(extract(day from m.starts_at at time zone 'Europe/London')::integer,
              extract(day from (date_trunc('month',m.starts_at at time zone 'Europe/London')
                +((n.n_month+1)||' months')::interval+interval '1 month - 1 day'))::integer)-1
          + (m.starts_at at time zone 'Europe/London')::time) at time zone 'Europe/London' next_boundary
    ) b
    where coalesce(a.frequency,r.billing_interval,
        case when lower(m.product_billing) like '%month%' then 'monthly' end)='monthly'
      and p.paid_at between b.due_boundary-interval '7 days' and b.due_boundary+interval '10 days'
    order by abs(extract(epoch from (p.paid_at-b.due_boundary)))
    limit 1
  ) period on true
  left join payment_states ps on ps.provider_type=p.provider_type and ps.provider_account_key=p.provider_account_key
    and ps.customer_id=p.customer_id and ps.amount_minor=p.amount_minor
  where m.starts_at<=p.paid_at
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
           when lower(r.product_billing) like '%week%' then 'weekly'
           when lower(r.product_billing) like '%quarter%' then 'quarterly'
           when lower(r.product_billing) like '%annual%' or lower(r.product_billing) like '%year%' then 'annual' end) frequency,
    case
      when (case when cc.exact_reference_candidate_count>0 then cc.exact_reference_candidate_count else cc.candidate_count end)<>1
        then 'ambiguous: multiple temporal/product membership candidates'
      when r.membership_status in ('cancelled','ended','former','inactive') then 'excluded: cancelled or ended membership'
      when r.blocked or r.membership_status in ('paused','suspended','frozen') then 'manual review: suspension or freeze'
      when r.latest_failure_or_reversal_at>r.latest_success_at then 'manual review: unresolved later failure, refund or chargeback'
      when r.exact_provider_reference and not r.exact_ref_and_amount then 'manual review: exact provider reference conflicts with recorded amount'
      when r.exact_ref_and_amount then 'high: exact account/customer/mandate or subscription reference and contracted amount'
      when r.provider_type='gocardless' and r.product_kind='membership'
        and coalesce(r.arrangement_frequency,r.billing_interval,case when lower(r.product_billing) like '%month%' then 'monthly' end)='monthly'
        and r.payment_count>=3 and r.interval_count>=2
        and r.min_gap_days between 25 and 38 and r.max_gap_days between 25 and 38
        and r.contractual_coverage_end_at is not null
        then 'provisional: unique continuing monthly membership and consistent paid-out GoCardless pattern'
      when r.provider_type='stripe' and (
        r.review_state='reviewed' and r.person_identity_state='verified' and r.billing_evidence_state='verified'
        or r.provider_subscription_reference is not null or r.invoice_reference is not null
        or coalesce(r.provider_metadata->>'description','') ilike '%membership%'
      ) then 'reviewable: Stripe payment has membership-purpose evidence; verify amount and coverage'
      else 'manual review: customer identity alone or payment pattern does not establish membership purpose'
    end confidence
  from raw_candidates r join candidate_counts cc using(provider_type,provider_account_key,provider_transaction_reference)
), latest_by_membership as (
  select membership_id,max(paid_at) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_paid_at,
    max(paid_at) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_gc_paid_at,
    max(paid_at) latest_candidate_payment_at,
    max(contractual_coverage_end_at) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_coverage_end_at,
    max(contractual_coverage_end_at) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_coverage_end_at,
    max(frequency) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_frequency,
    max(frequency) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_frequency,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'high:%') high_confidence,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'provisional:%') provisional_confidence,
    max(confidence) filter(where selected_candidate and candidate_count=1 and confidence like 'reviewable:%') reviewable_confidence,
    max(latest_failure_or_reversal_at) latest_failure_or_reversal_at,
    max(latest_success_at) latest_success_at,
    jsonb_agg(jsonb_build_object('provider',provider_type,'account',provider_account_key,
      'reference',provider_transaction_reference,'customer_id',customer_id,'amount_minor',amount_minor,
      'paid_at',paid_at,'frequency',frequency,'candidate_count',candidate_count,'confidence',confidence,
      'selected_candidate',selected_candidate,'exact_provider_reference',exact_provider_reference,
      'contractual_coverage_end_at',contractual_coverage_end_at,
      'contractual_due_boundary',contractual_due_boundary,'contractual_due_offset_days',contractual_due_offset_days,
      'mandate_reference',provider_mandate_reference,'subscription_reference',provider_subscription_reference,
      'payment_intent_reference',payment_intent_reference,'invoice_reference',invoice_reference,
      'payment_count_same_amount',payment_count,'interval_count',interval_count,
      'min_gap_days',min_gap_days,'max_gap_days',max_gap_days)
      order by paid_at desc) evidence
  from classified group by membership_id
), entitlement_rows as (
  select g.membership_id,
    case when bool_or(g.ends_at is null) filter(where g.entitlement_key='gym_access') then null
         else max(g.ends_at) filter(where g.entitlement_key='gym_access') end current_entitlement_expiry,
    count(*) filter(where g.entitlement_key='gym_access') gym_access_grant_count
  from public.club_entitlement_grants g join cfg c using(organisation_id)
  where g.membership_id is not null group by g.membership_id
), membership_preview as (
  select m.*,l.high_paid_at,l.provisional_gc_paid_at,l.high_confidence,l.provisional_confidence,l.reviewable_confidence,
    l.latest_candidate_payment_at,l.latest_failure_or_reversal_at,l.latest_success_at,
    coalesce(l.high_frequency,l.provisional_frequency) accepted_frequency,l.evidence,
    e.current_entitlement_expiry,e.gym_access_grant_count,
    case when m.is_lifetime then null
      when m.current_expiry is null then null
      when m.status='active' and not m.blocked and l.high_paid_at is not null and l.high_frequency is not null
        and coalesce(l.latest_failure_or_reversal_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
        then l.high_coverage_end_at
      when m.status='active' and not m.blocked and l.provisional_gc_paid_at is not null and l.provisional_frequency is not null
        and coalesce(l.latest_failure_or_reversal_at,'-infinity'::timestamptz)<=coalesce(l.latest_success_at,'-infinity'::timestamptz)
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
), unmatched as (
  select p.provider_type,p.provider_account_key,count(*) payment_count,sum(p.amount_minor)::bigint amount_minor
  from payments p
  where not exists(select 1 from raw_candidates r where r.provider_type=p.provider_type
    and r.provider_account_key=p.provider_account_key and r.provider_transaction_reference=p.provider_transaction_reference)
  group by p.provider_type,p.provider_account_key
)
select
  'membership'::text as record_type,
  f.membership_id,f.product_id,f.product_name,f.product_kind,f.product_billing,f.duration_days,f.is_lifetime,
  f.status as membership_status,f.customer_ids as holder_customer_ids,f.user_ids as holder_user_ids,f.holder_count,
  f.starts_at,f.current_expiry as current_membership_expiry,
  f.latest_candidate_payment_at as latest_successful_candidate_payment_at,
  f.accepted_frequency,f.proposed_expiry as proposed_expiry_estimate,
  f.never_shorten_expiry as proposed_membership_expiry,f.current_entitlement_expiry,
  case when f.current_entitlement_expiry is null then null
       when f.proposed_expiry is null then f.current_entitlement_expiry
       else greatest(f.current_entitlement_expiry,f.proposed_expiry) end as proposed_entitlement_expiry,
  f.gym_access_grant_count,f.match_confidence,f.blocked as active_access_suspension,
  f.valid_before,f.valid_after,f.evidence as payment_match_evidence,
  case
    when f.is_lifetime then 'preserved: lifetime membership remains non-expiring'
    when f.status in ('cancelled','ended','former','inactive') then 'excluded: cancelled or ended; payment history does not reactivate'
    when f.status in ('paused','suspended','frozen') or f.blocked then 'manual review: freeze or access suspension'
    when f.latest_failure_or_reversal_at>f.latest_success_at then 'manual review: latest provider evidence includes unresolved failure/reversal'
    when f.high_paid_at is null and f.provisional_gc_paid_at is null then 'manual review: no accepted payment match'
    when f.proposed_expiry is null then 'manual review: no contractual period boundary matched'
    when f.proposed_expiry<=now() then 'matched payments do not establish current paid coverage'
    else 'preview only: verify arrears, retries, interruption, reversals and contract terms before any write'
  end as unresolved_exception
from membership_final f
union all
select
  'customer_payment_without_candidate'::text,
  null::uuid,null::uuid,null::text,null::text,null::text,null::integer,null::boolean,
  null::text,array[p.customer_id]::uuid[],null::uuid[],null::bigint,
  null::timestamptz,null::timestamptz,p.paid_at,null::text,
  null::timestamptz,null::timestamptz,null::timestamptz,null::timestamptz,null::bigint,
  'no candidate membership',false,false,false,
  jsonb_build_array(jsonb_build_object('provider_type',p.provider_type,'account',p.provider_account_key,
    'transaction_reference',p.provider_transaction_reference,'customer_id',p.customer_id,
    'customer_reference',p.provider_customer_reference,'mandate_reference',p.provider_mandate_reference,
    'subscription_reference',p.provider_subscription_reference,'payment_intent_reference',p.payment_intent_reference,
    'invoice_reference',p.invoice_reference,'amount_minor',p.amount_minor,'currency',p.currency,
    'paid_at',p.paid_at,'provider_status',p.provider_status)),
  'manual review: customer-linked payment has no holder membership candidate'
from payments p
where not exists(select 1 from raw_candidates r where r.provider_type=p.provider_type
  and r.provider_account_key=p.provider_account_key
  and r.provider_transaction_reference=p.provider_transaction_reference)
order by 1,4 nulls last,2 nulls last;
