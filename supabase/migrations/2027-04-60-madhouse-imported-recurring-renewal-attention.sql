-- Surface imported Madhouse recurring memberships whose renewal coverage or
-- collection arrangement is missing. This migration never creates payments,
-- obligations, provider arrangements, or contractual coverage.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_memberships') is null
    or to_regclass('public.club_products') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_membership_shared_contracts') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_legacy_payment_allocations') is null
    or to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_member_access_projection') is null
    or to_regprocedure('public.club_get_madhouse_open_arrears(uuid,uuid)') is null
    or to_regprocedure('public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz)') is null
    or to_regprocedure('public.club_membership_grace_expires_at(uuid,text,timestamptz)') is null
    or to_regprocedure('public.club_refresh_customer_access_projection(uuid,uuid)') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Madhouse renewal attention prerequisites are missing';
  end if;
  if exists(select 1 from (values
      ('club_memberships','product_id'),('club_memberships','status'),('club_memberships','starts_at'),
      ('club_memberships','ends_at'),('club_memberships','ended_at'),('club_memberships','end_requested_at'),
      ('club_memberships','acceptance_test'),('club_products','name'),('club_products','kind'),
      ('club_products','billing'),('club_products','is_lifetime'),('club_products','duration_days'),('club_products','price_minor'),
      ('club_membership_shared_contracts','paid_through_date'),
      ('club_membership_shared_contracts','responsible_payer_customer_id'),
      ('club_membership_shared_contracts','agreed_amount_minor'),('club_membership_shared_contracts','currency'),
      ('club_customers','id'),('club_customers','user_id'),('club_customers','display_name'),
      ('club_customers','acceptance_test'),('club_customers','preferred_location_id'),
      ('club_membership_holders','id'),('club_membership_holders','user_id'),('club_membership_holders','customer_id'),
      ('club_members','user_id'),('club_members','preferred_location_id'),
      ('club_membership_billing_arrangements','membership_id'),('club_membership_billing_arrangements','state'),
      ('club_membership_billing_arrangements','updated_at'),
      ('club_membership_billing_obligations','membership_id'),('club_membership_billing_obligations','next_due_at'),
      ('club_membership_billing_obligations','state'),
      ('club_membership_legacy_payment_allocations','id'),('club_membership_legacy_payment_allocations','provider_transaction_id'),
      ('club_membership_legacy_payment_allocations','coverage_end_at'),('club_membership_legacy_payment_allocations','amount_minor'),
      ('club_membership_legacy_payment_allocations','currency'),('club_membership_legacy_payment_allocations','allocated_at'),
      ('club_membership_legacy_payment_allocations','reversed_at'),
      ('club_provider_financial_transactions','id'),('club_provider_financial_transactions','membership_id'),
      ('club_provider_financial_transactions','arrangement_id'),('club_provider_financial_transactions','customer_id'),('club_provider_financial_transactions','provider_type'),
      ('club_provider_financial_transactions','provider_account_key'),('club_provider_financial_transactions','provider_status'),
      ('club_provider_financial_transactions','provider_transaction_reference'),('club_provider_financial_transactions','event_kind'),
      ('club_provider_financial_transactions','amount_minor'),('club_provider_financial_transactions','currency'),
      ('club_provider_financial_transactions','charge_date'),('club_provider_financial_transactions','provider_created_at'),
      ('club_provider_financial_transactions','provider_status_updated_at'),('club_provider_financial_transactions','imported_at'),
      ('club_provider_financial_transactions','r12_duplicate'),
      ('club_member_access_projection','organisation_id'),('club_member_access_projection','customer_id'),('club_member_access_projection','access_allowed'),
      ('club_member_access_projection','valid_from'),('club_member_access_projection','valid_until'),
      ('club_member_access_projection','recalculated_at'),('club_locations','id'),('club_locations','organisation_id'),('club_locations','name')
    ) required(table_name,column_name)
    where not exists(select 1 from information_schema.columns c
      where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
    raise exception 'Madhouse renewal attention schema does not match the production contract';
  end if;
end;
$preflight$;

create or replace function public.club_madhouse_imported_renewal_attention_state(
  p_due_at timestamptz,p_as_of timestamptz,p_previous_period_verified boolean,
  p_provider_status text,p_provider_match_count integer
) returns text language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare grace_until timestamptz;
begin
  if coalesce(p_provider_match_count,0)>1 then return 'payment_verification_required'; end if;
  if p_provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed',
      'resubmission_requested','retry_scheduled','processing','requires_action','requires_payment_method','requires_confirmation') then
    return 'payment_pending';
  end if;
  if p_provider_status in ('paid_out','succeeded') then return 'payment_verification_required'; end if;
  if p_due_at is null then return 'payment_verification_required'; end if;
  if p_provider_status in ('failed','payment_failed') then return 'payment_overdue'; end if;
  if coalesce(p_previous_period_verified,false) then
    grace_until:=public.club_membership_grace_expires_at(
      'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,'direct_debit',p_due_at);
    if p_due_at<=p_as_of then
      if p_as_of<grace_until then return 'within_grace'; end if;
      return 'grace_expired';
    end if;
  end if;
  if p_due_at>p_as_of then return 'payment_setup_required'; end if;
  return 'payment_verification_required';
end $$;
alter function public.club_madhouse_imported_renewal_attention_state(timestamptz,timestamptz,boolean,text,integer) owner to postgres;
revoke all on function public.club_madhouse_imported_renewal_attention_state(timestamptz,timestamptz,boolean,text,integer) from public,anon,authenticated;

create or replace function public.club_list_madhouse_membership_payment_attention(
  p_organisation_id uuid,p_location_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare existing_rows jsonb; result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then
    raise exception 'Membership payment attention is not permitted' using errcode='42501';
  end if;
  if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
    raise exception 'Membership payment attention is limited to Madhouse Gym' using errcode='42501';
  end if;
  if p_location_id is not null and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;

  existing_rows:=coalesce(public.club_get_madhouse_open_arrears(p_organisation_id,p_location_id),'[]'::jsonb);
  with represented as (
    select distinct nullif(item.value->>'membership_id','')::uuid as membership_id
    from jsonb_array_elements(existing_rows) item(value)
    where nullif(item.value->>'membership_id','') is not null
  ), uncovered as (
    select membership.id as membership_id,membership.ends_at,
      coalesce(case when household.paid_through_date is not null
        then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,
        membership.ends_at) as coverage_due_at,
      membership.product_id,product.name as product_name,
      household.responsible_payer_customer_id,
      payer.id as customer_id,payer.display_name,
      coalesce(payer.preferred_location_id,staff.preferred_location_id) as location_id,
      product.price_minor,
      selected_arrangement.id as arrangement_id,
      latest.amount_minor as verified_amount_minor,
      latest.currency as verified_currency,
      latest.provider_type as verified_provider_type,
      latest.coverage_end_at as verified_coverage_end_at,
      latest.provider_transaction_reference as verified_provider_reference,
      coalesce(holders.holder_names,'[]'::jsonb) as covered_members,
      coalesce(holders.holder_count,0) as holder_count,
      case when coverage.access_allowed then true else false end as projection_access_allowed,
      case when latest.coverage_end_at is not null
        and public.club_madhouse_has_verified_previous_period_payment(
          p_organisation_id,membership.id,selected_arrangement.id,
          coalesce(case when household.paid_through_date is not null
            then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at))
        then true else false end as previous_period_verified,
      current_payment.provider_status as current_provider_status,
      current_payment.provider_transaction_reference as current_provider_reference,
      current_payment.amount_minor as current_provider_amount_minor,
      current_payment.currency as current_provider_currency,
      current_payment.match_count as current_provider_match_count
    from public.club_memberships membership
    join public.club_products product on product.id=membership.product_id
      and product.organisation_id=membership.organisation_id
    left join public.club_membership_shared_contracts household on household.membership_id=membership.id
      and household.organisation_id=membership.organisation_id
    left join lateral (
    select coalesce(household.responsible_payer_customer_id,person.id,holder.customer_id) as customer_id
      from public.club_membership_holders holder
    left join public.club_customers person on person.organisation_id=holder.organisation_id
      and (person.id=holder.customer_id or (person.user_id is not null and person.user_id=holder.user_id))
      where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id
    order by (person.id=household.responsible_payer_customer_id) desc nulls last,holder.id
      limit 1
    ) chosen_payer on true
    left join public.club_customers payer on payer.organisation_id=membership.organisation_id
      and payer.id=coalesce(household.responsible_payer_customer_id,chosen_payer.customer_id)
    left join public.club_members staff on staff.organisation_id=payer.organisation_id and staff.user_id=payer.user_id
    left join lateral (
      select arrangement.id
      from public.club_membership_billing_arrangements arrangement
      where arrangement.organisation_id=membership.organisation_id and arrangement.membership_id=membership.id
      order by (arrangement.state='active') desc,arrangement.updated_at desc,arrangement.id desc limit 1
    ) selected_arrangement on true
    left join lateral (
      select jsonb_agg(jsonb_build_object('customer_id',person.id,'display_name',person.display_name)
        order by person.display_name,person.id) as holder_names,count(distinct person.id)::integer as holder_count
      from public.club_membership_holders holder
      join public.club_customers person on person.organisation_id=holder.organisation_id
        and (person.id=holder.customer_id or (person.user_id is not null and person.user_id=holder.user_id))
      where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id
    ) holders on true
    left join lateral (
      select allocation.amount_minor,allocation.currency,allocation.coverage_end_at,
        transaction.provider_type,transaction.provider_transaction_reference
      from public.club_membership_legacy_payment_allocations allocation
      join public.club_provider_financial_transactions transaction on transaction.id=allocation.provider_transaction_id
        and transaction.organisation_id=allocation.organisation_id
      where allocation.organisation_id=membership.organisation_id and allocation.membership_id=membership.id
        and allocation.reversed_at is null and not coalesce(transaction.r12_duplicate,false)
        and ((transaction.provider_type='stripe' and transaction.event_kind='payment' and transaction.provider_status='succeeded')
          or (transaction.provider_type='gocardless' and transaction.provider_status='paid_out'
            and transaction.provider_transaction_reference like 'PM%' and transaction.amount_minor>0))
      order by allocation.coverage_end_at desc,allocation.allocated_at desc,allocation.id desc limit 1
    ) latest on true
    left join lateral (
      select case when count(holder.id)=0 then coalesce((
          select projection.access_allowed and coalesce(projection.valid_from<=now(),true)
            and (projection.valid_until is null or projection.valid_until>now())
          from public.club_member_access_projection projection
          where projection.organisation_id=membership.organisation_id and projection.customer_id=payer.id
          order by projection.recalculated_at desc limit 1),false)
        else bool_and(coalesce(holder_projection.access_allowed,false)) end as access_allowed
      from public.club_membership_holders holder
      join public.club_customers person on person.organisation_id=holder.organisation_id
        and (person.id=holder.customer_id or (person.user_id is not null and person.user_id=holder.user_id))
      left join lateral (
        select projection.access_allowed and coalesce(projection.valid_from<=now(),true)
          and (projection.valid_until is null or projection.valid_until>now()) as access_allowed
        from public.club_member_access_projection projection
        where projection.organisation_id=person.organisation_id and projection.customer_id=person.id
        order by projection.recalculated_at desc limit 1
      ) holder_projection on true
      where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id
    ) coverage on true
    left join lateral (
      select transaction.provider_status,transaction.provider_transaction_reference,transaction.amount_minor,transaction.currency,
        count(*) over()::integer as match_count
      from public.club_provider_financial_transactions transaction
      where transaction.organisation_id=membership.organisation_id
        and (transaction.membership_id=membership.id or transaction.arrangement_id=selected_arrangement.id)
        and (transaction.customer_id=payer.id or (transaction.customer_id is null and transaction.arrangement_id=selected_arrangement.id))
        and transaction.event_kind='payment'
        and not coalesce(transaction.r12_duplicate,false)
        and ((transaction.provider_type='gocardless' and transaction.provider_account_key in ('carlton','rotherham'))
          or (transaction.provider_type='stripe' and transaction.provider_account_key in ('madhouse_franchise','madhouse_products_services')))
        and transaction.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed',
          'resubmission_requested','retry_scheduled','processing','requires_action','requires_payment_method','requires_confirmation',
          'failed','payment_failed','paid_out','succeeded')
        and not exists(select 1 from public.club_membership_legacy_payment_allocations allocated
          where allocated.organisation_id=transaction.organisation_id
            and allocated.provider_transaction_id=transaction.id and allocated.reversed_at is null)
        and transaction.amount_minor=coalesce(household.agreed_amount_minor,latest.amount_minor,product.price_minor)
        and transaction.currency=coalesce(household.currency,latest.currency,'GBP')
        and (coalesce(case when household.paid_through_date is not null
            then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at) is null
          or coalesce(transaction.charge_date::timestamp at time zone 'Europe/London',transaction.provider_status_updated_at,
            transaction.provider_created_at,transaction.imported_at) between
            coalesce(case when household.paid_through_date is not null
              then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at)-interval '7 days'
            and coalesce(case when household.paid_through_date is not null
              then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at)+interval '30 days')
      order by transaction.provider_status_updated_at desc nulls last,transaction.provider_created_at desc nulls last,transaction.id desc
      limit 1
    ) current_payment on true
    where membership.organisation_id=p_organisation_id and membership.status='active'
      and membership.ended_at is null and membership.end_requested_at is null and membership.starts_at<=now()
      and membership.acceptance_test is not true and (payer.acceptance_test is not true or payer.id is null)
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
      and coalesce(product.duration_days,0) not in (1,7)
      and (coalesce(case when household.paid_through_date is not null
        then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at) is null
        or coalesce(case when household.paid_through_date is not null
          then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at)<=now()
        or not exists(select 1 from public.club_membership_billing_arrangements arrangement
          where arrangement.organisation_id=membership.organisation_id and arrangement.membership_id=membership.id
            and arrangement.state='active'))
      and not exists(select 1 from represented where represented.membership_id=membership.id)
      and (p_location_id is null or coalesce(payer.preferred_location_id,staff.preferred_location_id)=p_location_id
        or coalesce(payer.preferred_location_id,staff.preferred_location_id) is null
        or exists(select 1 from public.club_membership_holders holder
          join public.club_customers covered on covered.organisation_id=holder.organisation_id
            and (covered.id=holder.customer_id or (covered.user_id is not null and covered.user_id=holder.user_id))
          where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id
            and covered.preferred_location_id=p_location_id))
      and ((coalesce(payer.preferred_location_id,staff.preferred_location_id) is null
          and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (coalesce(payer.preferred_location_id,staff.preferred_location_id) is not null
          and public.club_location_authorized(p_organisation_id,coalesce(payer.preferred_location_id,staff.preferred_location_id)))
        or (p_location_id is not null and public.club_location_authorized(p_organisation_id,p_location_id)))
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'obligation_id',null,'membership_id',uncovered.membership_id,'customer_id',uncovered.customer_id,
      'display_name',coalesce(uncovered.display_name,'Member record'),'product_name',uncovered.product_name,
      'venue_name',location.name,'amount_minor',coalesce(uncovered.current_provider_amount_minor,
        case when uncovered.previous_period_verified then uncovered.verified_amount_minor end,
        (select shared.agreed_amount_minor from public.club_membership_shared_contracts shared
          where shared.organisation_id=p_organisation_id and shared.membership_id=uncovered.membership_id)),
      'currency',coalesce(uncovered.current_provider_currency,uncovered.verified_currency,'GBP'),'next_due_at',uncovered.coverage_due_at,
      'grace_expires_at',case when uncovered.previous_period_verified
        then public.club_membership_grace_expires_at(p_organisation_id,
          case when uncovered.verified_provider_type='stripe' then 'recurring_card' else 'direct_debit' end,
          uncovered.coverage_due_at) else null end,
      'state',public.club_madhouse_imported_renewal_attention_state(uncovered.coverage_due_at,now(),
        uncovered.previous_period_verified,uncovered.current_provider_status,uncovered.current_provider_match_count),
      'grace_category',case
        when uncovered.current_provider_match_count>1 then 'review_required'
        when uncovered.previous_period_verified and uncovered.coverage_due_at<=now()
          and now()<public.club_membership_grace_expires_at(p_organisation_id,
            case when uncovered.verified_provider_type='stripe' then 'recurring_card' else 'direct_debit' end,uncovered.coverage_due_at) then 'within_grace'
        when uncovered.previous_period_verified and uncovered.coverage_due_at<=now() then 'grace_expired'
        else 'review_required' end,
      'access_suspended',not coalesce(uncovered.projection_access_allowed,false),
      'access_status',case
        when uncovered.previous_period_verified and now()<public.club_membership_grace_expires_at(p_organisation_id,
          case when uncovered.verified_provider_type='stripe' then 'recurring_card' else 'direct_debit' end,uncovered.coverage_due_at)
          and uncovered.projection_access_allowed then 'access retained during verified seven-day grace'
        when uncovered.previous_period_verified and now()<public.club_membership_grace_expires_at(p_organisation_id,
          case when uncovered.verified_provider_type='stripe' then 'recurring_card' else 'direct_debit' end,uncovered.coverage_due_at)
          then 'verified grace; access projection needs refresh'
        when uncovered.projection_access_allowed then 'access active; renewal arrangement needs review'
        when uncovered.previous_period_verified then 'grace expired; access not active'
        else 'payment verification required; no access change made' end,
      'attention_kind',case when uncovered.coverage_due_at is null or uncovered.coverage_due_at<=now()
        then 'expired_coverage' else 'missing_recurring_arrangement' end,
      'review_reason',case
        when uncovered.current_provider_match_count>1 then 'Multiple provider records match the current renewal; staff reconciliation is required.'
        when uncovered.current_provider_status in ('paid_out','succeeded') then 'A provider payment is present but has no verified membership allocation.'
        when uncovered.current_provider_status in ('failed','payment_failed') then 'The provider reports a failed renewal; verify the mandate and next safe action.'
        when uncovered.current_provider_status is not null then 'A provider renewal is processing; verify settlement before taking another payment.'
        when uncovered.previous_period_verified then 'The previous period is verified, but no active recurring collection arrangement is recorded.'
        else 'No verified payment allocation or active recurring arrangement is recorded.' end,
      'verified_provider_reference',uncovered.verified_provider_reference,
      'current_provider_reference',uncovered.current_provider_reference,
      'current_provider_status',uncovered.current_provider_status,
      'covered_members',uncovered.covered_members,'holder_count',uncovered.holder_count
    ) order by uncovered.coverage_due_at nulls first,uncovered.display_name),'[]'::jsonb)
  into result
  from uncovered
  left join public.club_locations location on location.id=uncovered.location_id and location.organisation_id=p_organisation_id;

  select coalesce(jsonb_agg(item.value order by (item.value->>'next_due_at')::timestamptz nulls first,
    item.value->>'display_name'),'[]'::jsonb) into result
  from (
    select value from jsonb_array_elements(existing_rows) existing(value)
    union all
    select value from jsonb_array_elements(result) missing(value)
  ) item;
  return result;
end $$;
alter function public.club_list_madhouse_membership_payment_attention(uuid,uuid) owner to postgres;
revoke all on function public.club_list_madhouse_membership_payment_attention(uuid,uuid) from public,anon;
grant execute on function public.club_list_madhouse_membership_payment_attention(uuid,uuid) to authenticated;

-- An imported allocation can authorize only the existing, bounded grace
-- period. A paid-through edit or an unallocated provider transaction cannot.
do $access_projection_patch$
declare definition text; anchor text; insertion text;
begin
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure)
    into definition;
  anchor:='if selected.source=''active_staff'' then';
  insertion:=$q$if p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and selected.id is not null and not coalesce(grace_eligible,false)
    and not exists(select 1 from public.club_membership_billing_obligations current_obligation
      where current_obligation.organisation_id=p_organisation_id and current_obligation.membership_id=selected.id
        and current_obligation.state in ('due','payment_pending','failed','retry_scheduled','grace','overdue'))
    and exists(select 1 from public.club_memberships imported_membership
      left join public.club_membership_shared_contracts household on household.membership_id=imported_membership.id
        and household.organisation_id=imported_membership.organisation_id
      join public.club_products imported_product on imported_product.id=imported_membership.product_id
        and imported_product.organisation_id=imported_membership.organisation_id
      where imported_membership.id=selected.id and imported_membership.organisation_id=p_organisation_id
        and imported_membership.status='active' and imported_membership.ended_at is null
        and imported_membership.end_requested_at is null and imported_membership.starts_at<=now()
        and imported_membership.acceptance_test is not true
        and imported_product.kind='membership' and imported_product.billing='recurring'
        and not imported_product.is_lifetime and coalesce(imported_product.duration_days,0) not in (1,7)
        and coalesce(case when household.paid_through_date is not null
          then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,imported_membership.ends_at)<=now()
        and public.club_madhouse_has_verified_previous_period_payment(p_organisation_id,imported_membership.id,null,
          coalesce(case when household.paid_through_date is not null
            then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,imported_membership.ends_at))) then
    grace_until:=public.club_membership_grace_expires_at(p_organisation_id,
      coalesce((select case when transaction.provider_type='stripe' then 'recurring_card' else 'direct_debit' end
        from public.club_membership_legacy_payment_allocations allocation
        join public.club_provider_financial_transactions transaction on transaction.id=allocation.provider_transaction_id
          and transaction.organisation_id=allocation.organisation_id
        where allocation.organisation_id=p_organisation_id and allocation.membership_id=selected.id
          and allocation.reversed_at is null and not coalesce(transaction.r12_duplicate,false)
        order by allocation.coverage_end_at desc,allocation.allocated_at desc,allocation.id desc limit 1),'direct_debit'),
      coalesce((select case when household.paid_through_date is not null
        then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end
        from public.club_membership_shared_contracts household
        where household.organisation_id=p_organisation_id and household.membership_id=selected.id),selected.ends_at));
    grace_eligible:=grace_until>now();
  end if;
  $q$;
  if position('grace_eligible boolean' in definition)=0 or position('grace_until timestamptz' in definition)=0 then
    raise exception 'Canonical access projection does not expose the reviewed grace variables';
  end if;
  if position(insertion in definition)=0 then
    if position(anchor in definition)=0 then raise exception 'Canonical access projection branch changed; refusing grace patch'; end if;
    definition:=replace(definition,anchor,insertion||anchor);
    execute definition;
  end if;
