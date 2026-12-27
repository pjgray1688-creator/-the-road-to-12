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
      greatest(coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),
        coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
          left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
          where extension.organisation_id=o.organisation_id and extension.obligation_id=o.id and closure.extension_id is null),
          coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)))) as grace_expires_at,
      o.state,
      not coalesce(access_state.access_allowed,false) as access_suspended,
      case when prior.review_pending then 'review_required'
        when prior.paid and now()<greatest(coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),
          coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
            left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
            where extension.organisation_id=o.organisation_id and extension.obligation_id=o.id and closure.extension_id is null),
            coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)))) then 'within_grace'
        when prior.paid then 'grace_expired' else 'not_eligible' end as grace_category,
      case when prior.review_pending and access_state.access_allowed then 'payment evidence under review; access remains active'
        when prior.review_pending then 'payment evidence under review; access was not automatically changed'
        when access_state.access_allowed then 'access active'
        when o.state='overdue' then 'access suspended'
        else 'access not currently eligible' end as access_status
    from public.club_membership_billing_obligations o
    left join public.club_membership_billing_arrangements a on a.id=o.arrangement_id and a.organisation_id=o.organisation_id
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
      select projection.access_allowed and coalesce(projection.valid_from<=now(),true)
        and (projection.valid_until is null or projection.valid_until>now())
        and (p_location_id is null or projection.access_scope='organisation' or p_location_id=any(projection.location_ids)) as access_allowed
      from public.club_member_access_projection projection
      where projection.organisation_id=o.organisation_id and projection.customer_id=c.id
      order by projection.recalculated_at desc limit 1
    ) access_state on true
    left join lateral (
      select public.club_madhouse_has_verified_previous_period_payment(o.organisation_id,o.membership_id,o.arrangement_id,o.next_due_at) as paid,
        exists(select 1 from public.club_membership_legacy_payment_coverage_review review
          join public.club_provider_financial_transactions review_transaction on review_transaction.id=review.provider_transaction_id
            and review_transaction.organisation_id=review.organisation_id
          where review.organisation_id=o.organisation_id and review.review_state='open'
            and o.membership_id=any(review.candidate_membership_ids)
            and greatest(coalesce(review_transaction.charge_date::timestamp at time zone 'Europe/London','-infinity'::timestamptz),
              coalesce(review_transaction.provider_status_updated_at,review_transaction.provider_created_at,review_transaction.imported_at,'-infinity'::timestamptz))
              between o.next_due_at-interval '7 days' and now()+interval '7 days')
        or exists(select 1 from public.club_madhouse_legacy_due_evidence(now()) evidence
          where evidence.membership_id=o.membership_id and evidence.due_at between o.next_due_at-interval '1 day' and o.next_due_at+interval '1 day'
            and (evidence.provider_count<>1 or evidence.candidate_count<>1)) as review_pending
    ) prior on true
    where o.organisation_id=p_organisation_id and (o.arrangement_id is null or a.state='active') and o.frequency='monthly'
      and coalesce(a.payment_method_family,o.payment_method_family) in ('recurring_card','direct_debit','cash')
      and p.kind='membership' and p.billing='recurring' and not p.is_lifetime
      and coalesce(p.duration_days,0) not in (1,7) and m.acceptance_test is not true
      and o.state in ('due','payment_pending','failed','retry_scheduled','grace','overdue') and o.next_due_at<=now()
      and (p_location_id is null or coalesce(c.location_id,p_location_id)=p_location_id)
      and ((c.location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (c.location_id is not null and public.club_location_authorized(p_organisation_id,c.location_id)))
      and not exists(select 1 from public.club_membership_shared_contracts contract
        where contract.organisation_id=o.organisation_id and contract.membership_id=o.membership_id
          and contract.imported and contract.provider_reconciliation_state='pending')
    union all
    -- Legacy Club Manager collections have no R12 billing obligation. Build
    -- this read-only drill-down from verified allocation boundaries and a
    -- corroborating current failed/pending provider transaction. This keeps
    -- the category meaningful before the scheduled evaluator materializes its
    -- idempotent ledger row, and sends cross-provider ambiguity to review.
    select null::uuid as obligation_id,evidence.membership_id,c.id as customer_id,c.display_name,p.name as membership_type,
      l.name as venue_name,evidence.amount_minor,evidence.currency,evidence.due_at as next_due_at,
      grace.effective_expiry as grace_expires_at,
      case when evidence.provider_count<>1 or evidence.candidate_count<>1 then 'review_required'
        when evidence.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled','processing','requires_action','requires_confirmation') then 'payment_pending'
        when now()<grace.effective_expiry then 'grace' else 'overdue' end as state,
      not coalesce(access_state.access_allowed,false) as access_suspended,
      case when evidence.provider_count<>1 or evidence.candidate_count<>1 then 'review_required'
        when now()<grace.effective_expiry then 'within_grace' else 'grace_expired' end as grace_category,
      case when evidence.provider_count<>1 or evidence.candidate_count<>1 then 'Ambiguous payment evidence; access was not changed'
        when access_state.access_allowed then 'access active'
        when exists(select 1 from public.club_membership_payment_access_suspensions suspension
          where suspension.organisation_id=p_organisation_id and suspension.membership_id=evidence.membership_id and suspension.active) then 'access suspended'
        else 'access not currently eligible' end as access_status
    from public.club_madhouse_legacy_due_evidence(now()) evidence
    join public.club_memberships m on m.id=evidence.membership_id and m.organisation_id=p_organisation_id
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
    join public.club_customers c on c.id=evidence.customer_id and c.organisation_id=p_organisation_id and c.acceptance_test is not true
    left join public.club_locations l on l.id=coalesce(c.preferred_location_id,(select staff.preferred_location_id from public.club_members staff
      where staff.organisation_id=c.organisation_id and staff.user_id=c.user_id limit 1)) and l.organisation_id=p_organisation_id
    left join lateral (
      select projection.access_allowed and coalesce(projection.valid_from<=now(),true)
        and (projection.valid_until is null or projection.valid_until>now())
        and (p_location_id is null or projection.access_scope='organisation' or p_location_id=any(projection.location_ids)) as access_allowed
      from public.club_member_access_projection projection
      where projection.organisation_id=p_organisation_id and projection.customer_id=c.id
      order by projection.recalculated_at desc limit 1
    ) access_state on true
    cross join lateral (select greatest(public.club_membership_grace_expires_at(p_organisation_id,evidence.payment_method_family,evidence.due_at),
      coalesce((select max(extension.new_grace_expires_at) from public.club_membership_payment_grace_extensions extension
        join public.club_membership_billing_obligations legacy_obligation on legacy_obligation.id=extension.obligation_id
          and legacy_obligation.organisation_id=extension.organisation_id and legacy_obligation.membership_id=evidence.membership_id
          and legacy_obligation.arrangement_id is null and legacy_obligation.next_due_at=evidence.due_at
        left join public.club_membership_payment_grace_extension_closures closure on closure.extension_id=extension.id
        where extension.organisation_id=p_organisation_id and closure.extension_id is null),
        public.club_membership_grace_expires_at(p_organisation_id,evidence.payment_method_family,evidence.due_at))) as effective_expiry) grace
    where p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and m.acceptance_test is not true
      and p.kind='membership' and p.billing='recurring' and not p.is_lifetime and coalesce(p.duration_days,0) not in (1,7)
      and not exists(select 1 from public.club_membership_billing_obligations materialized
        where materialized.organisation_id=p_organisation_id and materialized.membership_id=evidence.membership_id
          and materialized.arrangement_id is null and materialized.next_due_at=evidence.due_at)
      and (p_location_id is null or coalesce(c.preferred_location_id,l.id,p_location_id)=p_location_id)
      and ((l.id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (l.id is not null and public.club_location_authorized(p_organisation_id,l.id)))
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
