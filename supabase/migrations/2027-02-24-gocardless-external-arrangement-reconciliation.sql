-- Register verified, externally-managed GoCardless arrangements and import
-- confirmed historical payments without creating provider-side resources.
-- Existing R12 collection flows retain their default collection_control.
begin;

alter table public.club_membership_billing_arrangements
  add column if not exists collection_control text not null default 'r12',
  add column if not exists provider_plan_reference text;
alter table public.club_membership_billing_obligations
  add column if not exists provider_plan_reference text;

do $constraints$
begin
  if not exists (select 1 from pg_constraint where conrelid='public.club_membership_billing_arrangements'::regclass and conname='club_billing_arrangement_collection_control_check') then
    alter table public.club_membership_billing_arrangements add constraint club_billing_arrangement_collection_control_check check (collection_control in ('r12','external'));
  end if;
end;
$constraints$;

create unique index if not exists club_billing_gc_plan_reference_uq
  on public.club_membership_billing_arrangements(organisation_id,provider_account_key,provider_plan_reference)
  where provider_type='gocardless' and provider_account_key is not null and provider_plan_reference is not null;
create unique index if not exists club_billing_obligation_gc_plan_payment_uq
  on public.club_membership_billing_obligations(organisation_id,provider_account_key,provider_payment_reference)
  where provider_type='gocardless' and provider_account_key is not null and provider_payment_reference is not null;

create or replace function public.club_guard_external_gocardless_arrangement()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.collection_control='external' and (
    new.collection_control is distinct from old.collection_control
    or new.provider_type is distinct from old.provider_type
    or new.membership_id is distinct from old.membership_id
    or new.organisation_id is distinct from old.organisation_id
    or new.user_id is distinct from old.user_id
    or new.customer_id is distinct from old.customer_id
    or new.provider_account_key is distinct from old.provider_account_key
    or new.provider_customer_reference is distinct from old.provider_customer_reference
    or new.provider_subscription_reference is distinct from old.provider_subscription_reference
    or new.provider_plan_reference is distinct from old.provider_plan_reference
  ) then
    raise exception 'Externally managed GoCardless arrangement cannot be converted or reassigned' using errcode='42501';
  end if;
  return new;
end;
$$;
drop trigger if exists club_guard_external_gocardless_arrangement on public.club_membership_billing_arrangements;
create trigger club_guard_external_gocardless_arrangement before update on public.club_membership_billing_arrangements
for each row execute function public.club_guard_external_gocardless_arrangement();

