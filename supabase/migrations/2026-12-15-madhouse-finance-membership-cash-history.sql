-- Read-only Finance history for recorded membership cash receipts.
-- A manually edited membership period is not payment evidence and is not returned.
begin;

do $$
begin
  if to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_counter_payments') is null
    or to_regclass('public.club_memberships') is null
    or to_regclass('public.club_customers') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='receipt_date')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name='verification_note') then
    raise exception 'Membership cash Finance history prerequisites are missing';
  end if;
end $$;

create or replace function public.club_list_finance_membership_cash_receipts_secure(
  p_organisation_id uuid,p_from timestamptz,p_to timestamptz,p_location_id uuid default null,p_limit integer default 3000
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days' or p_limit<1 or p_limit>3000 then
    raise exception 'Membership cash Finance access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Membership cash Finance report is not configured for this organisation' using errcode='42501';
  end if;
  if p_location_id is not null and not exists(select 1 from public.club_locations l where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active
    and (public.club_location_authorized(p_organisation_id,l.id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))) then
    raise exception 'Membership cash Finance location is outside authorised scope' using errcode='42501';
  end if;
  with receipt_rows as (
    select bp.id,bp.amount_minor,bp.currency,bp.receipt_date,bp.occurred_at,bp.provider_reference,
      bp.verification_note,c.display_name as member_name,null::text as location_name,'Membership cash payment'::text as source,
      case when bp.receipt_date is not null then bp.receipt_date::timestamp at time zone 'Europe/London' else bp.occurred_at end as finance_date
    from public.club_membership_billing_payments bp
    join public.club_membership_billing_obligations o on o.id=bp.obligation_id and o.organisation_id=bp.organisation_id
    left join public.club_membership_billing_arrangements a on a.id=o.arrangement_id and a.organisation_id=o.organisation_id
    left join public.club_memberships m on m.id=o.membership_id and m.organisation_id=o.organisation_id
    left join public.club_customers c on c.id=coalesce(o.customer_id,a.customer_id) and c.organisation_id=o.organisation_id
    where bp.organisation_id=p_organisation_id and o.payment_method_family='cash'
      and (a.payment_method_family is null or a.payment_method_family='cash')
      and (m.id is not null) and p_location_id is null and coalesce(bp.receipt_date::timestamp at time zone 'Europe/London',bp.occurred_at)>=p_from
      and coalesce(bp.receipt_date::timestamp at time zone 'Europe/London',bp.occurred_at)<p_to
    union all
    select cp.id,cp.amount_minor,cp.currency,(cp.payment_received_at at time zone 'Europe/London')::date,cp.payment_received_at,
      null::text,null::text,c.display_name,l.name,'Verified counter membership cash'::text,cp.payment_received_at
    from public.club_membership_counter_payments cp
    join public.club_customers c on c.id=cp.customer_id and c.organisation_id=cp.organisation_id
    join public.club_locations l on l.id=cp.location_id and l.organisation_id=cp.organisation_id
    where cp.organisation_id=p_organisation_id and cp.method='cash' and cp.state='confirmed' and cp.reconciliation_state='verified'
      and cp.currency='GBP' and cp.payment_received_at>=p_from and cp.payment_received_at<p_to
      and (p_location_id is null or cp.location_id=p_location_id)
      and (public.club_location_authorized(p_organisation_id,cp.location_id) or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
  )
  select jsonb_build_object(
    'total_count',(select count(*) from receipt_rows),
    'transactions',coalesce((select jsonb_agg(to_jsonb(q) order by q.finance_date desc)
      from (select id,amount_minor,currency,receipt_date,occurred_at,provider_reference,verification_note,member_name,location_name,source,finance_date
        from receipt_rows order by finance_date desc,id limit p_limit) q),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

alter function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) owner to postgres;
revoke all on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) from public,anon;
grant execute on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) to authenticated;

do $$
begin
  if not has_function_privilege('authenticated','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE')
    or has_function_privilege('public','public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)','EXECUTE') then
    raise exception 'Membership cash Finance history permissions are incorrect';
  end if;
end $$;

commit;
