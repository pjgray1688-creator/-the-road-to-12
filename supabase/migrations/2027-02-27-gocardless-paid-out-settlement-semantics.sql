-- GoCardless confirmed means the payment completed at provider level but has
-- not necessarily been paid out to the merchant. Only paid_out is financial
-- receipt evidence in the R12 payment ledger. External arrangements remain
-- blocked from R12 collections and never create a successor obligation.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text)') is null
     or to_regprocedure('public.club_register_gocardless_pending_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,text)') is null
     or to_regprocedure('public.club_reconcile_gocardless_collection_event(text,text,text,timestamptz,text,boolean)') is null then
    raise exception 'Reviewed GoCardless reconciliation functions are missing';
  end if;
end;
$preflight$;

create or replace function public.club_import_verified_gocardless_payment(
  p_actor_user_id uuid,p_organisation_id uuid,p_arrangement_id uuid,p_account_key text,
  p_provider_payment_reference text,p_provider_status text,p_amount_minor integer,p_currency text,
  p_charge_date date,p_occurred_at timestamptz,p_coverage_start_at timestamptz,p_coverage_end_at timestamptz,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor_role text; a public.club_membership_billing_arrangements%rowtype;
  m public.club_memberships%rowtype; o public.club_membership_billing_obligations%rowtype;
  payment_id uuid; period_key text; event_key text; duplicate_row public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' or p_actor_user_id is null then raise exception 'GoCardless payment reconciliation requires the authenticated application service' using errcode='42501'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'GoCardless payment reconciliation management access is not permitted' using errcode='42501'; end if;
  if p_account_key is null or p_account_key not in ('carlton','rotherham') or p_provider_payment_reference is null or p_provider_payment_reference !~ '^PM[A-Za-z0-9_-]+$'
    or p_provider_status is distinct from 'paid_out' or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
    or p_occurred_at is null or p_coverage_start_at is null or p_coverage_end_at<=p_coverage_start_at
    or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Only a paid-out provider payment with reviewed coverage can be imported' using errcode='22023';
  end if;
  select * into a from public.club_membership_billing_arrangements where id=p_arrangement_id and organisation_id=p_organisation_id for update;
  if not found or a.provider_type<>'gocardless' or a.collection_control<>'external' or a.provider_account_key is distinct from p_account_key
    or a.provider_authority_state is null or a.provider_authority_state not in ('active','expired','cancelled','replaced') then raise exception 'Payment does not match an externally managed GoCardless arrangement' using errcode='23514'; end if;
  select * into m from public.club_memberships where id=a.membership_id and organisation_id=a.organisation_id for share;
  if not found or not exists(select 1 from public.club_membership_holders where membership_id=m.id and organisation_id=m.organisation_id and user_id=a.user_id)
    or not exists(select 1 from public.club_customers where id=a.customer_id and organisation_id=a.organisation_id and user_id=a.user_id) then
    raise exception 'Billing identity no longer matches its verified membership holder' using errcode='23514';
  end if;
  period_key:='external-payment:'||p_provider_payment_reference;
  event_key:='historical-import:'||p_account_key||':'||p_provider_payment_reference;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_provider_payment_reference));
  select * into duplicate_row from public.club_membership_billing_obligations where organisation_id=p_organisation_id and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference for update;
  if found then
    if duplicate_row.arrangement_id=a.id and duplicate_row.provider_account_key=p_account_key and duplicate_row.amount_minor=p_amount_minor and duplicate_row.currency=p_currency
      and duplicate_row.coverage_start_at=p_coverage_start_at and duplicate_row.coverage_end_at=p_coverage_end_at and duplicate_row.collection_settled_at is not null then
      return jsonb_build_object('obligation_id',duplicate_row.id,'already_imported',true);
    end if;
    if duplicate_row.arrangement_id=a.id and duplicate_row.provider_account_key=p_account_key and duplicate_row.amount_minor=p_amount_minor and duplicate_row.currency=p_currency
      and duplicate_row.state='payment_pending' and duplicate_row.collection_settled_at is null then
      update public.club_membership_billing_obligations set state='paid',last_paid_at=p_occurred_at,last_payment_reference=p_provider_payment_reference,
        provider_status='paid_out',provider_charge_date=p_charge_date,provider_created_at=p_occurred_at,last_provider_event_at=p_occurred_at,
        collection_settled_at=p_occurred_at,coverage_start_at=p_coverage_start_at,coverage_end_at=p_coverage_end_at,next_due_at=p_coverage_end_at,updated_at=now()
        where id=duplicate_row.id returning * into o;
      insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
        values(p_organisation_id,o.id,p_amount_minor,p_currency,p_provider_payment_reference,event_key,p_occurred_at)
        on conflict(obligation_id,provider_reference) do nothing returning id into payment_id;
      if payment_id is null then select id into payment_id from public.club_membership_billing_payments where obligation_id=o.id and provider_reference=p_provider_payment_reference; end if;
      insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
        values(p_organisation_id,'gocardless',event_key,'historical_payment_import',o.id,jsonb_build_object('account_key',p_account_key,'status','paid_out','coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at),p_occurred_at,p_provider_payment_reference)
        on conflict(organisation_id,provider_type,provider_event_key) do nothing;
      update public.club_membership_billing_arrangements set coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,p_coverage_end_at),p_coverage_end_at),
        last_successful_payment_at=greatest(coalesce(last_successful_payment_at,p_occurred_at),p_occurred_at),collection_status='blocked',updated_at=now() where id=a.id;
      insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
        values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.historical_payment_imported','membership_billing_payment',payment_id,btrim(p_reason),
          jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at,'settlement_status','paid_out','membership_status_changed',false,'membership_dates_changed',false,'collection_created',false));
      return jsonb_build_object('obligation_id',o.id,'payment_id',payment_id,'already_imported',false,'pending_upgraded',true,'paid_through_at',p_coverage_end_at);
    end if;
    raise exception 'GoCardless payment reference is already recorded against different evidence' using errcode='23505';
  end if;
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,period_key,state,last_paid_at,last_payment_reference,
    provider_payment_reference,provider_status,provider_charge_date,provider_created_at,last_provider_event_at,
    collection_settled_at,coverage_start_at,coverage_end_at
  ) values(
    a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,'gocardless','direct_debit',
    a.provider_customer_reference,a.provider_subscription_reference,p_account_key,a.provider_plan_reference,
    p_amount_minor,p_currency,a.frequency,p_coverage_end_at,period_key,'paid',p_occurred_at,p_provider_payment_reference,
    p_provider_payment_reference,'paid_out',p_charge_date,p_occurred_at,p_occurred_at,p_occurred_at,p_coverage_start_at,p_coverage_end_at
  ) returning * into o;
  insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
    values(p_organisation_id,o.id,p_amount_minor,p_currency,p_provider_payment_reference,event_key,p_occurred_at) returning id into payment_id;
  insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
    values(p_organisation_id,'gocardless',event_key,'historical_payment_import',o.id,jsonb_build_object('account_key',p_account_key,'status','paid_out','coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at),p_occurred_at,p_provider_payment_reference)
    on conflict(organisation_id,provider_type,provider_event_key) do nothing;
  update public.club_membership_billing_arrangements set coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,p_coverage_end_at),p_coverage_end_at),
    last_successful_payment_at=greatest(coalesce(last_successful_payment_at,p_occurred_at),p_occurred_at),collection_status='blocked',updated_at=now() where id=a.id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.historical_payment_imported','membership_billing_payment',payment_id,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'coverage_start_at',p_coverage_start_at,'coverage_end_at',p_coverage_end_at,'settlement_status','paid_out','membership_status_changed',false,'membership_dates_changed',false,'collection_created',false));
  return jsonb_build_object('obligation_id',o.id,'payment_id',payment_id,'already_imported',false,'paid_through_at',p_coverage_end_at);