-- Existing verified account-linking is also an external arrangement. Mark it
-- blocked so a later worker enablement cannot create duplicate R12 collections.
do $link_external_patch$
declare fn oid:=to_regprocedure('public.club_link_verified_gocardless_arrangement(uuid,uuid,uuid,text,text,text,text,text)'); before_fn pg_proc%rowtype; after_fn pg_proc%rowtype; definition text; patched text;
begin
  if fn is null then raise exception 'Verified GoCardless arrangement-link RPC is missing'; end if;
  select * into before_fn from pg_proc where oid=fn; definition:=pg_get_functiondef(fn);
  if position('collection_control=''external''' in definition)=0 then
    if definition !~* 'if\s+a\.provider_account_key\s*=\s*p_account_key\s+then\s+return\s+jsonb_build_object' then
      raise exception 'GoCardless arrangement-link idempotency branch differs from the reviewed version';
    end if;
    patched:=regexp_replace(definition,
      'if\s+a\.provider_account_key\s*=\s*p_account_key\s+then\s+return\s+jsonb_build_object\(''linked'',true,''already_linked'',true,''arrangement_id'',a\.id\);\s+end\s+if;',
      'if a.provider_account_key=p_account_key then if a.collection_control is distinct from ''external'' or a.collection_status is distinct from ''blocked'' then update public.club_membership_billing_arrangements set collection_control=''external'',collection_status=''blocked'',updated_at=now() where id=a.id and organisation_id=p_organisation_id; insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata) values(p_organisation_id,p_actor_user_id,actor_role,''gocardless.external_collection_control_applied'',''membership_billing_arrangement'',a.id,btrim(p_reason),jsonb_build_object(''account_key'',p_account_key,''collection_control'',''external'',''collection_status'',''blocked'')); end if; return jsonb_build_object(''linked'',true,''already_linked'',true,''arrangement_id'',a.id); end if;','i');
    if patched=definition then raise exception 'Could not make existing linked arrangements external and blocked'; end if;
    patched:=regexp_replace(patched,
      'update\s+public\.club_membership_billing_arrangements\s+set\s+provider_account_key\s*=\s*p_account_key\s*,\s*updated_at\s*=\s*now\(\)\s+where\s+id\s*=\s*a\.id\s+and\s+organisation_id\s*=\s*p_organisation_id;',
      'update public.club_membership_billing_arrangements set provider_account_key=p_account_key,collection_control=''external'',collection_status=''blocked'',updated_at=now() where id=a.id and organisation_id=p_organisation_id;','i');
    if position('collection_control=''external''' in patched)=0 or position('collection_status=''blocked''' in patched)=0 then
      raise exception 'GoCardless arrangement-link external guard postflight failed';
    end if;
    execute patched;
  end if;
  select * into after_fn from pg_proc where oid=fn;
  if after_fn.proowner is distinct from before_fn.proowner or after_fn.prosecdef is distinct from before_fn.prosecdef or after_fn.proconfig is distinct from before_fn.proconfig or after_fn.proacl is distinct from before_fn.proacl or after_fn.proargtypes is distinct from before_fn.proargtypes or after_fn.prorettype is distinct from before_fn.prorettype then raise exception 'GoCardless arrangement-link RPC metadata changed'; end if;
  definition:=pg_get_functiondef(fn);
  if position('collection_control=''external''' in definition)=0 or position('collection_status=''blocked''' in definition)=0 then raise exception 'Existing GoCardless arrangement link is not external and blocked'; end if;
end;
$link_external_patch$;

