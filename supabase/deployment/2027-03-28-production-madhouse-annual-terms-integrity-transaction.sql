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
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='terms_accepted_at')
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
declare fn regprocedure; d text; original text; compact text; route_expr text;
begin
  fn:=to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)');
  d:=pg_get_functiondef(fn); original:=d;
  d:=replace(d,
    'when v_checkout=''monthly_recurring'' then ''card''',
    'when v_checkout=''monthly_recurring'' and v_slug=''madhouse-gym'' then ''card'' when v_checkout=''monthly_recurring'' then ''card_and_direct_debit''');
  -- This replacement applies to both the UPDATE assignment and the INSERT
  -- value. The directly corrected Production expression is already a no-op.
  d:=replace(d,
    'case when v_checkout=''monthly_recurring'' then ''stripe'' end',
    'case when v_checkout=''monthly_recurring'' and v_slug=''madhouse-gym'' then ''stripe'' when v_checkout=''monthly_recurring'' then ''gocardless'' end');
  d:=replace(d,
    'case when v_checkout=''monthly_recurring'' then case when v_slug=''madhouse-gym'' then ''stripe'' else ''gocardless'' end end',
    'case when v_checkout=''monthly_recurring'' and v_slug=''madhouse-gym'' then ''stripe'' when v_checkout=''monthly_recurring'' then ''gocardless'' end');
  -- Preserve customer consent on the join request as well as the customer
  -- record. The acceptance input is validated before these branches execute.
  d:=replace(d,
    'location_id=p_location_id,status=v_status',
    'location_id=p_location_id,terms_accepted_at=coalesce(terms_accepted_at,now()),status=v_status');
  d:=replace(d,
    'location_id,status,idempotency_key',
    'location_id,terms_accepted_at,status,idempotency_key');
  d:=replace(d,
    'v_product.id,p_location_id,v_status',
    'v_product.id,p_location_id,now(),v_status');
  if d not like '%v_slug=''madhouse-gym'' then ''card''%'
     or d not like '%v_checkout=''monthly_recurring'' then ''card_and_direct_debit''%'
     or d not like '%when v_checkout=''monthly_recurring'' then ''gocardless'' end%' then
    raise exception 'Could not preserve Madhouse Stripe and non-Madhouse GoCardless routing';
  end if;
  if position('terms_accepted_at=coalesce(terms_accepted_at,now())' in d)=0
     or d not like '%location_id,terms_accepted_at,status,idempotency_key%'
     or d not like '%p_location_id,now(),v_status%' then
    raise exception 'Could not safely initialise join-request agreement acceptance on both paths';
  end if;
  compact:=regexp_replace(lower(d),'[[:space:]]+','','g');
  route_expr:='casewhenv_checkout=''monthly_recurring''andv_slug=''madhouse-gym''then''stripe''whenv_checkout=''monthly_recurring''then''gocardless''end';
  if (length(compact)-length(replace(compact,route_expr,'')))/length(route_expr)<2 then
    raise exception 'Both UPDATE and INSERT recurring-provider assignments were not corrected';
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

do $postflight$
declare d text; compact text; request_rpc text;
begin
  d:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  if position('terms_accepted_at=coalesce(terms_accepted_at,now())' in d)=0
     or position('v_slug=''madhouse-gym'' then ''card''' in d)=0
     or position('v_checkout=''monthly_recurring'' then ''card_and_direct_debit''' in d)=0
     or position('when v_checkout=''monthly_recurring'' then ''gocardless'' end' in d)=0 then
    raise exception 'Joining timestamp or tenant payment routing verification failed';
  end if;
  compact:=regexp_replace(lower(d),'[[:space:]]+','','g');
  if compact !~ 'updatepublic\.club_membership_join_requestsset[^;]*location_id=p_location_id,terms_accepted_at=coalesce\(terms_accepted_at,now\(\)\),status=v_status'
     or compact !~ 'insertintopublic\.club_membership_join_requests\([^)]*location_id,terms_accepted_at,status,idempotency_key\)values\([^;]*p_location_id,now\(\),v_status' then
    raise exception 'Joining request terms acceptance timestamp is missing from UPDATE or INSERT';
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
     then
    raise exception 'Annual joining fee correction or promotion preservation verification failed';
  end if;
  request_rpc:=lower(pg_get_functiondef('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure));
  if request_rpc !~ 'joining fee changed after stripe checkout began'
     or request_rpc !~ 'stripe_checkout_generation[[:space:]]*>[[:space:]]*0' then
    raise exception 'Targeted existing annual joining-attempt protection is absent';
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
  if prior is not null and prior<>'395a58c6c864423d7375c14ed7fe148a91b1eaa5f3b32a27735d1eee4ccaf98a' then raise exception 'March 28 forward migration checksum mismatch'; end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values('supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql','395a58c6c864423d7375c14ed7fe148a91b1eaa5f3b32a27735d1eee4ccaf98a','manual-forward-release','March 28 reconciled annual fee, saved RPC terms protection, tenant routing and audit actor corrections')
  on conflict(migration_name) do nothing;
end;
$ledger_registration$;
select migration_name,checksum,source,applied_at from public.r12_schema_migrations
where migration_name in ('supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql','supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql','supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql')
order by migration_name;
commit;