end;
$$;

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
    or p_provider_status is null or p_provider_status not in ('pending_submission','submitted','confirmed') or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
    or (p_charge_date is null and p_provider_created_at is null) or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Pending or confirmed payment evidence is invalid' using errcode='22023';
  end if;
  select * into a from public.club_membership_billing_arrangements where id=p_arrangement_id and organisation_id=p_organisation_id for update;
  if not found or a.provider_type<>'gocardless' or a.collection_control<>'external' or a.provider_account_key is distinct from p_account_key
    or a.provider_authority_state is null or a.provider_authority_state not in ('active','expired','cancelled','replaced') then raise exception 'Payment does not match an externally managed GoCardless arrangement' using errcode='23514'; end if;
  select * into m from public.club_memberships where id=a.membership_id and organisation_id=a.organisation_id for share;
  if not found or not exists(select 1 from public.club_membership_holders where membership_id=m.id and organisation_id=m.organisation_id and user_id=a.user_id)
    or not exists(select 1 from public.club_customers where id=a.customer_id and organisation_id=a.organisation_id and user_id=a.user_id) then raise exception 'Billing identity no longer matches its verified membership holder' using errcode='23514'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_provider_payment_reference));
  select * into o from public.club_membership_billing_obligations where organisation_id=p_organisation_id and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference for update;
  if found then
    if o.arrangement_id=a.id and o.provider_account_key=p_account_key and o.amount_minor=p_amount_minor and o.currency=p_currency and o.state='payment_pending' and o.collection_settled_at is null then
      if p_provider_status='confirmed' and o.provider_status in ('pending_submission','submitted') then
        update public.club_membership_billing_obligations set provider_status='confirmed',last_provider_event_at=coalesce(p_provider_created_at,last_provider_event_at),updated_at=now() where id=o.id;
      end if;
      return jsonb_build_object('obligation_id',o.id,'already_registered',true,'payment_record_created',false);
    end if;
    raise exception 'Provider payment reference already exists with conflicting evidence' using errcode='23505';
  end if;
  due_at:=coalesce(p_charge_date::timestamp at time zone 'UTC',p_provider_created_at);
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,period_key,state,provider_payment_reference,provider_status,provider_charge_date,provider_created_at
  ) values(
    a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,'gocardless','direct_debit',
    a.provider_customer_reference,a.provider_subscription_reference,p_account_key,a.provider_plan_reference,
    p_amount_minor,p_currency,a.frequency,due_at,'external-payment:'||p_provider_payment_reference,'payment_pending',p_provider_payment_reference,p_provider_status,p_charge_date,p_provider_created_at
  ) returning * into o;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.pending_payment_registered','membership_billing_obligation',o.id,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'payment_reference',p_provider_payment_reference,'amount_minor',p_amount_minor,'currency',p_currency,'provider_status',p_provider_status,'collection_created',false,'payment_record_created',false,'membership_status_changed',false));
  return jsonb_build_object('obligation_id',o.id,'already_registered',false,'payment_record_created',false);
