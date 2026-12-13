-- March 28 Production forward verification for Madhouse payment integrity.
-- The six audited Production corrections are already installed. This migration
-- is deliberately a no-op on function definitions: it verifies the exact
-- corrected INSERT/UPDATE shape, tenant routing, annual terms and audit context.
-- Any unknown or partially corrected definition fails closed for manual review.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_organisations') is null
     or to_regclass('public.r12_schema_migrations') is null
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='club_membership_join_requests'
         and column_name in ('terms_accepted_at','checkout_kind','joining_fee_minor')
       group by table_schema,table_name having count(distinct column_name)=3
     )
     or to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)') is null
     or to_regprocedure('public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)') is null
     or not exists (
       select 1 from public.club_organisations
       where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
         and active and lower(slug)='madhouse-gym'
     ) then
    raise exception 'Madhouse payment-integrity verification prerequisites are absent';
  end if;
end;
$preflight$;

do $verify_installed_corrections$
declare
  definition text;
  compact text;
  update_position integer;
  update_tail text;
  update_statement text;
  insert_position integer;
  insert_tail text;
  values_position integer;
  insert_columns text;
  insert_values text;
  route_expression constant text := 'casewhenv_checkout=''monthly_recurring''andv_slug=''madhouse-gym''then''stripe''whenv_checkout=''monthly_recurring''then''gocardless''end';
  route_count integer;
begin
  definition:=pg_get_functiondef(
    'public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure
  );
  compact:=regexp_replace(lower(definition),'[[:space:]]+','','g');

  if position('v_method:=casewhenv_checkout=''free''then''none''whenv_slug=''madhouse-gym''then''card''whenv_checkout=''monthly_recurring''then''card_and_direct_debit''elsecoalesce(nullif(p_payment_method,''''),''card'')end' in compact)=0 then
    raise exception 'Madhouse Stripe and other-tenant monthly payment-method routing is not installed';
  end if;
  route_count:=(length(compact)-length(replace(compact,route_expression,'')))/length(route_expression);
  if route_count<2 then
    raise exception 'Both Madhouse Stripe and other-tenant GoCardless recurring-provider assignments are not installed';
  end if;

  update_position:=strpos(compact,'updatepublic.club_membership_join_requestsset');
  if update_position=0 then raise exception 'Joining request UPDATE assignment is absent'; end if;
  update_tail:=substring(compact from update_position);
  if strpos(update_tail,';')=0 then raise exception 'Joining request UPDATE assignment is malformed'; end if;
  update_statement:=substring(update_tail from 1 for strpos(update_tail,';'));
  if position('terms_accepted_at=coalesce(terms_accepted_at,now())' in update_statement)=0 then
    raise exception 'Joining request UPDATE does not preserve its original terms acceptance timestamp';
  end if;

  insert_position:=strpos(compact,'insertintopublic.club_membership_join_requests(');
  if insert_position=0 then raise exception 'Joining request INSERT is absent'; end if;
  insert_tail:=substring(compact from insert_position);
  values_position:=strpos(insert_tail,')values(');
  if values_position=0 or strpos(insert_tail,';')=0 then raise exception 'Joining request INSERT column/value structure is malformed'; end if;
  insert_columns:=substring(insert_tail from 1 for values_position-1);
  insert_values:=substring(insert_tail from values_position+length(')values('));
  if position('terms_accepted_at,checkout_kind,joining_fee_minor' in insert_columns)=0
     or (length(insert_columns)-length(replace(insert_columns,'terms_accepted_at','')))/length('terms_accepted_at')<>1
     or (length(insert_columns)-length(replace(insert_columns,'checkout_kind','')))/length('checkout_kind')<>1
     or (length(insert_columns)-length(replace(insert_columns,'joining_fee_minor','')))/length('joining_fee_minor')<>1
     or position('now(),v_checkout,v_joining_fee' in insert_values)=0 then
    raise exception 'Joining request INSERT must contain one correctly aligned acceptance time, checkout kind and joining fee';
  end if;
end;
$verify_installed_corrections$;

do $verify_annual_terms_and_audit$
declare annual_definition text; annual_compact text; setup_audit text; event_audit text;
begin
  annual_definition:=lower(pg_get_functiondef(
    'public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure
  ));
  annual_compact:=regexp_replace(annual_definition,'[[:space:]]+','','g');
  if position('v_joining_fee:=0;v_fee_configured:=false;' in annual_compact)=0
     or position('yearly madhouse checkout must not include a joining fee' in annual_definition)=0
     or position('existing yearly joining attempt requires review of its saved fee before checkout' in annual_definition)=0
     or annual_definition !~* 'promotion|offer' then
    raise exception 'Annual zero-fee, saved-attempt or promotion-preservation correction is absent';
  end if;

  setup_audit:=lower(pg_get_functiondef(
    'public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)'::regprocedure
  ));
  event_audit:=lower(pg_get_functiondef(
    'public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)'::regprocedure
  ));
  if position('flow.created_by' in setup_audit)=0 or position('actor_role' in setup_audit)=0
     or position('event_origin' in setup_audit)=0 or position('initiated_by' in setup_audit)=0
     or position('flow.created_by' in event_audit)=0 or position('actor_role' in event_audit)=0
     or position('event_origin' in event_audit)=0 or position('initiated_by' in event_audit)=0 then
    raise exception 'Existing-member Stripe audit actor/origin corrections are incomplete';
  end if;
end;
$verify_annual_terms_and_audit$;

do $ledger_registration$
declare prior text;
begin
  select checksum into prior from public.r12_schema_migrations
   where migration_name='supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql';
  if prior is distinct from '770e39329cb104493a26de0929e6bc4c044e20dbcbacbf6e16b776e5001639d0' then
    raise exception 'March 24 registered migration checksum mismatch';
  end if;
  select checksum into prior from public.r12_schema_migrations
   where migration_name='supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql';
  if prior is distinct from 'c685e2fe260a0b61192a3944760d233959560cf058747a13a36522dd3679d4fa' then
    raise exception 'March 26 registered migration checksum mismatch';
  end if;
  select checksum into prior from public.r12_schema_migrations
   where migration_name='supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql';
  if prior is not null and prior is distinct from 'ef71f28a7e5770e18affd9f8013629e4c82574df480bc202e56d7e32650ef686' then
    raise exception 'March 28 migration name is already registered with a different checksum';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(
    'supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql',
    'ef71f28a7e5770e18affd9f8013629e4c82574df480bc202e56d7e32650ef686',
    'manual-forward-release',
    'Verified already-applied Madhouse terms timestamp, tenant payment routing, annual fee guard and Stripe audit corrections; no function definitions changed'
  )
  on conflict(migration_name) do nothing;
end;
$ledger_registration$;

do $ledger_postflight$
begin
  if not exists (
    select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql'
      and checksum='ef71f28a7e5770e18affd9f8013629e4c82574df480bc202e56d7e32650ef686'
  ) then
    raise exception 'March 28 forward verification migration registration failed';
  end if;
end;
$ledger_postflight$;

commit;
