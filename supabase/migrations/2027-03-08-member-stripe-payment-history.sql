-- Member profile read model for already allocated Stripe historical events.
begin;
do $preflight$
begin
  if to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_customers') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Stripe member history prerequisites are missing';
  end if;
end;
$preflight$;

create or replace function public.club_list_customer_stripe_transactions(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null
    or not (public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take')
      or public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view'))
    or not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Stripe customer payment history access is not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',t.id,'amount_minor',t.amount_minor,'currency',t.currency,'provider_status',t.provider_status,
    'event_kind',t.event_kind,'provider_account_key',t.provider_account_key,
    'provider_transaction_reference',t.provider_transaction_reference,'provider_created_at',t.provider_created_at,
    'reconciliation_state',t.reconciliation_state,'r12_duplicate',t.r12_duplicate
  ) order by coalesce(t.provider_created_at,t.imported_at) desc),'[]'::jsonb) into result
  from public.club_provider_financial_transactions t
  where t.organisation_id=p_organisation_id and t.customer_id=p_customer_id and t.provider_type='stripe'
    and not t.r12_duplicate;
  return result;
end;
$$;
alter function public.club_list_customer_stripe_transactions(uuid,uuid) owner to postgres;
revoke all on function public.club_list_customer_stripe_transactions(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_list_customer_stripe_transactions(uuid,uuid) to authenticated;
commit;
