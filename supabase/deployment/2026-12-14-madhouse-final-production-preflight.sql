-- Read-only schema/migration preflight for the final Madhouse release.
-- Run in Supabase SQL Editor before applying any migration. This script writes nothing.
do $preflight$
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing';
  end if;
end;
$preflight$;

with expected(migration_name, checksum) as (
  values
    ('supabase/migrations/2026-12-14-madhouse-finance-classification-acceptance.sql','01e544440208115495302164783f24a6dd837b3412a7f60308f752a374b6e91a'),
    ('supabase/migrations/2026-12-15-madhouse-finance-actual-transaction-dates.sql','905461ca421438069729e1c85cea8dae65d91cf956ec0887266351715e38e088'),
    ('supabase/migrations/2026-12-15-madhouse-finance-membership-cash-history.sql','ffb3facbaf516e9d186c866967a044b9edba58e6bf49a395165d472a0e17befe'),
    ('supabase/migrations/2026-12-14-madhouse-system-administrator-database-guard.sql','987ccd4d2f4ffb53b17c67ae28352ebaec591a4f1b003d8538f7d479c6b50251'),
    ('supabase/migrations/2026-12-15-madhouse-price-match-workflow.sql','31a987829d1b387cf5c1a43195a562299ecd4d7a42c46eb24fd3c8e65c555357'),
    ('supabase/migrations/2026-12-16-madhouse-active-sports-cycle-exceptions.sql','58f10d6030ead4c3c0d2f971377a95c38dd0b1e8f2ff0ef4ced83f6244fe06f3'),
    ('supabase/migrations/2026-12-17-madhouse-active-sports-exception-acknowledgement.sql','28f787941f5d1bc091092fe64d1e9cba90e905a12a7464183e2408b769019595'),
    ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3'),
    ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','cca31bcc2bf4588811c22596980670c17ebc1be0c32cf02157b84d563a909473'),
    ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','9b54b0aec0e070a6669ef2381a77b690eb4833c0bd76832e4003479f9ca3e6e3'),
    ('supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql','9be6e538e35ba10f56f48586be358cd6901f06c707a1a0dfbff76ea9d8ed046f'),
    ('supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql','f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286'),
    ('supabase/migrations/2026-12-18-production-madhouse-day-pass-acceptance.sql','6410b1a0bb5ea0b5941e1f62847a816c9357c4a1c98068ee8f94413a37ee0611')
), checks(category, item, result, details) as (
  select 'migration', e.migration_name,
    case
      when exists (select 1 from public.r12_schema_migrations m
        where m.migration_name in (e.migration_name, regexp_replace(e.migration_name, '^supabase/migrations/', ''))
          and m.checksum is distinct from e.checksum) then 'CHECKSUM_CONFLICT'
      when exists (select 1 from public.r12_schema_migrations m
        where m.migration_name in (e.migration_name, regexp_replace(e.migration_name, '^supabase/migrations/', ''))
          and m.checksum=e.checksum) then 'REGISTERED_MATCH'
      else 'NOT_REGISTERED'
    end,
    'expected sha256='||e.checksum
  from expected e
  union all
  select 'prerequisite', p.item,
    case when p.present then 'PRESENT' else 'MISSING' end,
    p.details
  from (values
    ('organisation and product catalogue',to_regclass('public.club_organisations') is not null and to_regclass('public.club_products') is not null and to_regclass('public.club_product_entitlements') is not null,'Madhouse tenant, sellable products and product entitlements'),
    ('membership and access schema',to_regclass('public.club_membership_join_requests') is not null and to_regclass('public.club_memberships') is not null and to_regclass('public.club_entitlement_grants') is not null and to_regclass('public.club_access_credentials') is not null,'Join fulfilment, membership entitlements and access credential tables'),
    ('existing-member acceptance prerequisites',to_regclass('public.club_existing_member_payment_flows') is not null and to_regclass('public.club_madhouse_member_activation_invitations') is not null and to_regclass('public.club_member_notification_intents') is not null,'Previously installed activation and payment-management schema'),
    ('finance and Balance schema',to_regclass('public.club_orders') is not null and to_regclass('public.club_order_items') is not null and to_regclass('public.club_payments') is not null and to_regclass('public.club_balance_accounts') is not null and to_regclass('public.club_balance_entries') is not null and to_regclass('public.club_provider_financial_transactions') is not null,'Canonical retail, stored-value and provider finance tables'),
    ('finance replacement RPC prerequisites',to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is not null and to_regprocedure('public.club_location_authorized(uuid,uuid)') is not null and to_regprocedure('public.club_has_active_role(uuid,text[])') is not null and to_regprocedure('public.club_list_finance_reconciliation(uuid,timestamptz,timestamptz,uuid)') is not null,'Existing authorization and finance reconciliation RPCs'),
    ('supplier workflow prerequisites',to_regclass('public.club_suppliers') is not null and to_regclass('public.club_supplier_order_cycles') is not null and to_regclass('public.club_supplier_demand') is not null and to_regclass('public.club_supplier_products') is not null,'Active Sports cycle and imported catalogue relations'),
    ('join finance prerequisite',to_regprocedure('public.club_activate_verified_stripe_join(uuid)') is not null and to_regprocedure('public.club_record_stripe_webhook_classification(uuid,text,text,text,text,text,text,text,text,text,text)') is not null,'Canonical Stripe join fulfilment and event classification')
  ) as p(item,present,details)
)
select category,item,result,details from checks order by case category when 'prerequisite' then 0 else 1 end,item;
