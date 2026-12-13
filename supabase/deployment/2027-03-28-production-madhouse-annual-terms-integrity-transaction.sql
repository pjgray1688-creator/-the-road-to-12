-- March 28 forward correction: preserve the installed promotion-aware join RPC,
-- apply zero joining fee to annual Madhouse membership, and protect saved terms.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_organisations') is null
     or to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)') is null
     or to_regprocedure('public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)') is null
     or not exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and active and lower(slug)='madhouse-gym') then
    raise exception 'Madhouse annual terms correction prerequisites are absent';
  end if;
end;
$preflight$;
-- Apply missing tenant routing and audit actor corrections without replacing
-- installed function bodies or touching Stripe financial history imports.
do $route_and_audit_correction$
declare fn regprocedure; d text; original text;
begin
  fn:=to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)');
  d:=pg_get_functiondef(fn); original:=d;
  d:=replace(d,
    'when v_checkout=''monthly_recurring'' then ''card''',
    'when v_checkout=''monthly_recurring'' and v_slug=''madhouse-gym'' then ''card'' when v_checkout=''monthly_recurring'' then ''card_and_direct_debit''');
  d:=replace(d,
    'recurring_provider=case when v_checkout=''monthly_recurring'' then ''stripe'' end',
    'recurring_provider=case when v_checkout=''monthly_recurring'' then case when v_slug=''madhouse-gym'' then ''stripe'' else ''gocardless'' end end');
  if d not like '%v_slug=''madhouse-gym'' then ''card''%'
     or d not like '%v_checkout=''monthly_recurring'' then ''card_and_direct_debit''%'
     or d not like '%then ''stripe'' else ''gocardless'' end end%' then
    raise exception 'Could not preserve Madhouse Stripe and non-Madhouse GoCardless routing';
  end if;
  if d is distinct from original then execute d; end if;

  fn:=to_regprocedure('public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)');
  d:=pg_get_functiondef(fn);
  if position('actor_user_id' in d)=0 then
    original:=d;
    d:=replace(d,'insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)',
      'insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)');
    d:=replace(d,'values(flow.organisation_id,''membership_stripe_''',
      'values(flow.organisation_id,flow.created_by,(select cm.role from public.club_members cm where cm.organisation_id=flow.organisation_id and cm.user_id=flow.created_by and cm.active),''membership_stripe_''');
    if d is not distinct from original or position('flow.created_by' in d)=0 then
      raise exception 'Could not add originating staff actor to setup-expiry audit';
    end if;
    execute d;
  end if;

  fn:=to_regprocedure('public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)');
  d:=pg_get_functiondef(fn);
  if position('actor_user_id' in d)=0 then
    original:=d;
    d:=replace(d,'insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)',
      'insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)');
    d:=replace(d,'values(flow.organisation_id,''membership_stripe_''',
      'values(flow.organisation_id,flow.created_by,(select cm.role from public.club_members cm where cm.organisation_id=flow.organisation_id and cm.user_id=flow.created_by and cm.active),''membership_stripe_''');
    if d is not distinct from original or position('flow.created_by' in d)=0 then
      raise exception 'Could not add originating staff actor to payment-event audit';
    end if;
    execute d;
  end if;