create or replace function public.club_import_verified_gocardless_arrangement(
  p_actor_user_id uuid,p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,
  p_account_key text,p_provider_customer_reference text,p_provider_mandate_reference text,
  p_provider_plan_reference text,p_amount_minor integer,p_currency text,p_frequency text,
  p_next_due_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; c public.club_customers%rowtype; m public.club_memberships%rowtype; holder_count integer; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then raise exception 'GoCardless reconciliation requires the authenticated application service' using errcode='42501'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'GoCardless reconciliation management access is not permitted' using errcode='42501'; end if;
  if p_account_key is null or p_account_key not in ('carlton','rotherham') or p_provider_customer_reference is null or p_provider_customer_reference !~ '^CU[A-Za-z0-9_-]+$'
    or p_provider_mandate_reference !~ '^MD[A-Za-z0-9_-]+$' or p_provider_plan_reference !~ '^SB[A-Za-z0-9_-]+$'
    or p_provider_mandate_reference is null or p_provider_plan_reference is null or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP' or p_frequency is null or p_frequency not in ('weekly','monthly','quarterly','annual','other')
    or p_next_due_at is null or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Verified GoCardless arrangement evidence is invalid' using errcode='22023';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for share;
  if c.id is null or c.user_id is null or m.id is null or m.status is distinct from 'active'
    or not exists(select 1 from public.club_membership_holders where membership_id=m.id and organisation_id=p_organisation_id and user_id=c.user_id) then
    raise exception 'Selected Club customer, membership and verified R12 holder do not agree' using errcode='23514';
  end if;
  select count(*) into holder_count from public.club_membership_holders where membership_id=m.id and organisation_id=p_organisation_id;
  if holder_count<>1 then raise exception 'Shared or multi-holder memberships require individual review before billing mapping' using errcode='23514'; end if;
  if exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id) then
    select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id for update;
    if a.collection_control='external' and a.provider_type='gocardless' and a.provider_account_key=p_account_key
      and a.provider_customer_reference=p_provider_customer_reference and a.provider_subscription_reference=p_provider_mandate_reference
      and a.provider_plan_reference=p_provider_plan_reference then return jsonb_build_object('arrangement_id',a.id,'already_registered',true); end if;
    raise exception 'Membership already has a billing arrangement; do not replace it during reconciliation' using errcode='23505';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and provider_type='gocardless'
    and ((provider_account_key=p_account_key and (provider_subscription_reference=p_provider_mandate_reference or provider_plan_reference=p_provider_plan_reference))
      or (provider_account_key is not null and provider_account_key<>p_account_key and (provider_subscription_reference=p_provider_mandate_reference or provider_plan_reference=p_provider_plan_reference)))) then
    raise exception 'Provider mandate or subscription is already mapped or conflicts across accounts' using errcode='23505';
  end if;
  insert into public.club_membership_billing_arrangements(
    organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,state,provider_authority_state,collection_status,collection_control
  ) values (
    p_organisation_id,m.id,c.user_id,c.id,'gocardless','direct_debit',p_provider_customer_reference,
    p_provider_mandate_reference,p_account_key,p_provider_plan_reference,p_amount_minor,p_currency,p_frequency,
    p_next_due_at,'active','active','blocked','external'
  ) returning * into a;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.external_arrangement_registered','membership_billing_arrangement',a.id,btrim(p_reason),
    jsonb_build_object('account_key',p_account_key,'customer_reference',p_provider_customer_reference,'mandate_reference',p_provider_mandate_reference,'subscription_reference',p_provider_plan_reference,'collection_control','external'));
  return jsonb_build_object('arrangement_id',a.id,'already_registered',false);
end;
$$;

