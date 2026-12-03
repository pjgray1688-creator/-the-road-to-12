-- Read-only postflight for the Stripe identity constraint correction.
begin read only;
do $verify$
begin
  if exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname in ('club_provider_customer_identi_provider_customer_reference_check','club_provider_customer_identity_link_provider_account_key_check')) then
    raise exception 'Obsolete GoCardless-only identity constraints remain';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname='club_provider_customer_identity_links_provider_account_key_check' and contype='c' and convalidated)
    or not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and conname='club_provider_customer_identity_links_provider_customer_reference_check' and contype='c' and convalidated) then
    raise exception 'Validated provider-specific identity constraints are missing';
  end if;
end;
$verify$;
select conname,convalidated,pg_get_constraintdef(oid) as definition from pg_constraint
where conrelid='public.club_provider_customer_identity_links'::regclass and contype='c' order by conname;