end;
$route_and_audit_correction$;
-- Preserve the installed promotion-aware optional-home-location RPC. Rewrite
-- only its annual Madhouse joining-fee calculation and obsolete configured-fee
-- guard. Monthly promotion date checks, offer evaluation and saved snapshots
-- remain exactly as they were in the installed function definition.
do $annual_fee_correction$
declare fn regprocedure; definition text; annual_position integer; annual_tail text; corrected_tail text; compact text;
begin
  fn:=to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)');
  if fn is null then raise exception 'Optional-home-location joining RPC is missing'; end if;
  select pg_get_functiondef(fn) into definition;
  annual_position:=strpos(lower(definition),'if r.checkout_kind=''annual_one_off''');
  if annual_position=0 then raise exception 'Annual checkout branch is missing from optional-home-location RPC'; end if;
  annual_tail:=substring(definition from annual_position);
  corrected_tail:=regexp_replace(
    annual_tail,
    $pattern$select[[:space:]]+coalesce\(sum\(amount_minor\),0\)::integer,count\(\*\)>0[[:space:]]+into[[:space:]]+v_joining_fee,v_fee_configured[[:space:]]+from[[:space:]]+public\.club_membership_initial_charges[[:space:]]+where[[:space:]]+organisation_id=p_organisation_id[[:space:]]+and[[:space:]]+product_id=p_product_id[[:space:]]+and[[:space:]]+charge_type='joining_fee'[[:space:]]+and[[:space:]]+required[[:space:]]+and[[:space:]]+active;$pattern$,
    'v_joining_fee:=0; v_fee_configured:=false;',
    'i'
  );
  corrected_tail:=regexp_replace(
    corrected_tail,
    $pattern$if[[:space:]]+not[[:space:]]+v_fee_configured[[:space:]]+then[[:space:]]+raise[[:space:]]+exception[[:space:]]+'Annual Madhouse joining fee is not configured'[[:space:]]+using[[:space:]]+errcode='55000';[[:space:]]+end[[:space:]]+if;$pattern$,
    '',
    'i'
  );
  compact:=regexp_replace(lower(corrected_tail),'[[:space:]]+','','g');
  if compact !~ 'v_joining_fee(:=|=)0;v_fee_configured(:=|=)false;'
     or position('annual madhouse joining fee is not configured' in lower(corrected_tail))>0 then
    raise exception 'Could not safely correct the annual fee branch without replacing promotion-aware joining logic';
  end if;
  if corrected_tail is distinct from annual_tail then
    execute substring(definition from 1 for annual_position-1)||corrected_tail;
  end if;
end;
$annual_fee_correction$;

-- Saved annual requests cannot be repriced on retry. Inspect snapshot JSON
-- recursively without binding to one version-specific snapshot object shape.
create or replace function public.club_madhouse_annual_offer_snapshot_inconsistent(p_snapshot jsonb,p_first_period_minor integer)
returns boolean language sql immutable set search_path=pg_catalog,public as $$
  with recursive nodes(value) as (
    select coalesce(p_snapshot,'{}'::jsonb)
    union all
    select child.value from nodes n cross join lateral (
      select e.value from jsonb_each(case when jsonb_typeof(n.value)='object' then n.value else '{}'::jsonb end) e
      union all
      select a.value from jsonb_array_elements(case when jsonb_typeof(n.value)='array' then n.value else '[]'::jsonb end) a
    ) child
  ), fields as (
    select e.key,e.value from nodes n
    cross join lateral jsonb_each(case when jsonb_typeof(n.value)='object' then n.value else '{}'::jsonb end) e
  )
  select exists(select 1 from fields f where
    (f.key in ('joining_fee_minor','joiningFeeMinor') and case
      when f.value::text ~ '^([0-9]+|"[0-9]+")$' then trim(both '"' from f.value::text)::numeric<>0 else true end)
    or (f.key in ('upfront_amount_minor','upfrontAmountMinor','first_period_minor','firstPeriodMinor') and case
      when f.value::text ~ '^([0-9]+|"[0-9]+")$'
        then trim(both '"' from f.value::text)::numeric<>p_first_period_minor else true end));
$$;
revoke all on function public.club_madhouse_annual_offer_snapshot_inconsistent(jsonb,integer) from public,anon,authenticated;

create or replace function public.club_guard_madhouse_annual_join_terms()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare old_row jsonb; new_row jsonb; snapshot_key text; snapshot_value jsonb;
begin
  if not exists(select 1 from public.club_organisations o where o.id=new.organisation_id and o.slug='madhouse-gym')
     then return new; end if;
  new_row:=to_jsonb(new);
  if tg_op='UPDATE' and old.checkout_kind='annual_one_off' and old.organisation_id=new.organisation_id then
    if old.joining_fee_minor is distinct from 0
       or old.upfront_amount_minor is distinct from old.first_period_minor then
      raise exception 'Existing Madhouse annual attempt has different saved payment terms; create a reviewed new attempt' using errcode='40001';
    end if;
    old_row:=to_jsonb(old);
    for snapshot_key in select e.key from jsonb_each(new_row) e
      where e.key ~* '((offer|promotion|promo).*snapshot|snapshot.*(offer|promotion|promo))' loop
      if old_row->snapshot_key is distinct from new_row->snapshot_key then
        raise exception 'Existing Madhouse annual offer snapshot cannot be changed during retry' using errcode='40001';
      end if;
    end loop;
  end if;
  if new.checkout_kind is distinct from 'annual_one_off' then return new; end if;
  if new.joining_fee_minor is distinct from 0
     or new.upfront_amount_minor is distinct from new.first_period_minor then
    raise exception 'Madhouse annual joining must retain the agreed zero joining fee and original upfront amount' using errcode='40001';
  end if;
  for snapshot_key,snapshot_value in select e.key,e.value from jsonb_each(new_row) e
    where e.key ~* '((offer|promotion|promo).*snapshot|snapshot.*(offer|promotion|promo))' loop
    if public.club_madhouse_annual_offer_snapshot_inconsistent(snapshot_value,new.first_period_minor) then
      raise exception 'Saved Madhouse annual offer snapshot conflicts with the agreed payment terms' using errcode='40001';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.club_guard_madhouse_annual_join_terms() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_annual_join_terms on public.club_membership_join_requests;