create or replace function public.club_import_verified_gocardless_payment(
  p_actor_user_id uuid,p_organisation_id uuid,p_arrangement_id uuid,p_account_key text,
  p_provider_payment_reference text,p_provider_status text,p_amount_minor integer,p_currency text,
  p_charge_date date,p_occurred_at timestamptz,p_coverage_start_at timestamptz,p_coverage_end_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; a public.club_membership_billing_arrangements%rowtype; m public.club_memberships%rowtype; o public.club_membership_billing_obligations%rowtype; payment_id uuid; period_key text; event_key text; duplicate_row public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then raise exception 'GoCardless payment reconciliation requires the authenticated application service' using errcode='42501'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'GoCardless payment reconciliation management access is not permitted' using errcode='42501'; end if;
  if p_account_key is null or p_account_key not in ('carlton','rotherham') or p_provider_payment_reference is null or p_provider_payment_reference !~ '^PM[A-Za-z0-9_-]+$'
    or p_provider_status is null or p_provider_status not in ('confirmed','paid_out') or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
    or p_occurred_at is null or p_coverage_start_at is null or p_coverage_end_at is null or p_coverage_end_at<=p_coverage_start_at
    or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then raise exception 'Confirmed payment or covered period evidence is invalid' using errcode='22023'; end if;
  select * into a from public.club_membership_billing_arrangements where id=p_arrangement_id and organisation_id=p_organisation_id for update;
  if not found or a.provider_type<>'gocardless' or a.collection_control<>'external' or a.provider_account_key is distinct from p_account_key
    or a.provider_authority_state is null or a.provider_authority_state not in ('active','expired','cancelled','replaced') then raise exception 'Payment does not match an externally managed GoCardless arrangement' using errcode='23514'; end if;
  select * into m from public.club_memberships where id=a.membership_id and organisation_id=a.organisation_id for share;
  if not found or not exists(select 1 from public.club_membership_holders where membership_id=m.id and organisation_id=m.organisation_id and user_id=a.user_id)
    or not exists(select 1 from public.club_customers where id=a.customer_id and organisation_id=a.organisation_id and user_id=a.user_id) then raise exception 'Billing identity no longer matches its verified membership holder' using errcode='23514'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_provider_payment_reference));
  select * into duplicate_row from public.club_membership_billing_obligations where organisation_id=p_organisation_id and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference for update;
  if found then
    if duplicate_row.arrangement_id=a.id and duplicate_row.amount_minor=p_amount_minor and duplicate_row.currency=p_currency
      and duplicate_row.coverage_start_at=p_coverage_start_at and duplicate_row.coverage_end_at=p_coverage_end_at and duplicate_row.collection_settled_at is not null then
      return jsonb_build_object('obligation_id',duplicate_row.id,'already_imported',true);
    end if;
    if duplicate_row.arrangement_id=a.id and duplicate_row.provider_account_key=p_account_key
      and duplicate_row.amount_minor=p_amount_minor and duplicate_row.currency=p_currency
      and duplicate_row.state='payment_pending' and duplicate_row.collection_settled_at is null then
      update public.club_membership_billing_obligations set state='paid',last_paid_at=p_occurred_at,last_payment_reference=p_provider_payment_reference,
        provider_status=p_provider_status,provider_charge_date=p_charge_date,provider_created_at=p_occurred_at,last_provider_event_at=p_occurred_at,
        collection_settled_at=p_occurred_at,coverage_start_at=p_coverage_start_at,coverage_end_at=p_coverage_end_at,next_due_at=p_coverage_end_at,updated_at=now()
        where id=duplicate_row.id returning * into o;
      insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
        values(p_organisation_id,o.id,p_amount_minor,p_currency,p_provider_payment_reference,event_key,p_occurred_at) returning id into payment_id;
      update public.club_membership_billing_arrangements set
        coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,p_coverage_end_at),p_coverage_end_at),
        last_successful_payment_at=greatest(coalesce(last_successful_payment_at,p_occurred_at),p_occurred_at),
        collection_status='blocked',updated_at=now() where id=a.id;
      insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
        values(p_organisation_id,'gocardless',event_key,'historical_payment_import',o.id,jsonb_build_object('account_key',p_account_key,'status',p_provider_status,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at),p_occurred_at,p_provider_payment_reference)
        on conflict(organisation_id,provider_type,provider_event_key) do nothing;
      insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
        values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.historical_payment_imported','membership_billing_payment',payment_id,btrim(p_reason),
          jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at,'membership_status_changed',false,'membership_dates_changed',false,'collection_created',false));
      return jsonb_build_object('obligation_id',o.id,'payment_id',payment_id,'already_imported',false,'pending_upgraded',true,'paid_through_at',p_coverage_end_at);
    end if;
    raise exception 'GoCardless payment reference is already recorded against different evidence' using errcode='23505';
  end if;
  period_key:='external-payment:'||p_provider_payment_reference;
  event_key:='historical-import:'||p_account_key||':'||p_provider_payment_reference;
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,period_key,state,last_paid_at,last_payment_reference,
    provider_payment_reference,provider_status,provider_charge_date,provider_created_at,last_provider_event_at,
    collection_settled_at,coverage_start_at,coverage_end_at
  ) values (
    a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,'gocardless','direct_debit',
    a.provider_customer_reference,a.provider_subscription_reference,p_account_key,a.provider_plan_reference,
    p_amount_minor,p_currency,a.frequency,p_coverage_end_at,period_key,'paid',p_occurred_at,p_provider_payment_reference,
    p_provider_payment_reference,p_provider_status,p_charge_date,p_occurred_at,p_occurred_at,
    p_occurred_at,p_coverage_start_at,p_coverage_end_at
  ) returning * into o;
  insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
    values(p_organisation_id,o.id,p_amount_minor,p_currency,p_provider_payment_reference,event_key,p_occurred_at) returning id into payment_id;
  insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
    values(p_organisation_id,'gocardless',event_key,'historical_payment_import',o.id,jsonb_build_object('account_key',p_account_key,'status',p_provider_status,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at),p_occurred_at,p_provider_payment_reference)
    on conflict(organisation_id,provider_type,provider_event_key) do nothing;
  update public.club_membership_billing_arrangements set
    coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,p_coverage_end_at),p_coverage_end_at),
    last_successful_payment_at=greatest(coalesce(last_successful_payment_at,p_occurred_at),p_occurred_at),
    collection_status='blocked',updated_at=now() where id=a.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.historical_payment_imported','membership_billing_payment',payment_id,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at,'membership_status_changed',false,'membership_dates_changed',false,'collection_created',false));
  return jsonb_build_object('obligation_id',o.id,'payment_id',payment_id,'already_imported',false,'paid_through_at',p_coverage_end_at);