end;
$$;

create or replace function public.club_reconcile_gocardless_collection_event(
  p_provider_event_key text,p_provider_payment_id text,p_provider_status text,p_occurred_at timestamptz,
  p_failure_reason text default null,p_retry_expected boolean default false
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  o public.club_membership_billing_obligations%rowtype; a public.club_membership_billing_arrangements%rowtype;
  e public.club_membership_billing_provider_events%rowtype; next_due timestamptz; next_period text;
  restored_paid_through timestamptz; was_settled boolean; external_control boolean;
begin
  if auth.role()<>'service_role' then raise exception 'Provider event access is not permitted' using errcode='42501'; end if;
  if nullif(btrim(p_provider_event_key),'') is null or p_provider_payment_id is null or p_provider_payment_id !~ '^PM'
    or p_provider_status is null or p_provider_status not in ('created','submitted','confirmed','paid_out','failed','cancelled','charged_back','retry_scheduled') or p_occurred_at is null then
    raise exception 'Invalid GoCardless payment event' using errcode='22023';
  end if;
  select * into o from public.club_membership_billing_obligations where provider_payment_reference=p_provider_payment_id for update;
  if not found then raise exception 'GoCardless payment has not been linked yet' using errcode='P0002'; end if;
  select * into a from public.club_membership_billing_arrangements where id=o.arrangement_id and organisation_id=o.organisation_id for update;
  external_control:=coalesce(a.collection_control='external',false);
  insert into public.club_membership_billing_provider_events(organisation_id,provider_type,provider_event_key,event_type,obligation_id,payload,provider_occurred_at,provider_reference)
    values(o.organisation_id,'gocardless',p_provider_event_key,'payment_'||p_provider_status,o.id,jsonb_build_object('status',p_provider_status,'retry_expected',coalesce(p_retry_expected,false),'failure_reason',p_failure_reason),p_occurred_at,p_provider_payment_id)
    on conflict(organisation_id,provider_type,provider_event_key) do nothing returning * into e;
  if not found then return jsonb_build_object('duplicate',true,'obligation_id',o.id); end if;
  if o.last_provider_event_at is not null and p_occurred_at<o.last_provider_event_at then return jsonb_build_object('stale',true,'obligation_id',o.id); end if;
  was_settled:=o.collection_settled_at is not null;
  if p_provider_status in ('created','submitted','confirmed') then
    if was_settled then
      return jsonb_build_object('duplicate',false,'stale',true,'obligation_id',o.id,'status',p_provider_status,'settled',true,'transition_ignored',true);
    end if;
    update public.club_membership_billing_obligations set provider_status=p_provider_status,state='payment_pending',last_provider_event_at=p_occurred_at,updated_at=now() where id=o.id;
  elsif p_provider_status='paid_out' then
    update public.club_membership_billing_obligations set provider_status='paid_out',state=case when state in ('failed','grace','retry_scheduled','overdue') then 'recovered' else 'paid' end,
      last_provider_event_at=p_occurred_at,last_paid_at=coalesce(last_paid_at,p_occurred_at),last_payment_reference=p_provider_payment_id,
      collection_settled_at=coalesce(collection_settled_at,p_occurred_at),failure_reason=null,provider_failure_code=null,provider_retry_expected=false,grace_started_at=null,updated_at=now() where id=o.id;
    if not was_settled then
      insert into public.club_membership_billing_payments(organisation_id,obligation_id,amount_minor,currency,provider_reference,provider_event_key,occurred_at)
        values(o.organisation_id,o.id,o.amount_minor,o.currency,p_provider_payment_id,p_provider_event_key,p_occurred_at)
        on conflict(obligation_id,provider_reference) do nothing;
      if external_control then
        update public.club_membership_billing_arrangements set
          coverage_paid_through_at=case when o.coverage_end_at is null then coverage_paid_through_at else greatest(coalesce(coverage_paid_through_at,o.coverage_end_at),o.coverage_end_at) end,
          last_successful_payment_at=greatest(coalesce(last_successful_payment_at,p_occurred_at),p_occurred_at),collection_status='blocked',updated_at=now()
        where id=a.id;
      else
        next_due:=coalesce(o.coverage_end_at,public.club_next_membership_billing_due(o.next_due_at,o.frequency));
        next_period:=to_char(next_due at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
        insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,coverage_start_at,coverage_end_at)
          values(a.organisation_id,a.id,a.membership_id,a.user_id,a.customer_id,a.provider_type,a.payment_method_family,a.provider_customer_reference,a.provider_subscription_reference,a.amount_minor,a.currency,a.frequency,next_due,next_period,next_due,public.club_next_membership_billing_due(next_due,a.frequency)) on conflict(arrangement_id,period_key) do nothing;
        update public.club_membership_billing_arrangements set next_due_at=greatest(next_due_at,next_due),coverage_paid_through_at=greatest(coalesce(coverage_paid_through_at,next_due),next_due),last_successful_payment_at=p_occurred_at,
          collection_status=case when provider_authority_state='active' then 'ready' else 'blocked' end,action_required_reason=case when provider_authority_state='active' then null else action_required_reason end,updated_at=now() where id=a.id;
        update public.club_membership_join_requests set paid_through_at=greatest(coalesce(paid_through_at,next_due),next_due),updated_at=now() where membership_id=a.membership_id;
        update public.club_membership_payment_access_suspensions set active=false,cleared_at=now() where obligation_id=o.id and active;
      end if;
    end if;
  elsif p_provider_status='retry_scheduled' then
    update public.club_membership_billing_obligations set provider_status=p_provider_status,state='retry_scheduled',last_provider_event_at=p_occurred_at,provider_retry_expected=true,failure_reason=p_failure_reason,updated_at=now() where id=o.id;
    if not external_control then update public.club_membership_billing_arrangements set collection_status='pending',action_required_reason=null,updated_at=now() where id=o.arrangement_id; end if;
  else
    update public.club_membership_billing_obligations set provider_status=p_provider_status,state='grace',last_provider_event_at=p_occurred_at,provider_failure_code=p_provider_status,
      provider_retry_expected=coalesce(p_retry_expected,false),failure_reason=coalesce(nullif(btrim(p_failure_reason),''),'Direct Debit collection '||replace(p_provider_status,'_',' ')),grace_started_at=coalesce(grace_started_at,p_occurred_at),updated_at=now() where id=o.id;
    if not external_control then
      update public.club_membership_billing_arrangements set collection_status=case when p_retry_expected then 'pending' else 'action_required' end,action_required_reason=case when p_retry_expected then null else 'collection_'||p_provider_status end,updated_at=now() where id=o.arrangement_id;
      if was_settled then
        select coalesce(max(x.coverage_end_at),a.initial_paid_through_at) into restored_paid_through from public.club_membership_billing_obligations x
          where x.arrangement_id=a.id and x.id<>o.id and x.collection_settled_at is not null and x.provider_status='paid_out';
        update public.club_membership_billing_arrangements set coverage_paid_through_at=restored_paid_through,updated_at=now() where id=a.id;
        update public.club_membership_join_requests set paid_through_at=restored_paid_through,updated_at=now() where membership_id=a.membership_id;
      end if;
    end if;
  end if;
  return jsonb_build_object('duplicate',false,'obligation_id',o.id,'status',p_provider_status,'settled',p_provider_status='paid_out','advanced',p_provider_status='paid_out' and not was_settled,'external_collection',external_control);
end;
$$;

do $postflight$
declare f record; fn regprocedure;
begin
  foreach fn in array array[
    to_regprocedure('public.club_import_verified_gocardless_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,timestamptz,timestamptz,text)'),
    to_regprocedure('public.club_register_gocardless_pending_payment(uuid,uuid,uuid,text,text,text,integer,text,date,timestamptz,text)'),
    to_regprocedure('public.club_reconcile_gocardless_collection_event(text,text,text,timestamptz,text,boolean)')
  ] loop
    select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name into f from pg_proc p where p.oid=fn;
    if not f.prosecdef or f.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(f.proconfig)) then
      raise exception 'GoCardless reconciliation security metadata changed for %',fn;
    end if;
    if not has_function_privilege('service_role',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE') or has_function_privilege('anon',fn,'EXECUTE') then
      raise exception 'GoCardless reconciliation grants changed for %',fn;
    end if;
  end loop;
end;
$postflight$;

commit;
