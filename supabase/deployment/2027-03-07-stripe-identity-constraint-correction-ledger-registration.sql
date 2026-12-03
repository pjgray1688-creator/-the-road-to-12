-- Run only after applying the correction and reviewing its read-only postflight.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2027-03-07-stripe-identity-constraint-correction.sql';
  v_checksum constant text:='e97130879236f6c54f8b1ee5f59694ccc02f36132a79d9dfa145c70a9e852c62';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
    or exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
      and conname in ('club_provider_customer_identi_provider_customer_reference_check','club_provider_customer_identity_link_provider_account_key_check'))
    or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
      and conname='club_provider_customer_identity_links_provider_account_key_check' and contype='c' and convalidated)
    or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
      and conname='club_provider_customer_identity_links_provider_customer_reference_check' and contype='c' and convalidated) then
    raise exception 'Stripe identity correction postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Stripe identity correction checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Remove obsolete GoCardless-only identity constraints after provider-specific validation')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;
