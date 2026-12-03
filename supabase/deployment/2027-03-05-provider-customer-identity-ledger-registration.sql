-- Run only after applying the forward migration and its read-only postflight.
begin;
do $preflight$
declare existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, customer_id)')
    or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
      and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, provider_customer_reference)') then
    raise exception 'Provider customer identity postflight must pass before ledger registration';
  end if;
  select checksum into existing from public.r12_schema_migrations
   where migration_name='supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql';
  if existing is not null and existing<>'f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7' then
    raise exception 'Provider customer identity migration checksum mismatch';
  end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values ('supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql','f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7',
  'manual-supabase-sql-editor','Allow multiple historical provider customers per verified R12 customer')
on conflict (migration_name) do nothing;
do $verify$
begin
  if not exists(select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql'
      and checksum='f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7') then
    raise exception 'Provider customer identity migration ledger registration failed';
  end if;
end;
$verify$;
select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
 where migration_name='supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql';
commit;
