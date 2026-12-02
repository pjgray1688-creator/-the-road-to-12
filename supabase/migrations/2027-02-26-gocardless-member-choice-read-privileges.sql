-- Record the production-only member-choice SELECT grants used by the
-- management reconciliation page. This does not change RLS or grant writes.
begin;

do $preflight$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'Supabase service_role is missing';
  end if;
  if not has_schema_privilege('service_role', 'public', 'USAGE') then
    raise exception 'service_role cannot use the public schema';
  end if;
  if to_regclass('public.club_customers') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_products') is null then
    raise exception 'A required reconciliation member-choice table is missing';
  end if;
end;
$preflight$;

grant select on table
  public.club_customers,
  public.club_membership_holders,
  public.club_memberships,
  public.club_products
to service_role;

do $postflight$
declare table_name text;
begin
  foreach table_name in array array['club_customers','club_membership_holders','club_memberships','club_products'] loop
    if not has_table_privilege('service_role', format('public.%I',table_name), 'select') then
      raise exception 'GoCardless member-choice SELECT grant postflight failed for %',table_name;
    end if;
  end loop;
end;
$postflight$;

commit;