end;
$$;

-- Record an already-existing provider payment while it is still pending.
-- This creates only the local pending obligation used for future webhook
-- reconciliation. It does not create a payment ledger row or provider charge.
create or replace function public.club_register_gocardless_pending_payment(
  p_actor_user_id uuid,p_organisation_id uuid,p_arrangement_id uuid,p_account_key text,
  p_provider_payment_reference text,p_provider_status text,p_amount_minor integer,p_currency text,
  p_charge_date date,p_provider_created_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; a public.club_membership_billing_arrangements%rowtype; m public.club_memberships%rowtype; o public.club_membership_billing_obligations%rowtype; due_at timestamptz;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then raise exception 'GoCardless payment reconciliation requires the authenticated application service' using errcode='42501'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'GoCardless payment reconciliation management access is not permitted' using errcode='42501'; end if;
  if p_account_key is null or p_account_key not in ('carlton','rotherham') or p_provider_payment_reference is null or p_provider_payment_reference !~ '^PM[A-Za-z0-9_-]+$'
    or p_provider_status is null or p_provider_status not in ('pending_submission','submitted') or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
    or (p_charge_date is null and p_provider_created_at is null) or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Pending GoCardless payment evidence is invalid' using errcode='22023';
  end if;
  select * into a from public.club_membership_billing_arrangements where id=p_arrangement_id and organisation_id=p_organisation_id for update;
  if not found or a.provider_type<>'gocardless' or a.collection_control<>'external' or a.provider_account_key is distinct from p_account_key
    or a.provider_authority_state is null or a.provider_authority_state not in ('active','expired','cancelled','replaced') then
    raise exception 'Payment does not match an externally managed GoCardless arrangement' using errcode='23514';
  end if;
  select * into m from public.club_memberships where id=a.membership_id and organisation_id=a.organisation_id for share;
  if not found or not exists(select 1 from public.club_membership_holders where membership_id=m.id and organisation_id=m.organisation_id and user_id=a.user_id)
    or not exists(select 1 from public.club_customers where id=a.customer_id and organisation_id=a.organisation_id and user_id=a.user_id) then
    raise exception 'Billing identity no longer matches its verified membership holder' using errcode='23514';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_provider_payment_reference));
  select * into o from public.club_membership_billing_obligations where organisation_id=p_organisation_id and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference for update;
  if found then
    if o.arrangement_id=a.id and o.provider_account_key=p_account_key and o.amount_minor=p_amount_minor and o.currency=p_currency
      and o.state='payment_pending' and o.collection_settled_at is null then
      return jsonb_build_object('obligation_id',o.id,'already_registered',true);
    end if;
    raise exception 'Provider payment reference already exists with conflicting evidence' using errcode='23505';
  end if;
  due_at:=coalesce(p_charge_date::timestamp at time zone 'UTC',p_provider_created_at);
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,period_key,state,provider_payment_reference,provider_status,
    provider_charge_date,provider_created_at
  ) values (
    a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,'gocardless','direct_debit',
    a.provider_customer_reference,a.provider_subscription_reference,p_account_key,a.provider_plan_reference,
    p_amount_minor,p_currency,a.frequency,due_at,'external-payment:'||p_provider_payment_reference,'payment_pending',
    p_provider_payment_reference,p_provider_status,p_charge_date,p_provider_created_at
  ) returning * into o;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.pending_payment_registered','membership_billing_obligation',o.id,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'provider_status',p_provider_status,'collection_created',false,'payment_record_created',false,'membership_status_changed',false));
  return jsonb_build_object('obligation_id',o.id,'already_registered',false,'payment_record_created',false);