create trigger club_guard_madhouse_annual_join_terms before insert or update on public.club_membership_join_requests
for each row execute function public.club_guard_madhouse_annual_join_terms();

do $postflight$
declare d text; compact text;
begin
  d:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  if position('terms_accepted_at=coalesce(terms_accepted_at,now())' in d)=0
     or position('v_slug=''madhouse-gym'' then ''card''' in d)=0
     or position('v_checkout=''monthly_recurring'' then ''card_and_direct_debit''' in d)=0
     or position('then ''stripe'' else ''gocardless'' end end' in d)=0 then
    raise exception 'Joining timestamp or tenant payment routing verification failed';
  end if;
  d:=pg_get_functiondef('public.club_record_existing_member_stripe_setup_expiry(uuid,text,text,text,text)'::regprocedure);
  if position('actor_user_id' in d)=0 or position('flow.created_by' in d)=0 then
    raise exception 'Stripe setup-expiry audit actor verification failed';
  end if;
  d:=pg_get_functiondef('public.club_record_existing_member_stripe_event(uuid,text,text,timestamptz,text,text,text,text,text,text,text,text,integer,text,integer,text,text,bigint)'::regprocedure);
  if position('actor_user_id' in d)=0 or position('flow.created_by' in d)=0 then
    raise exception 'Stripe payment-event audit actor verification failed';
  end if;
  d:=pg_get_functiondef('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  compact:=regexp_replace(lower(d),'[[:space:]]+','','g');
  if compact !~ 'v_joining_fee(:=|=)0;v_fee_configured(:=|=)false;'
     or d !~* 'promotion|offer'
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_join_requests'::regclass and tgname='club_guard_madhouse_annual_join_terms' and not tgisinternal)
     or to_regprocedure('public.club_madhouse_annual_offer_snapshot_inconsistent(jsonb,integer)') is null then
    raise exception 'Annual joining fee, promotion preservation or saved-term protection verification failed';
  end if;
end;
$postflight$;
do $ledger_registration$
declare prior text;
begin
  select checksum into prior from public.r12_schema_migrations where migration_name='supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql';
  if prior is distinct from '770e39329cb104493a26de0929e6bc4c044e20dbcbacbf6e16b776e5001639d0' then raise exception 'March 24 authoritative registered checksum mismatch'; end if;
  select checksum into prior from public.r12_schema_migrations where migration_name='supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql';
  if prior is distinct from 'c685e2fe260a0b61192a3944760d233959560cf058747a13a36522dd3679d4fa' then raise exception 'March 26 authoritative registered checksum mismatch'; end if;
  select checksum into prior from public.r12_schema_migrations where migration_name='supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql';
  if prior is not null and prior<>'f8b62208fbe8813d98207bdca2ba244a48d9e995903df90d98f8d0a2e6d12b5c' then raise exception 'March 28 forward migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values('supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql','f8b62208fbe8813d98207bdca2ba244a48d9e995903df90d98f8d0a2e6d12b5c','manual-forward-release','March 28 Madhouse annual fee, offer snapshot, tenant-route and audit actor correction')
  on conflict(migration_name) do nothing;
end;
$ledger_registration$;
select migration_name,checksum,source,applied_at from public.r12_schema_migrations
where migration_name in (
 'supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql',
 'supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql',
 'supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql')
order by migration_name;
commit;
