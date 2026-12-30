-- Madhouse-only GoCardless account binding repair. It creates no collection.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- Patch only the known omitted account-key field in the legacy evaluator.
do $patch_evaluator$
declare definition text; old_columns text; new_columns text; old_values text; new_values text;
begin
  if to_regprocedure('public.club_evaluate_madhouse_recurring_grace(timestamptz)') is null then
    raise exception 'Madhouse grace evaluator is missing';
  end if;
  select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into definition;
  old_columns := 'provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,state,'||E'\n    provider_payment_reference,provider_status,provider_charge_date,provider_created_at)';
  new_columns := 'provider_customer_reference,provider_subscription_reference,provider_account_key,amount_minor,currency,frequency,next_due_at,period_key,state,'||E'\n    provider_payment_reference,provider_status,provider_charge_date,provider_created_at)';
  old_values := 'evidence.provider_type,evidence.payment_method_family,evidence.provider_customer_reference,null,'||E'\n    evidence.amount_minor,evidence.currency,''monthly'',evidence.due_at,';
  new_values := 'evidence.provider_type,evidence.payment_method_family,evidence.provider_customer_reference,null,evidence.provider_account_key,'||E'\n    evidence.amount_minor,evidence.currency,''monthly'',evidence.due_at,';
  if position(new_columns in definition)>0 and position(new_values in definition)>0 then
    return;
  end if;
  if position(old_columns in definition)=0 or position(old_values in definition)=0
    or length(definition)-length(replace(definition,old_columns,''))<>length(old_columns)
    or length(definition)-length(replace(definition,old_values,''))<>length(old_values) then
    raise exception 'Legacy obligation account-key source changed; refusing to rewrite evaluator';
  end if;
  execute replace(replace(definition,old_columns,new_columns),old_values,new_values);
end;
$patch_evaluator$;

