-- Production diagnostic only. No personal or raw provider identifiers returned.
begin read only;

select t.provider_type,t.provider_account_key,t.provider_status,count(*) transaction_count,
  sum(t.amount_minor)::bigint amount_minor,
  count(a.id) filter(where a.reversed_at is null) active_allocations,
  count(a.id) filter(where a.reversed_at is not null) reversed_allocations
from public.club_provider_financial_transactions t
left join public.club_membership_legacy_payment_allocations a
  on a.organisation_id=t.organisation_id and a.provider_transaction_id=t.id
where t.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by t.provider_type,t.provider_account_key,t.provider_status
order by t.provider_type,t.provider_account_key,t.provider_status;

select t.provider_type,t.provider_account_key,t.provider_status,count(*) payment_count,
  sum(t.amount_minor)::bigint amount_minor,
  count(*) filter(where t.customer_id is null) missing_customer_identity,
  count(*) filter(where t.charge_date is null) missing_charge_date
from public.club_provider_financial_transactions t
left join public.club_membership_legacy_payment_allocations a
  on a.organisation_id=t.organisation_id and a.provider_transaction_id=t.id and a.reversed_at is null
where t.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and t.event_kind='payment' and a.id is null and not coalesce(t.r12_duplicate,false)
  and ((t.provider_type='stripe' and t.provider_status='succeeded')
    or (t.provider_type='gocardless' and t.provider_status='paid_out'))
group by t.provider_type,t.provider_account_key,t.provider_status
order by t.provider_type,t.provider_account_key;

select provider_type,provider_account_key,provider_status,event_kind,count(*) event_count,
  sum(amount_minor)::bigint amount_minor
from public.club_provider_financial_transactions
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and (provider_status in ('failed','cancelled','refunded','charged_back','disputed')
    or event_kind in ('refund','dispute','chargeback'))
group by provider_type,provider_account_key,provider_status,event_kind
order by provider_type,provider_account_key,provider_status;

select a.provider_type,a.payment_method_family,a.frequency,a.schedule_source,a.billing_anchor_day,
  count(distinct a.membership_id) arrangements,
  count(distinct a.membership_id) filter(where a.next_due_at<=now()) due_arrangements,
  count(distinct o.id) filter(where o.state in ('due','payment_pending','failed','retry_scheduled','grace','overdue')) open_obligations,
  count(distinct o.id) filter(where o.state='grace' and o.grace_expires_at>now()) active_grace,
  count(distinct o.id) filter(where o.state='overdue' or (o.state='grace' and o.grace_expires_at<=now())) expired_grace
from public.club_membership_billing_arrangements a
left join public.club_membership_billing_obligations o on o.organisation_id=a.organisation_id and o.arrangement_id=a.id
where a.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and a.state='active'
group by a.provider_type,a.payment_method_family,a.frequency,a.schedule_source,a.billing_anchor_day
order by a.provider_type,a.frequency,a.billing_anchor_day;

select o.state,o.payment_method_family,count(*) obligation_count,
  count(*) filter(where o.next_due_at<=now()) due_count,
  count(*) filter(where o.state='grace' and o.grace_expires_at<=now()) expired_grace_count
from public.club_membership_billing_obligations o
join public.club_membership_billing_arrangements a on a.id=o.arrangement_id and a.organisation_id=o.organisation_id
where o.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and a.state='active' and a.frequency='monthly'
  and a.payment_method_family in ('recurring_card','direct_debit')
  and not exists(select 1 from public.club_membership_billing_obligations prior
    where prior.organisation_id=o.organisation_id and prior.arrangement_id=o.arrangement_id
      and prior.state in ('paid','recovered') and prior.next_due_at<o.next_due_at)
group by o.state,o.payment_method_family order by o.state;

select m.status,
  count(*) filter(where m.status='active' and m.ends_at is not null and m.ends_at<=now() and p.access_allowed) active_past_end_with_access,
  count(*) filter(where m.status in ('expired','cancelled') and p.access_allowed) inactive_with_access,
  count(*) filter(where m.status='active' and p.valid_until is distinct from m.ends_at
    and coalesce(p.grace_state,'') not in ('grace','failed','payment_pending','retry_scheduled')) unexplained_validity_mismatch
from public.club_memberships m
left join public.club_member_access_projection p on p.organisation_id=m.organisation_id and p.membership_id=m.id
where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
group by m.status order by m.status;

select provider_type,provider_account_key,initial_scan_complete,page_cursor is not null has_resume_cursor,
  coalesce(lease_until>now(),false) lease_active,last_page_at,updated_at
from public.club_madhouse_reconciliation_worker_state
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
order by provider_type,provider_account_key;

commit;