end;
$$;

-- Externally managed arrangements are never eligible for the R12 collection worker.
do $worker_patch$
declare fn oid:=to_regprocedure('public.club_claim_due_gocardless_collections(integer,text,integer)'); before_fn pg_proc%rowtype; after_fn pg_proc%rowtype; definition text; patched text;
begin
  if fn is null then raise exception 'GoCardless collection claim RPC is missing'; end if;
  select * into before_fn from pg_proc where oid=fn; definition:=pg_get_functiondef(fn);
  if position('a.collection_control=''r12''' in definition)>0 then return; end if;
  if position('a.provider_type=''gocardless''' in definition)=0 or position('collection_status in' in definition)=0 then raise exception 'GoCardless collection claim function differs from the expected definition'; end if;
  patched:=replace(definition,'where a.provider_type=''gocardless''','where a.provider_type=''gocardless'' and a.collection_control=''r12''');
  if patched=definition then raise exception 'Could not add external collection exclusion'; end if;
  execute patched; select * into after_fn from pg_proc where oid=fn;
  if after_fn.proowner is distinct from before_fn.proowner or after_fn.prosecdef is distinct from before_fn.prosecdef or after_fn.proconfig is distinct from before_fn.proconfig or after_fn.proacl is distinct from before_fn.proacl or after_fn.proargtypes is distinct from before_fn.proargtypes or after_fn.prorettype is distinct from before_fn.prorettype then raise exception 'Collection claim RPC metadata changed'; end if;
  if position('a.collection_control=''r12''' in pg_get_functiondef(fn))=0 then raise exception 'External collection exclusion postflight failed'; end if;
end;
$worker_patch$;

-- Keep signed provider-event reconciliation active for external arrangements,
-- but do not create an R12 future obligation or mark those arrangements
-- claimable. The current provider payment itself is still recorded normally.
do $external_event_patch$
declare
  fn oid;
  before_fn pg_proc%rowtype;
  after_fn pg_proc%rowtype;
  definition text;
  patched text;
  next_obligation text := 'values(a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,a.provider_type,a.payment_method_family,a.provider_customer_reference,a.provider_subscription_reference,a.amount_minor,a.currency,a.frequency,next_due,next_period,next_due,public.club_next_membership_billing_due(next_due,a.frequency)) on conflict(arrangement_id,period_key) do nothing;';
  guarded_obligation text := 'select a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,a.provider_type,a.payment_method_family,a.provider_customer_reference,a.provider_subscription_reference,a.amount_minor,a.currency,a.frequency,next_due,next_period,next_due,public.club_next_membership_billing_due(next_due,a.frequency) where a.collection_control=''r12'' on conflict(arrangement_id,period_key) do nothing;';
  ready_state text := 'collection_status=case when provider_authority_state=''active'' then ''ready'' else ''blocked'' end';
  guarded_state text := 'collection_status=case when collection_control=''external'' then ''blocked'' when provider_authority_state=''active'' then ''ready'' else ''blocked'' end';
  mandate_ready_state text := 'collection_status=case when p_provider_status=''active'' then ''ready'' else ''blocked'' end';
  mandate_guarded_state text := 'collection_status=case when collection_control=''external'' then ''blocked'' when p_provider_status=''active'' then ''ready'' else ''blocked'' end';