create or replace function public.club_bind_madhouse_gocardless_obligation_account(
  p_provider_payment_reference text,p_account_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare obligation public.club_membership_billing_obligations%rowtype; obligation_count integer; evidence_count integer; other_account_count integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Provider event access is not permitted' using errcode='42501'; end if;
  if p_provider_payment_reference !~ '^PM[A-Za-z0-9_-]+$' or p_account_key not in ('carlton','rotherham') then
    raise exception 'GoCardless account binding evidence is invalid' using errcode='22023';
  end if;
  select count(*) into obligation_count from public.club_membership_billing_obligations
   where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference;
  if obligation_count<>1 then return jsonb_build_object('bound',false,'reason','obligation_match_not_unique'); end if;
  select * into obligation from public.club_membership_billing_obligations
   where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and provider_type='gocardless' and provider_payment_reference=p_provider_payment_reference
   for update;
  if not found then return jsonb_build_object('bound',false,'reason','obligation_not_found'); end if;
  if obligation.provider_account_key=p_account_key then return jsonb_build_object('bound',true,'already_bound',true); end if;
  if obligation.provider_account_key is not null then return jsonb_build_object('bound',false,'reason','account_conflict'); end if;
  if obligation.customer_id is null or obligation.provider_customer_reference is null or obligation.amount_minor<=0 or obligation.currency<>'GBP' then
    return jsonb_build_object('bound',false,'reason','identity_or_amount_evidence_missing');
  end if;
  select count(*) into evidence_count
  from public.club_provider_financial_transactions transaction
  join public.club_provider_customer_identity_links identity
    on identity.organisation_id=transaction.organisation_id and identity.provider_type='gocardless'
   and identity.provider_account_key=p_account_key
   and identity.provider_customer_reference=transaction.provider_customer_reference
   and identity.customer_id=obligation.customer_id and identity.verified_by is not null and identity.verified_at is not null
  where transaction.organisation_id=obligation.organisation_id and transaction.provider_type='gocardless'
    and transaction.provider_account_key=p_account_key
    and transaction.provider_transaction_reference=p_provider_payment_reference
    and transaction.provider_customer_reference=obligation.provider_customer_reference
    and transaction.provider_mandate_reference is not null
    and (obligation.provider_subscription_reference is null or transaction.provider_mandate_reference=obligation.provider_subscription_reference)
    and (transaction.customer_id is null or transaction.customer_id=obligation.customer_id)
    and transaction.amount_minor=obligation.amount_minor and transaction.currency=obligation.currency
    and not coalesce(transaction.r12_duplicate,false);
  select count(*) into other_account_count
  from public.club_provider_financial_transactions transaction
  where transaction.organisation_id=obligation.organisation_id and transaction.provider_type='gocardless'
    and transaction.provider_transaction_reference=p_provider_payment_reference
    and transaction.provider_account_key is distinct from p_account_key;
  if evidence_count<>1 or other_account_count<>0 then
    return jsonb_build_object('bound',false,'reason','provider_match_not_unique');
  end if;
  update public.club_membership_billing_obligations set provider_account_key=p_account_key,updated_at=now()
   where id=obligation.id and organisation_id=obligation.organisation_id and provider_account_key is null;
  if not found then return jsonb_build_object('bound',false,'reason','account_binding_raced'); end if;
  return jsonb_build_object('bound',true,'already_bound',false);
end;
$$;
alter function public.club_bind_madhouse_gocardless_obligation_account(text,text) owner to postgres;
revoke all on function public.club_bind_madhouse_gocardless_obligation_account(text,text) from public,anon,authenticated;
grant execute on function public.club_bind_madhouse_gocardless_obligation_account(text,text) to service_role;

-- One-time backfill: only one exact provider transaction plus one verified
-- account-scoped customer identity can assign a missing account key.
do $backfill$
declare changed integer;
begin
  perform pg_advisory_xact_lock(hashtext('fa44592a-1593-4ad3-a621-63a4a4bcbceb'),hashtext('gocardless-obligation-account-backfill'));
  with candidates as (
    select obligation.id,min(transaction.provider_account_key) provider_account_key
    from public.club_membership_billing_obligations obligation
    join public.club_provider_financial_transactions transaction
      on transaction.organisation_id=obligation.organisation_id and transaction.provider_type='gocardless'
     and transaction.provider_transaction_reference=obligation.provider_payment_reference
     and transaction.provider_customer_reference=obligation.provider_customer_reference
     and transaction.provider_mandate_reference is not null
     and (obligation.provider_subscription_reference is null or transaction.provider_mandate_reference=obligation.provider_subscription_reference)
     and (transaction.customer_id is null or transaction.customer_id=obligation.customer_id)
     and transaction.amount_minor=obligation.amount_minor and transaction.currency=obligation.currency
     and transaction.provider_account_key in ('carlton','rotherham') and not coalesce(transaction.r12_duplicate,false)
    join public.club_provider_customer_identity_links identity
      on identity.organisation_id=transaction.organisation_id and identity.provider_type='gocardless'
     and identity.provider_account_key=transaction.provider_account_key
     and identity.provider_customer_reference=transaction.provider_customer_reference
     and identity.customer_id=obligation.customer_id and identity.verified_by is not null and identity.verified_at is not null
    where obligation.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and obligation.provider_type='gocardless' and obligation.provider_account_key is null
      and obligation.provider_payment_reference like 'PM%' and obligation.customer_id is not null
      and obligation.provider_customer_reference is not null and obligation.amount_minor>0 and obligation.currency='GBP'
      and obligation.state not in ('cancelled','waived')
      and not exists(select 1 from public.club_membership_billing_obligations duplicate
        where duplicate.organisation_id=obligation.organisation_id and duplicate.provider_type='gocardless'
          and duplicate.provider_payment_reference=obligation.provider_payment_reference and duplicate.id<>obligation.id)
      and not exists(select 1 from public.club_provider_financial_transactions other
        where other.organisation_id=obligation.organisation_id and other.provider_type='gocardless'
          and other.provider_transaction_reference=obligation.provider_payment_reference
          and other.provider_account_key is distinct from transaction.provider_account_key)
    group by obligation.id
    having count(distinct transaction.id)=1 and count(distinct transaction.provider_account_key)=1
  )
  update public.club_membership_billing_obligations obligation
    set provider_account_key=candidates.provider_account_key,updated_at=now()
  from candidates where obligation.id=candidates.id and obligation.provider_account_key is null;
  get diagnostics changed=row_count;
  raise notice 'Uniquely verified GoCardless obligation account keys backfilled: %',changed;
end;
$backfill$;

-- If the latest account-ledger event and provider financial record both say
-- paid_out, replay that exact signed event through the existing idempotent
-- settlement RPC after the account binding. Failed and pending events are
-- intentionally left for signed webhook redelivery so retry metadata is kept.
do $reconcile_paid_out$
declare event_row record;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  for event_row in
    with latest_event as (
      select distinct on (account_key,resource_id)
        organisation_id,account_key,provider_event_key,resource_id,action,occurred_at
      from public.club_gocardless_account_events
      where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and resource_type='payments'
      order by account_key,resource_id,occurred_at desc,received_at desc,provider_event_key desc
    )
    select event.provider_event_key,event.resource_id,event.occurred_at
    from latest_event event
    join public.club_membership_billing_obligations obligation
      on obligation.organisation_id=event.organisation_id and obligation.provider_type='gocardless'
     and obligation.provider_account_key=event.account_key and obligation.provider_payment_reference=event.resource_id
    join public.club_provider_financial_transactions transaction
      on transaction.organisation_id=event.organisation_id and transaction.provider_type='gocardless'
     and transaction.provider_account_key=event.account_key and transaction.provider_transaction_reference=event.resource_id
     and transaction.provider_status='paid_out' and transaction.amount_minor=obligation.amount_minor
     and transaction.currency=obligation.currency and transaction.provider_customer_reference=obligation.provider_customer_reference
     and (obligation.provider_subscription_reference is null or transaction.provider_mandate_reference=obligation.provider_subscription_reference)
     and (transaction.customer_id is null or transaction.customer_id=obligation.customer_id)
     and not coalesce(transaction.r12_duplicate,false)
    join public.club_provider_customer_identity_links identity
      on identity.organisation_id=event.organisation_id and identity.provider_type='gocardless'
     and identity.provider_account_key=event.account_key
     and identity.provider_customer_reference=transaction.provider_customer_reference
     and identity.customer_id=obligation.customer_id and identity.verified_by is not null and identity.verified_at is not null
    where event.action='paid_out' and obligation.state not in ('paid','recovered','cancelled','waived')
      and not exists(select 1 from public.club_membership_billing_obligations duplicate
        where duplicate.organisation_id=obligation.organisation_id and duplicate.provider_type='gocardless'
          and duplicate.provider_payment_reference=obligation.provider_payment_reference and duplicate.id<>obligation.id)
    order by event.account_key,event.resource_id
  loop
    perform public.club_reconcile_gocardless_collection_event(
      event_row.provider_event_key,event_row.resource_id,'paid_out',event_row.occurred_at,null,false
    );
  end loop;
end;
$reconcile_paid_out$;

do $postflight$
declare security_definer boolean; owner_name text; config text[]; definition text;
begin
  select p.prosecdef,pg_get_userbyid(p.proowner),p.proconfig
    into security_definer,owner_name,config
  from pg_proc p where p.oid='public.club_bind_madhouse_gocardless_obligation_account(text,text)'::regprocedure;
  select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into definition;
  if not security_definer or owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(config))
    or has_function_privilege('anon','public.club_bind_madhouse_gocardless_obligation_account(text,text)','EXECUTE')
    or has_function_privilege('authenticated','public.club_bind_madhouse_gocardless_obligation_account(text,text)','EXECUTE')
    or not has_function_privilege('service_role','public.club_bind_madhouse_gocardless_obligation_account(text,text)','EXECUTE')
    or position('provider_customer_reference,provider_subscription_reference,provider_account_key,amount_minor' in definition)=0
    or position('evidence.provider_customer_reference,null,evidence.provider_account_key' in definition)=0 then
    raise exception 'GoCardless account binding postflight failed';
  end if;
end;
$postflight$;

commit;
