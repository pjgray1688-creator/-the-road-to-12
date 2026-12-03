-- Remove two obsolete GoCardless-only CHECK constraints after verifying that
-- the replacement provider-specific constraints are present and validated.
begin;

do $preflight$
declare
  account_check text;
  reference_check text;
begin
  if to_regclass('public.club_provider_customer_identity_links') is null then
    raise exception 'Provider customer identity link table is missing';
  end if;
  select pg_get_constraintdef(oid) into account_check from pg_constraint
   where conrelid='public.club_provider_customer_identity_links'::regclass
     and conname='club_provider_customer_identity_links_provider_account_key_check'
     and contype='c' and convalidated;
  select pg_get_constraintdef(oid) into reference_check from pg_constraint
   where conrelid='public.club_provider_customer_identity_links'::regclass
     and conname='club_provider_customer_identity_links_provider_customer_reference_check'
     and contype='c' and convalidated;
  if account_check is null or position('madhouse_franchise' in account_check)=0
    or position('madhouse_products_services' in account_check)=0
    or position('carlton' in account_check)=0 or position('rotherham' in account_check)=0
    or reference_check is null or position('cus_' in reference_check)=0
    or position('CU' in reference_check)=0 then
    raise exception 'Validated provider-specific identity constraints are missing or incomplete';
  end if;
end;
$preflight$;

alter table public.club_provider_customer_identity_links
  drop constraint if exists club_provider_customer_identi_provider_customer_reference_check,
  drop constraint if exists club_provider_customer_identity_link_provider_account_key_check;

do $postflight$
begin
  if exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname in ('club_provider_customer_identi_provider_customer_reference_check','club_provider_customer_identity_link_provider_account_key_check')) then
    raise exception 'Obsolete GoCardless-only identity constraints remain';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname='club_provider_customer_identity_links_provider_account_key_check' and contype='c' and convalidated)
    or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname='club_provider_customer_identity_links_provider_customer_reference_check' and contype='c' and convalidated) then
    raise exception 'Validated provider-specific identity constraints are not present after correction';
  end if;
end;
$postflight$;
commit;
