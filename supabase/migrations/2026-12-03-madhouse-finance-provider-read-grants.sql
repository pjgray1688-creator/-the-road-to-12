-- Restore only the three service-role reads applied manually in Production.
-- No authenticated or anonymous privileges are changed.
begin;

do $preflight$
begin
  if not exists(select 1 from pg_roles where rolname='service_role')
    or not has_schema_privilege('service_role','public','USAGE') then
    raise exception 'Supabase service_role public-schema access is unavailable';
  end if;
  if to_regclass('public.club_legacy_membership_review') is null
    or to_regclass('public.club_provider_customer_identity_links') is null
    or to_regclass('public.club_provider_financial_transactions') is null then
    raise exception 'A Finance reconciliation read table is missing';
  end if;
end;
$preflight$;

grant select on table public.club_legacy_membership_review,
  public.club_provider_customer_identity_links,
  public.club_provider_financial_transactions to service_role;

do $postflight$
begin
  if not has_table_privilege('service_role','public.club_legacy_membership_review','select')
    or not has_table_privilege('service_role','public.club_provider_customer_identity_links','select')
    or not has_table_privilege('service_role','public.club_provider_financial_transactions','select') then
    raise exception 'Finance reconciliation service-role SELECT grant postflight failed';
  end if;
  if has_table_privilege('authenticated','public.club_legacy_membership_review','select')
    or has_table_privilege('anon','public.club_legacy_membership_review','select')
    or has_table_privilege('authenticated','public.club_provider_customer_identity_links','select')
    or has_table_privilege('anon','public.club_provider_customer_identity_links','select')
    or has_table_privilege('authenticated','public.club_provider_financial_transactions','select')
    or has_table_privilege('anon','public.club_provider_financial_transactions','select') then
    raise exception 'Unexpected authenticated or anonymous SELECT privilege on Finance reconciliation data';
  end if;
end;
$postflight$;
commit;