begin
  fn:=to_regprocedure('public.club_reconcile_gocardless_collection_event(text,text,text,timestamptz,text,boolean)');
  if fn is null then raise exception 'GoCardless payment reconciliation RPC is missing'; end if;
  select * into before_fn from pg_proc where oid=fn;
  definition:=pg_get_functiondef(fn);
  if position('where a.collection_control=''r12''' in definition)=0 then
    if position(next_obligation in definition)=0 then raise exception 'GoCardless payment reconciliation insert differs from the reviewed version'; end if;
    patched:=replace(definition,next_obligation,guarded_obligation);
  else patched:=definition; end if;
  if position(guarded_state in patched)=0 then
    if position(ready_state in patched)=0 then raise exception 'GoCardless payment arrangement state update differs from the reviewed version'; end if;
    patched:=replace(patched,ready_state,guarded_state);
  end if;
  if patched<>definition then execute patched; end if;
  select * into after_fn from pg_proc where oid=fn;
  if after_fn.proowner is distinct from before_fn.proowner or after_fn.prosecdef is distinct from before_fn.prosecdef or after_fn.proconfig is distinct from before_fn.proconfig or after_fn.proacl is distinct from before_fn.proacl or after_fn.proargtypes is distinct from before_fn.proargtypes or after_fn.prorettype is distinct from before_fn.prorettype then raise exception 'GoCardless payment reconciliation RPC metadata changed'; end if;
  definition:=pg_get_functiondef(fn);
  if position('where a.collection_control=''r12''' in definition)=0 or position('collection_control=''external'' then ''blocked''' in definition)=0 then raise exception 'GoCardless payment reconciliation external guard postflight failed'; end if;

  fn:=to_regprocedure('public.club_reconcile_gocardless_mandate_event(text,text,text,timestamptz)');
  if fn is null then raise exception 'GoCardless mandate reconciliation RPC is missing'; end if;
  select * into before_fn from pg_proc where oid=fn;
  definition:=pg_get_functiondef(fn);
  -- The mandate RPC derives readiness from the incoming provider event
  -- (p_provider_status), unlike the payment RPC above, which uses the stored
  -- provider_authority_state. Preserve that event-state logic.
  if position(mandate_guarded_state in definition)=0 then
    if position(mandate_ready_state in definition)=0 then raise exception 'GoCardless mandate arrangement state update differs from the reviewed version'; end if;
    patched:=replace(definition,mandate_ready_state,mandate_guarded_state);
    if patched=definition then raise exception 'Could not add the external GoCardless mandate collection guard'; end if;
    execute patched;
  end if;
  select * into after_fn from pg_proc where oid=fn;
  if after_fn.proowner is distinct from before_fn.proowner or after_fn.prosecdef is distinct from before_fn.prosecdef or after_fn.proconfig is distinct from before_fn.proconfig or after_fn.proacl is distinct from before_fn.proacl or after_fn.proargtypes is distinct from before_fn.proargtypes or after_fn.prorettype is distinct from before_fn.prorettype then raise exception 'GoCardless mandate reconciliation RPC metadata changed'; end if;
  if position(mandate_guarded_state in pg_get_functiondef(fn))=0 then raise exception 'GoCardless mandate external guard postflight failed'; end if;
end;
$external_event_patch$;

revoke all on function public.club_guard_external_gocardless_arrangement() from public,anon,authenticated;
revoke all on function public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text) from public,anon,authenticated;
revoke all on function public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text) from public,anon,authenticated;
revoke all on function public.club_register_gocardless_pending_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,text) from public,anon,authenticated;
grant execute on function public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text),public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text) to service_role;
grant execute on function public.club_register_gocardless_pending_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,text) to service_role;

comment on column public.club_membership_billing_arrangements.collection_control is 'R12 collection worker owner. External GoCardless arrangements remain excluded from R12-created collections.';
comment on function public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text) is 'Imports an independently verified historical GoCardless payment and explicitly reviewed coverage period. Does not change membership status or dates and never initiates a provider collection.';

commit;
