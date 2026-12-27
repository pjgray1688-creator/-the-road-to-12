-- Shared Couples profile metadata; no billing arrangement is changed.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_membership_shared_contracts') is null
    or to_regclass('public.club_membership_product_rules') is null
    or to_regprocedure('public.club_get_membership_household(uuid,uuid)') is null
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='amount_minor')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='currency')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='frequency') then
    raise exception 'Shared membership profile prerequisites are missing';
  end if;
end;
$preflight$;

-- Use only an existing active arrangement to identify the payer and paid-through date.
insert into public.club_membership_shared_contracts(
  membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,
  paid_through_date,agreed_amount_minor,currency,frequency,billing_state,
  terms_set_by,terms_set_at,imported,provider_reconciliation_state
)
select m.id,m.organisation_id,'couple',payer.id,
  coalesce((arrangement.coverage_paid_through_at at time zone 'Europe/London')::date-1,(arrangement.initial_paid_through_at at time zone 'Europe/London')::date-1),
  arrangement.amount_minor,arrangement.currency,arrangement.frequency,'active',payer.user_id,now(),false,'not_required'
from public.club_memberships m
join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id and product.name='Couples Membership'
join public.club_membership_product_rules rule on rule.product_id=product.id and rule.organisation_id=m.organisation_id and rule.shared_membership and rule.maximum_holders=2
join public.club_membership_billing_arrangements arrangement on arrangement.organisation_id=m.organisation_id and arrangement.membership_id=m.id and arrangement.state='active'
  and arrangement.amount_minor>0 and arrangement.currency ~ '^[A-Z]{3}$'
join public.club_customers payer on payer.organisation_id=m.organisation_id
  and (payer.id=arrangement.customer_id or (arrangement.customer_id is null and arrangement.user_id is not null and payer.user_id=arrangement.user_id))
where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and m.status='active'
  and (select count(*) from public.club_membership_holders h where h.organisation_id=m.organisation_id and h.membership_id=m.id) between 1 and 2
on conflict(membership_id) do nothing;

create or replace function public.club_get_membership_household(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member relationships are not available' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_memberships m
      join public.club_membership_product_rules rule on rule.organisation_id=m.organisation_id and rule.product_id=m.product_id and rule.shared_membership
      where m.organisation_id=p_organisation_id and m.id=p_membership_id) then
    raise exception 'This membership does not permit shared holders' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'customerId',c.id,'displayName',c.display_name,'email',c.email,'dateOfBirth',c.date_of_birth,'memberReference',refs.member_reference,
    'coverageRole',coalesce(h.coverage_role,'other'),
    'billingContact',c.id=contract.responsible_payer_customer_id or exists(
      select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=p_membership_id
        and (a.customer_id=c.id or (a.user_id is not null and a.user_id=c.user_id))),
    'accountLinked',c.user_id is not null,'accessAllowed',projection.access_allowed,'accessState',projection.access_state
  ) order by c.display_name,c.id)
    from public.club_membership_holders h
    join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (c.user_id is not null and c.user_id=h.user_id))
    left join lateral (select min(i.source_member_reference) member_reference from public.club_member_import_identities i
      where i.organisation_id=c.organisation_id and i.customer_id=c.id) refs on true
    left join public.club_membership_shared_contracts contract on contract.organisation_id=h.organisation_id and contract.membership_id=h.membership_id
    left join public.club_member_access_projection projection on projection.organisation_id=c.organisation_id and projection.customer_id=c.id
      and projection.membership_id=h.membership_id
    where h.organisation_id=p_organisation_id and h.membership_id=p_membership_id),'[]'::jsonb);
end $$;
revoke all on function public.club_get_membership_household(uuid,uuid) from public,anon;
grant execute on function public.club_get_membership_household(uuid,uuid) to authenticated;

do $postflight$
begin
  if position('accountLinked' in pg_get_functiondef('public.club_get_membership_household(uuid,uuid)'::regprocedure))=0
    or position('accessAllowed' in pg_get_functiondef('public.club_get_membership_household(uuid,uuid)'::regprocedure))=0
    or position('dateOfBirth' in pg_get_functiondef('public.club_get_membership_household(uuid,uuid)'::regprocedure))=0
    or position('memberReference' in pg_get_functiondef('public.club_get_membership_household(uuid,uuid)'::regprocedure))=0
    or position('projection.membership_id=h.membership_id' in pg_get_functiondef('public.club_get_membership_household(uuid,uuid)'::regprocedure))=0
    or has_function_privilege('anon','public.club_get_membership_household(uuid,uuid)','execute') then
    raise exception 'Shared membership profile postflight failed';
  end if;
end;
$postflight$;
commit;
