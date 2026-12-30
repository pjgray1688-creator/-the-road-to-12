begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_expected_payment_methods') is null
    or to_regclass('public.club_membership_shared_contracts') is null
    or to_regclass('public.club_existing_member_payment_flows') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Recurring-payment management queue prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_list_madhouse_recurring_payment_setup_queue(
  p_organisation_id uuid,p_location_id uuid default null,p_limit integer default 250
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take')
    or p_limit not between 1 and 500 then
    raise exception 'Recurring-payment setup list is not permitted' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(row_data) order by row_data.next_due_at nulls last,row_data.member_name)
    from (select membership.id membership_id,membership.status membership_status,
      product.id product_id,product.name membership_name,product.price_minor catalogue_amount_minor,
      payer.id customer_id,payer.display_name member_name,payer.email,payer.preferred_location_id location_id,
      location.name venue,holder_count.covered_people,
      arrangement.id arrangement_id,arrangement.provider_type,arrangement.payment_method_family,
      arrangement.provider_authority_state,arrangement.collection_status,arrangement.collection_control,
      arrangement.state arrangement_state,arrangement.amount_minor,arrangement.currency,arrangement.frequency,arrangement.next_due_at,
      expected.expected_method,expected.confirmed_at expected_method_confirmed_at,
      flow.state latest_setup_state,flow.stripe_payment_method_brand card_brand,
      flow.stripe_payment_method_last4 card_last4,flow.stripe_card_exp_month card_exp_month,flow.stripe_card_exp_year card_exp_year
      from public.club_memberships membership
      join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
      left join public.club_membership_billing_arrangements arrangement on arrangement.organisation_id=membership.organisation_id
        and arrangement.membership_id=membership.id
      left join public.club_membership_shared_contracts shared on shared.organisation_id=membership.organisation_id
        and shared.membership_id=membership.id
      left join lateral(select customer_row.* from public.club_customers customer_row
        where customer_row.organisation_id=membership.organisation_id and (
          customer_row.id=coalesce(arrangement.customer_id,shared.responsible_payer_customer_id)
          or (arrangement.customer_id is null and shared.responsible_payer_customer_id is null
            and shared.membership_id is null and exists(select 1 from public.club_membership_holders holder
              where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id
                and (holder.customer_id=customer_row.id or (holder.customer_id is null and holder.user_id=customer_row.user_id)))
            and (select count(distinct coalesce(holder.customer_id::text,holder.user_id::text))
              from public.club_membership_holders holder
              where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id)=1))
        order by (customer_row.id=coalesce(arrangement.customer_id,shared.responsible_payer_customer_id)) desc
        limit 1) payer on true
      left join lateral(select count(distinct coalesce(holder.customer_id::text,holder.user_id::text))::integer covered_people
        from public.club_membership_holders holder where holder.organisation_id=membership.organisation_id and holder.membership_id=membership.id) holder_count on true
      left join public.club_locations location on location.id=payer.preferred_location_id and location.organisation_id=membership.organisation_id
      left join lateral(select method.expected_method,method.confirmed_at from public.club_membership_expected_payment_methods method
        where method.organisation_id=membership.organisation_id and method.membership_id=membership.id and method.customer_id=payer.id
        order by method.confirmed_at desc limit 1) expected on true
      left join lateral(select f.state,f.stripe_payment_method_brand,f.stripe_payment_method_last4,f.stripe_card_exp_month,f.stripe_card_exp_year
        from public.club_existing_member_payment_flows f where f.organisation_id=membership.organisation_id and f.membership_id=membership.id
          and f.customer_id=payer.id and f.action_kind='card_setup'
        order by f.created_at desc limit 1) flow on true
      where membership.organisation_id=p_organisation_id and membership.status='active'
        and product.kind='membership' and product.billing='recurring' and product.archived_at is null
        and (payer.preferred_location_id is null or public.club_location_authorized(p_organisation_id,payer.preferred_location_id))
        and (p_location_id is null or (payer.preferred_location_id=p_location_id and public.club_location_authorized(p_organisation_id,p_location_id)))
      order by arrangement.next_due_at nulls last,product.name,payer.display_name limit p_limit) row_data),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_recurring_payment_setup_queue(uuid,uuid,integer) from public,anon;
grant execute on function public.club_list_madhouse_recurring_payment_setup_queue(uuid,uuid,integer) to authenticated;

do $postflight$
begin
  if not has_function_privilege('authenticated','public.club_list_madhouse_recurring_payment_setup_queue(uuid,uuid,integer)','execute')
    or has_function_privilege('anon','public.club_list_madhouse_recurring_payment_setup_queue(uuid,uuid,integer)','execute') then
    raise exception 'Recurring-payment setup list permissions are incorrect';
  end if;
end;
$postflight$;

commit;
