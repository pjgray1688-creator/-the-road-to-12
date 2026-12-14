-- Read-only review of successful customer-linked payments associated with
-- historical memberships that do not carry gym_access. This query reports
-- existing status and product mapping only; it never reactivates records.
with cfg as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id
), payments as (
  select t.organisation_id,t.provider_type,t.provider_account_key,t.provider_transaction_reference,
    t.customer_id,t.amount_minor,t.currency,
    case when t.provider_type='gocardless' then t.charge_date::timestamp at time zone 'Europe/London'
      else t.provider_created_at end paid_at
  from public.club_provider_financial_transactions t join cfg c using(organisation_id)
  where t.customer_id is not null and t.currency='GBP'
    and ((t.provider_type='gocardless' and t.provider_status='paid_out' and t.charge_date is not null)
      or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded'
        and not coalesce(t.r12_duplicate,false) and t.provider_created_at is not null
        and not exists(select 1 from public.club_provider_financial_transactions x
          where x.organisation_id=t.organisation_id and x.provider_type='stripe'
            and x.provider_account_key=t.provider_account_key and x.payment_intent_reference=t.payment_intent_reference
            and t.payment_intent_reference is not null and x.event_kind in ('refund','dispute'))))
), historical_matches as (
  select p.provider_type,p.provider_account_key,p.provider_transaction_reference,p.customer_id,
    p.amount_minor,p.paid_at,c.display_name,c.email,c.user_id,m.id membership_id,m.status membership_status,
    m.starts_at,m.ends_at,pd.id product_id,pd.name product_name,pd.kind product_kind,pd.billing product_billing,
    pd.sellable product_sellable,pd.archived_at product_archived_at,
    coalesce((select array_agg(distinct pe.entitlement_key order by pe.entitlement_key)
      from public.club_product_entitlements pe where pe.organisation_id=pd.organisation_id and pe.product_id=pd.id),'{}'::text[]) entitlement_keys,
    (select count(*) from public.club_membership_holders hx where hx.organisation_id=m.organisation_id
      and hx.membership_id=m.id) holder_row_count,
    (select count(distinct active_m.id)
      from public.club_membership_holders ah
      join public.club_memberships active_m on active_m.id=ah.membership_id and active_m.organisation_id=ah.organisation_id
      join public.club_product_entitlements active_pe on active_pe.organisation_id=active_m.organisation_id
        and active_pe.product_id=active_m.product_id and active_pe.entitlement_key='gym_access'
      where ah.organisation_id=p.organisation_id and active_m.id<>m.id
        and active_m.status='active' and (active_m.ends_at is null or active_m.ends_at>now())
        and (ah.customer_id=c.id or (c.user_id is not null and ah.user_id=c.user_id))) other_gym_access_membership_count
  from payments p
  join public.club_customers c on c.id=p.customer_id and c.organisation_id=p.organisation_id
  join public.club_membership_holders h on h.organisation_id=p.organisation_id
    and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
  join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  join public.club_products pd on pd.id=m.product_id and pd.organisation_id=m.organisation_id
  where not exists(select 1 from public.club_product_entitlements pe
    where pe.organisation_id=pd.organisation_id and pe.product_id=pd.id and pe.entitlement_key='gym_access')
)
select provider_type,provider_account_key,customer_id,display_name,email,user_id,
  membership_id,membership_status,starts_at,ends_at current_membership_expiry,
  product_id,product_name,product_kind,product_billing,product_sellable,product_archived_at,
  entitlement_keys,holder_row_count,other_gym_access_membership_count,count(distinct provider_transaction_reference) successful_payment_count,
  sum(amount_minor)::bigint successful_amount_minor,min(paid_at) first_payment_at,max(paid_at) latest_payment_at,
  jsonb_agg(jsonb_build_object('reference',provider_transaction_reference,'amount_minor',amount_minor,'paid_at',paid_at)
    order by paid_at desc) payment_evidence,
  case when membership_status in ('cancelled','ended','former','inactive') then 'do not reactivate: membership ended'
       when ends_at is not null and ends_at<=now() then 'historical product with expired membership; requires manual contractual evidence'
       when other_gym_access_membership_count>0 then 'customer also has a gym-access membership; this historical product does not establish that membership validity'
       when not product_sellable or product_archived_at is not null then 'historical product is not currently sellable; do not infer present access'
       else 'no gym_access entitlement; inspect product mapping and contract before any change' end review_outcome
from historical_matches
 group by provider_type,provider_account_key,customer_id,display_name,email,user_id,membership_id,membership_status,
  starts_at,ends_at,product_id,product_name,product_kind,product_billing,product_sellable,product_archived_at,
  entitlement_keys,holder_row_count,other_gym_access_membership_count
order by latest_payment_at desc,product_name,display_name,membership_id;