end;
$access_projection_patch$;

-- Recalculate recurring holders with exact, verified prior
-- period allocation evidence whose seven-day window is still open.
do $verified_grace_projection_refresh$
declare person record; refreshed integer:=0;
begin
  for person in
    select distinct customer.id as customer_id,
      coalesce(case when household.paid_through_date is not null
        then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at) as due_at
    from public.club_memberships membership
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    left join public.club_membership_shared_contracts household on household.membership_id=membership.id
      and household.organisation_id=membership.organisation_id
    join public.club_membership_holders holder on holder.membership_id=membership.id and holder.organisation_id=membership.organisation_id
    join public.club_customers customer on customer.organisation_id=holder.organisation_id
      and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
    where membership.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and membership.status='active' and membership.ended_at is null and membership.end_requested_at is null
      and membership.starts_at<=now() and membership.acceptance_test is not true and customer.acceptance_test is not true
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
      and coalesce(product.duration_days,0) not in (1,7)
      and coalesce(case when household.paid_through_date is not null
        then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at)<=now()
      and public.club_madhouse_has_verified_previous_period_payment(membership.organisation_id,membership.id,null,
        coalesce(case when household.paid_through_date is not null
          then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at))
      and public.club_membership_grace_expires_at(membership.organisation_id,'direct_debit',
        coalesce(case when household.paid_through_date is not null
          then ((household.paid_through_date+1)::timestamp at time zone 'Europe/London') end,membership.ends_at))>now()
  loop
    perform public.club_refresh_customer_access_projection('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,person.customer_id);
    refreshed:=refreshed+1;
  end loop;
  raise notice 'Refreshed % verified imported holders in bounded grace',refreshed;
end;
$verified_grace_projection_refresh$;

do $postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_list_madhouse_membership_payment_attention(uuid,uuid)'::regprocedure) into definition;
  if position('club_get_madhouse_open_arrears' in definition)=0
    or position('payment_verification_required' in definition)=0
    or position('payment_pending' in definition)=0
    or position('grace_expired' in definition)=0
    or position('club_madhouse_has_verified_previous_period_payment' in definition)=0
    or position('membership.ended_at is null' in definition)=0
    or position('product.duration_days' in definition)=0
    or has_function_privilege('anon','public.club_list_madhouse_membership_payment_attention(uuid,uuid)','execute') then
    raise exception 'Madhouse renewal attention visibility, pass exclusion, or permissions failed';
  end if;
  if has_function_privilege('authenticated','public.club_madhouse_imported_renewal_attention_state(timestamptz,timestamptz,boolean,text,integer)','execute') then
    raise exception 'Internal renewal-state classifier is exposed to authenticated members';
  end if;
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
  if position('club_madhouse_has_verified_previous_period_payment' in definition)=0
    or position('selected.id is not null' in definition)=0
    or position('grace_eligible:=grace_until>now()' in definition)=0 then
    raise exception 'Verified imported renewal grace is missing from canonical access';
  end if;
end;
$postflight$;

commit;
