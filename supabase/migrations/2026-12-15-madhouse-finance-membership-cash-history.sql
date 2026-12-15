-- Read-only Finance history for cash settlements recorded against existing
-- membership billing obligations. No inferred renewals or payment evidence.
begin;

do $prerequisites$
declare
  v_relation text;
  v_column record;
  v_function text;
begin
  foreach v_relation in array array[
    'public.club_membership_billing_payments',
    'public.club_membership_billing_obligations',
    'public.club_customers',
    'public.club_organisations',
    'public.club_locations'
  ] loop
    if to_regclass(v_relation) is null then
      raise exception 'Required Finance cash-history relation % is missing',v_relation using errcode='42P01';
    end if;
  end loop;

  for v_column in
    select * from (values
      ('club_membership_billing_payments','id'),
      ('club_membership_billing_payments','organisation_id'),
      ('club_membership_billing_payments','obligation_id'),
      ('club_membership_billing_payments','amount_minor'),
      ('club_membership_billing_payments','currency'),
      ('club_membership_billing_payments','provider_reference'),
      ('club_membership_billing_payments','occurred_at'),
      ('club_membership_billing_obligations','id'),
      ('club_membership_billing_obligations','organisation_id'),
      ('club_membership_billing_obligations','customer_id'),
      ('club_membership_billing_obligations','payment_method_family'),
      ('club_membership_billing_obligations','state'),
      ('club_customers','id'),
      ('club_customers','organisation_id'),
      ('club_customers','display_name'),
      ('club_organisations','id'),
      ('club_organisations','active'),
      ('club_organisations','slug'),
      ('club_locations','id'),
      ('club_locations','organisation_id'),
      ('club_locations','active')
    ) as required(table_name,column_name)
  loop
    if not exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name=v_column.table_name and column_name=v_column.column_name
    ) then
      raise exception 'Required Finance cash-history column public.%.% is missing',v_column.table_name,v_column.column_name using errcode='42703';
    end if;
  end loop;

  foreach v_function in array array[
    'auth.uid()',
    'public.club_capability_allowed(uuid,uuid,text)',
    'public.club_location_authorized(uuid,uuid)',
    'public.club_has_active_role(uuid,text[])'
  ] loop
    if to_regprocedure(v_function) is null then
      raise exception 'Required Finance cash-history function % is missing',v_function using errcode='42883';
    end if;
  end loop;
end;
$prerequisites$;

create or replace function public.club_list_finance_membership_cash_receipts_secure(
  p_organisation_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_location_id uuid default null,
  p_limit integer default 3000
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  result jsonb;
begin
  if auth.uid() is null
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view')
    or p_from is null or p_to<=p_from or p_to-p_from>interval '367 days'
    or p_limit is null or p_limit<1 or p_limit>3000 then
    raise exception 'Membership cash Finance access is not permitted' using errcode='42501';
  end if;
  if not exists (
    select 1 from public.club_organisations o
    where o.id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym'
  ) then
    raise exception 'Membership cash Finance report is not configured for this organisation' using errcode='42501';
  end if;
  if p_location_id is not null and not exists (
    select 1 from public.club_locations l
    where l.id=p_location_id and l.organisation_id=p_organisation_id and l.active
      and (public.club_location_authorized(p_organisation_id,l.id)
        or public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
  ) then
    raise exception 'Membership cash Finance location is outside authorised scope' using errcode='42501';
  end if;

  with cash_receipts as (
    select bp.id,bp.amount_minor,bp.currency,bp.occurred_at,
      c.display_name as member_name,
      null::text as location_name,
      'Membership cash settlement'::text as source,
      bp.occurred_at as finance_date
    from public.club_membership_billing_payments bp
    join public.club_membership_billing_obligations o
      on o.id=bp.obligation_id and o.organisation_id=bp.organisation_id
    left join public.club_customers c
      on c.id=o.customer_id and c.organisation_id=o.organisation_id
    where bp.organisation_id=p_organisation_id
      and o.payment_method_family='cash'
      and o.state in ('paid','recovered')
      and bp.provider_reference like 'staff-cash:%'
      and bp.currency='GBP'
      and p_location_id is null
      and bp.occurred_at>=p_from and bp.occurred_at<p_to
  )
  select jsonb_build_object(
    'total_count',(select count(*) from cash_receipts),
    'transactions',coalesce((
      select jsonb_agg(to_jsonb(q) order by q.finance_date desc,q.id)
      from (
        select id,amount_minor,currency,occurred_at,member_name,location_name,source,finance_date
        from cash_receipts order by finance_date desc,id limit p_limit
      ) q
    ),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

alter function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) owner to postgres;
revoke all on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer) to authenticated;

do $postflight$
declare
  v_signature text:='public.club_list_finance_membership_cash_receipts_secure(uuid,timestamptz,timestamptz,uuid,integer)';
  v_oid oid;
  v_is_definer boolean;
  v_volatility text;
begin
  v_oid:=to_regprocedure(v_signature);
  if v_oid is null then
    raise exception 'Installed Finance cash-history function % is missing after creation',v_signature using errcode='42883';
  end if;
  select prosecdef,provolatile::text into v_is_definer,v_volatility from pg_proc where oid=v_oid;
  if not v_is_definer then
    raise exception 'Finance cash-history function % is not SECURITY DEFINER',v_signature;
  end if;
  if v_volatility<>'s' then
    raise exception 'Finance cash-history function % is not STABLE',v_signature;
  end if;
  if not has_function_privilege('authenticated',v_signature,'EXECUTE') then
    raise exception 'authenticated is missing EXECUTE on Finance cash-history function %',v_signature;
  end if;
  if has_function_privilege('anon',v_signature,'EXECUTE') then
    raise exception 'anon unexpectedly has EXECUTE on Finance cash-history function %',v_signature;
  end if;
  if exists (
    select 1 from pg_proc p,
      lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid=v_oid and a.grantee=0 and a.privilege_type='EXECUTE'
  ) then
    raise exception 'PUBLIC unexpectedly has EXECUTE on Finance cash-history function %',v_signature;
  end if;
  if has_function_privilege('service_role',v_signature,'EXECUTE') then
    raise exception 'service_role unexpectedly has EXECUTE on Finance cash-history function %',v_signature;
  end if;
end;
$postflight$;

commit;
