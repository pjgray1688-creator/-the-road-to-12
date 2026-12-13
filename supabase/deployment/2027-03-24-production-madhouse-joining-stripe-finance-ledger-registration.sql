-- Run only after the corrected March 24/26 forward migrations are installed.
-- This single transaction verifies the six corrected Production behaviors and
-- registers both exact file checksums. It does not apply either migration.
begin;
do $register$
declare
  v_join_name constant text := 'supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql';
  v_join_checksum constant text := '73c32497a445e94e83c6b80d1ee91f6e4139e8c440fa50bce2f67db1f6d16012';
  v_existing_name constant text := 'supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql';
  v_existing_checksum constant text := '47d84e02dc51184a32638f5392a38843b1f168722ac19739c6f33ff1c0561a95';
  v_existing text;
  v_start text;
  v_optional text;
  v_compact text;
  v_expiry text;
  v_event text;
  v_finance text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_organisations') is null then
    raise exception 'R12 migration ledger or Production joining schema is missing';
  end if;
  if not exists(select 1 from public.club_organisations
    where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and active and lower(slug)='madhouse-gym') then
    raise exception 'Production Madhouse organisation verification failed';
  end if;

  -- 1. Joining acceptance timestamp; 2. Madhouse Stripe vs other-tenant
  -- GoCardless routing.
  v_start:=pg_get_functiondef(to_regprocedure(
    'public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'
  ));
  if v_start is null
     or position('terms_accepted_at=coalesce(terms_accepted_at,now())' in v_start)=0
     or position('v_slug=''madhouse-gym'' then ''card''' in v_start)=0
     or position('v_checkout=''monthly_recurring'' then ''card_and_direct_debit''' in v_start)=0
     or position('then ''stripe'' else ''gocardless'' end end' in v_start)=0 then
    raise exception 'Joining timestamp or tenant-specific Stripe/GoCardless route verification failed';
  end if;
  raise notice 'VERIFIED: joining acceptance timestamp and tenant-specific merchant routing';

  -- 3. Annual Madhouse zero fee and preservation of the installed
  -- promotion-aware optional-home-location function.
  v_optional:=pg_get_functiondef(to_regprocedure(
    'public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'
  ));
  v_compact:=regexp_replace(lower(v_optional),'[[:space:]]+','','g');
  if v_optional is null
     or v_compact !~ 'v_joining_fee(:=|=)0;v_fee_configured(:=|=)false;'
     or v_optional !~* 'promotion|offer'
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_join_requests'::regclass
       and tgname='club_guard_madhouse_annual_join_terms' and not tgisinternal)
     or to_regprocedure('public.club_madhouse_annual_offer_snapshot_inconsistent(jsonb,integer)') is null then
    raise exception 'Annual fee, promotion preservation or saved annual-term verification failed';
  end if;
  raise notice 'VERIFIED: yearly Madhouse has no joining fee; promotion offers and saved snapshots remain protected';

  -- 4 and 5. Setup expiry and signed Stripe payment-event audits have explicit
  -- actor IDs sourced from the staff member who opened the flow.
  v_expiry:=pg_get_functiondef(to_regprocedure(
    'public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)'
  ));
  v_event:=pg_get_functiondef(to_regprocedure(
    'public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)'
  ));
  if v_expiry is null or position('actor_user_id' in v_expiry)=0 or position('flow.created_by' in v_expiry)=0
     or v_event is null or position('actor_user_id' in v_event)=0 or position('flow.created_by' in v_event)=0 then
    raise exception 'Existing-member Stripe setup-expiry/payment audit actor verification failed';
  end if;
  raise notice 'VERIFIED: Stripe setup expiry and payment events record the initiating staff actor';

  -- 6. Stripe membership-finance audit carries a user actor and retains the
  -- canonical paid-period/replay protections.
  v_finance:=pg_get_functiondef(to_regprocedure('public.club_record_stripe_join_financial_event(uuid,text,text,text)'));
  if v_finance is null or position('actor_user_id' in v_finance)=0
     or position('source_event_added and auth.uid() is not null' in v_finance)=0
     or position('last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id)' in v_finance)=0
     or position('paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at)' in v_finance)=0 then
    raise exception 'Stripe membership finance actor or replay/period verification failed';
  end if;
  raise notice 'VERIFIED: Stripe membership finance audit actor and idempotent paid-period reconciliation';

  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_join_name;
  if v_existing is not null and v_existing<>v_join_checksum then
    raise exception 'Corrected March 24 migration already has a different ledger checksum';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_existing_name;
  if v_existing is not null and v_existing<>v_existing_checksum then
    raise exception 'Corrected March 26 migration already has a different ledger checksum';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values
    (v_join_name,v_join_checksum,'manual-forward-release','March 28 corrected joining/finance application; annual zero fee, preserved offers, tenant routing and saved-term safety'),
    (v_existing_name,v_existing_checksum,'manual-forward-release','Existing-member Stripe management with flow-origin audit actors for expiry and payment events')
  on conflict(migration_name) do nothing;
end;
$register$;
select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name in (
  'supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql',
  'supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql'
)
order by migration_name;
commit;
