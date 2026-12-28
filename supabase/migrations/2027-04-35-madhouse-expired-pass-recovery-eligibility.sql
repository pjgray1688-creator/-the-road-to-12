-- Self-service pass repurchase is available only to a verified former pass
-- holder with no unresolved R12 payment or provider-evidence review.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_customers') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_memberships') is null
    or to_regclass('public.club_products') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_legacy_payment_coverage_review') is null then
    raise exception 'Expired pass recovery prerequisites changed';
  end if;
end;
$preflight$;

create or replace function public.club_get_my_madhouse_pass_recovery_eligibility()
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select auth.uid() is not null
    and exists(
      select 1 from public.club_customers customer
      where customer.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and customer.user_id=auth.uid() and customer.acceptance_test is not true
        and exists(
          select 1 from public.club_membership_holders holder
          join public.club_memberships membership on membership.id=holder.membership_id
            and membership.organisation_id=holder.organisation_id
          join public.club_products product on product.id=membership.product_id
            and product.organisation_id=membership.organisation_id
          where holder.organisation_id=customer.organisation_id
            and (holder.customer_id=customer.id or holder.user_id=auth.uid())
            and membership.status in ('active','expired','ended','former')
            and membership.ends_at is not null and membership.ends_at<=now()
            and product.kind='membership' and product.duration_days in (1,7)
        )
        and not exists(
          select 1 from public.club_membership_holders holder
          join public.club_membership_billing_obligations obligation
            on obligation.membership_id=holder.membership_id
            and obligation.organisation_id=holder.organisation_id
          where holder.organisation_id=customer.organisation_id
            and (holder.customer_id=customer.id or holder.user_id=auth.uid())
            and obligation.state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')
        )
        and not exists(
          select 1 from public.club_membership_holders holder
          join public.club_membership_legacy_payment_coverage_review review
            on review.organisation_id=holder.organisation_id
            and holder.membership_id=any(review.candidate_membership_ids)
          where holder.organisation_id=customer.organisation_id
            and (holder.customer_id=customer.id or holder.user_id=auth.uid())
            and review.review_state='open'
        )
    );
$$;
alter function public.club_get_my_madhouse_pass_recovery_eligibility() owner to postgres;
revoke all on function public.club_get_my_madhouse_pass_recovery_eligibility() from public,anon;
grant execute on function public.club_get_my_madhouse_pass_recovery_eligibility() to authenticated;

do $postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_get_my_madhouse_pass_recovery_eligibility()'::regprocedure) into definition;
  if position('auth.uid()' in definition)=0
    or position('acceptance_test is not true' in definition)=0
    or position('product.duration_days in (1,7)' in definition)=0
    or position('payment_pending' in definition)=0
    or position('review.review_state=''open''' in definition)=0 then
    raise exception 'Expired pass recovery is missing its identity or payment safeguards';
  end if;
end;
$postflight$;

-- Include an order identifier in the already-authorised supplier demand list
-- so staff can open the actual customer order from a supplier allocation.
do $supplier_order_link$
declare definition text; needle text; replacement text;
begin
  if to_regprocedure('public.club_list_supplier_demand(uuid)') is null then
    raise exception 'Supplier demand list is unavailable';
  end if;
  select pg_get_functiondef('public.club_list_supplier_demand(uuid)'::regprocedure) into definition;
  needle:='''order_reference'',left(d.order_id::text,8)';
  replacement:=needle||',''order_id'',d.order_id';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Supplier demand projection changed'; end if;
    execute replace(definition,needle,replacement);
  end if;
end;
$supplier_order_link$;

commit;
