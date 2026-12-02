-- Server-side GoCardless reconciliation uses the service-role Supabase client
-- to read existing billing references. Grant read-only access to only those
-- three tables; this does not enable collections or permit financial writes.
do $$
declare missing_columns text;
begin
  if to_regrole('service_role') is null then
    raise exception 'Required Supabase role service_role is missing';
  end if;
  if to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_payments') is null then
    raise exception 'Required membership billing tables are missing';
  end if;

  select string_agg(format('%s.%s', required.table_name, required.column_name), ', ' order by required.table_name, required.column_name)
    into missing_columns
  from (values
    ('club_membership_billing_arrangements','id'),
    ('club_membership_billing_arrangements','organisation_id'),
    ('club_membership_billing_arrangements','provider_type'),
    ('club_membership_billing_arrangements','provider_account_key'),
    ('club_membership_billing_arrangements','provider_customer_reference'),
    ('club_membership_billing_arrangements','provider_subscription_reference'),
    ('club_membership_billing_arrangements','customer_id'),
    ('club_membership_billing_arrangements','membership_id'),
    ('club_membership_billing_arrangements','amount_minor'),
    ('club_membership_billing_arrangements','currency'),
    ('club_membership_billing_arrangements','next_due_at'),
    ('club_membership_billing_arrangements','state'),
    ('club_membership_billing_obligations','id'),
    ('club_membership_billing_obligations','organisation_id'),
    ('club_membership_billing_obligations','provider_type'),
    ('club_membership_billing_obligations','provider_payment_reference'),
    ('club_membership_billing_obligations','provider_account_key'),
    ('club_membership_billing_obligations','arrangement_id'),
    ('club_membership_billing_obligations','last_payment_reference'),
    ('club_membership_billing_payments','organisation_id'),
    ('club_membership_billing_payments','obligation_id'),
    ('club_membership_billing_payments','provider_reference')
  ) as required(table_name,column_name)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name
  );
  if missing_columns is not null then
    raise exception 'GoCardless read reconciliation schema is incomplete: %', missing_columns;
  end if;
end;
$$;

grant select on table
  public.club_membership_billing_arrangements,
  public.club_membership_billing_obligations,
  public.club_membership_billing_payments
to service_role;

do $$
begin
  if not has_table_privilege('service_role','public.club_membership_billing_arrangements','SELECT')
    or not has_table_privilege('service_role','public.club_membership_billing_obligations','SELECT')
    or not has_table_privilege('service_role','public.club_membership_billing_payments','SELECT') then
    raise exception 'GoCardless read-only billing permissions were not installed';
  end if;
end;
$$;
