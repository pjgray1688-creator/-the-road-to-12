begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_legacy_payment_allocations') is null
    or to_regclass('public.club_membership_join_requests') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_memberships') is null then
    raise exception 'Madhouse operational dashboard prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_get_madhouse_open_arrears(p_organisation_id uuid,p_location_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then
    raise exception 'Open arrears view is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym') then
    raise exception 'This arrears view is limited to Madhouse Gym' using errcode='42501';
  end if;
  if p_location_id is not null and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.next_due_at,rows.display_name),'[]'::jsonb) into result
  from (
    select o.id as obligation_id,o.membership_id,c.id as customer_id,c.display_name,p.name as membership_type,
      l.name as venue_name,o.amount_minor,o.currency,o.next_due_at,
      coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)) as grace_expires_at,
      o.state,
      exists(select 1 from public.club_membership_payment_access_suspensions suspension
        where suspension.organisation_id=o.organisation_id and suspension.obligation_id=o.id and suspension.active) as access_suspended,
      case when prior.review_pending and not prior.paid then 'review_required'
        when prior.paid and now()<coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)) then 'within_grace'
        when prior.paid then 'grace_expired' else 'not_eligible' end as grace_category,
      case when exists(select 1 from public.club_membership_payment_access_suspensions suspension
        where suspension.organisation_id=o.organisation_id and suspension.obligation_id=o.id and suspension.active) then 'suspended'
        when prior.review_pending and not prior.paid then 'Payment evidence under review; access was not changed by this evaluation'
        when prior.paid and now()<coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)) then 'access active during grace'
        else 'access suspended or not eligible' end as access_status
    from public.club_membership_billing_obligations o
    join public.club_membership_billing_arrangements a on a.id=o.arrangement_id and a.organisation_id=o.organisation_id
    join public.club_memberships m on m.id=o.membership_id and m.organisation_id=o.organisation_id
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
    left join lateral (
      select customer.id,customer.display_name,coalesce(customer.preferred_location_id,staff.preferred_location_id) as location_id
      from public.club_customers customer
      left join public.club_members staff on staff.organisation_id=customer.organisation_id and staff.user_id=customer.user_id
      where customer.organisation_id=o.organisation_id and customer.acceptance_test is not true
        and (customer.id=o.customer_id or customer.user_id=o.user_id)
      order by (customer.id=o.customer_id) desc limit 1
    ) c on true
    left join public.club_locations l on l.id=c.location_id and l.organisation_id=o.organisation_id
    left join lateral (
      select public.club_madhouse_has_verified_previous_period_payment(o.organisation_id,o.membership_id,o.arrangement_id,o.next_due_at) as paid,
        exists(select 1 from public.club_membership_legacy_payment_coverage_review review
          where review.organisation_id=o.organisation_id and review.review_state='open'
            and o.membership_id=any(review.candidate_membership_ids)) as review_pending
    ) prior on true
    where o.organisation_id=p_organisation_id and a.state='active' and o.frequency='monthly'
      and a.payment_method_family in ('recurring_card','direct_debit') and p.billing='recurring'
      and coalesce(p.duration_days,0) not in (1,7) and m.acceptance_test is not true
      and o.state in ('due','payment_pending','failed','retry_scheduled','grace','overdue') and o.next_due_at<=now()
      and (p_location_id is null or coalesce(c.location_id,p_location_id)=p_location_id)
      and ((c.location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (c.location_id is not null and public.club_location_authorized(p_organisation_id,c.location_id)))
      and not exists(select 1 from public.club_membership_shared_contracts contract
        where contract.organisation_id=o.organisation_id and contract.membership_id=o.membership_id
          and contract.imported and contract.provider_reconciliation_state='pending')
  ) rows;
  return result;
end $$;
revoke all on function public.club_get_madhouse_open_arrears(uuid,uuid) from public,anon;
grant execute on function public.club_get_madhouse_open_arrears(uuid,uuid) to authenticated;

-- Keep acceptance activity out of the existing finance drill-down as well as
-- the homepage count. Fail closed if its reviewed query shape has changed.
do $test_account_filters$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_management_list_orders_secure(uuid,text,text,uuid,integer)'::regprocedure) into definition;
  needle:='where o.organisation_id=p_organisation_id and (p_location_id is null or o.location_id=p_location_id)';
  replacement:='where o.organisation_id=p_organisation_id and c.acceptance_test is not true and (p_location_id is null or o.location_id=p_location_id)';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Secure order query changed; refusing to alter acceptance filtering'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
  select pg_get_functiondef('public.club_list_price_match_requests(uuid,text)'::regprocedure) into definition;
  needle:='where r.organisation_id=p_organisation_id and (p_status=';
  replacement:='where r.organisation_id=p_organisation_id and not exists(select 1 from public.club_customers test_customer where test_customer.organisation_id=r.organisation_id and test_customer.user_id=r.user_id and test_customer.acceptance_test) and (p_status=';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Price-check query changed; refusing to alter acceptance filtering'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$test_account_filters$;

commit;
