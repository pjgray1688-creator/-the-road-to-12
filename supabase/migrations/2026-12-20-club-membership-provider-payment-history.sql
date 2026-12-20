begin;
do $$ begin
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_provider_financial_transactions' and column_name='membership_id')
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Membership-linked provider payment history prerequisites are missing';
  end if;
end $$;
create or replace function public.club_list_customer_gocardless_transactions(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'membership_id',t.membership_id,'amount_minor',t.amount_minor,'currency',t.currency,
  'status',t.provider_status,'charge_date',t.charge_date,'created_at',t.provider_created_at,'account_key',t.provider_account_key,
  'reference',t.provider_transaction_reference,'reconciliation_state',t.reconciliation_state)
  order by coalesce(t.provider_created_at,t.imported_at) desc),'[]'::jsonb)
from public.club_provider_financial_transactions t
where t.organisation_id=p_organisation_id and t.provider_type='gocardless' and t.customer_id=p_customer_id
  and auth.uid() is not null
  and (public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take')
    or public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.extend_grace'));
$$;
create or replace function public.club_list_customer_stripe_transactions(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not (public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') or public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view'))
    or not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Stripe customer payment history access is not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'membership_id',t.membership_id,'amount_minor',t.amount_minor,'currency',t.currency,
    'provider_status',t.provider_status,'event_kind',t.event_kind,'provider_account_key',t.provider_account_key,
    'provider_transaction_reference',t.provider_transaction_reference,'provider_created_at',t.provider_created_at,
    'reconciliation_state',t.reconciliation_state,'r12_duplicate',t.r12_duplicate)
    order by coalesce(t.provider_created_at,t.imported_at) desc),'[]'::jsonb) into result
  from public.club_provider_financial_transactions t where t.organisation_id=p_organisation_id and t.customer_id=p_customer_id and t.provider_type='stripe' and not t.r12_duplicate;
  return result;
end $$;
alter function public.club_list_customer_gocardless_transactions(uuid,uuid) owner to postgres;
alter function public.club_list_customer_stripe_transactions(uuid,uuid) owner to postgres;
revoke all on function public.club_list_customer_gocardless_transactions(uuid,uuid) from public,anon;
revoke all on function public.club_list_customer_stripe_transactions(uuid,uuid) from public,anon;
grant execute on function public.club_list_customer_gocardless_transactions(uuid,uuid) to authenticated;
grant execute on function public.club_list_customer_stripe_transactions(uuid,uuid) to authenticated;
do $$ begin
  if has_function_privilege('anon','public.club_list_customer_gocardless_transactions(uuid,uuid)','execute')
    or has_function_privilege('anon','public.club_list_customer_stripe_transactions(uuid,uuid)','execute')
    or not has_function_privilege('authenticated','public.club_list_customer_gocardless_transactions(uuid,uuid)','execute')
    or not has_function_privilege('authenticated','public.club_list_customer_stripe_transactions(uuid,uuid)','execute') then
    raise exception 'Provider history grants did not pass postflight';
  end if;
end $$;
commit;
