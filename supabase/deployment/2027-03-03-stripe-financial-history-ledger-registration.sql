-- Register Stripe migrations only after the independent postflight succeeds.
-- This records reviewed application; it does not execute migration SQL.
begin;
do $preflight$
declare existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)') is null
    or to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') is null
    or to_regprocedure('public.club_apply_provider_customer_identity_link()') is null
    or not exists(select 1 from pg_trigger where tgrelid='public.club_provider_financial_transactions'::regclass
      and tgname='club_apply_provider_customer_identity_link' and not tgisinternal) then
    raise exception 'Stripe ledger registration requires successful independent schema postflight';
  end if;
  if (select count(*) from public.club_provider_financial_transactions where provider_type='gocardless')<>2002
    or (select count(*) from public.club_provider_financial_transactions where provider_type='gocardless' and customer_id is not null)<>1308 then
    raise exception 'Verified GoCardless transaction or allocation counts differ from the release baseline';
  end if;
  select checksum into existing from public.r12_schema_migrations
    where migration_name='supabase/migrations/2027-03-03-stripe-provider-financial-history.sql';
  if existing is not null and existing<>'c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139' then
    raise exception 'Stripe history migration checksum mismatch';
  end if;
  select checksum into existing from public.r12_schema_migrations
    where migration_name='supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql';
  if existing is not null and existing<>'31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7' then
    raise exception 'Stripe deduplication safety migration checksum mismatch';
  end if;
end;
$preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
 ('supabase/migrations/2027-03-03-stripe-provider-financial-history.sql','c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139','manual-supabase-sql-editor','Stripe provider financial history after independent postflight'),
 ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7','manual-supabase-sql-editor','Stripe commerce overlap safeguards after independent postflight')
on conflict (migration_name) do nothing;
do $verify$
begin
  if (select count(*) from public.r12_schema_migrations where
    (migration_name='supabase/migrations/2027-03-03-stripe-provider-financial-history.sql' and checksum='c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139')
    or (migration_name='supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql' and checksum='31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7'))<>2 then
    raise exception 'Stripe migration ledger registration failed';
  end if;
end;
$verify$;
select migration_name,checksum,source,applied_at,note from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-03-03-stripe-provider-financial-history.sql',
  'supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql'
) order by migration_name;
commit;
