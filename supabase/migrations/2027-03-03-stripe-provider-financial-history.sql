-- Add Stripe's account-scoped payment and settlement history to the existing
-- provider financial ledger. Existing GoCardless rows and RPCs are preserved.
begin;

do $preflight$
declare gc_rows bigint; identity_rows bigint;
begin
  if to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_provider_customer_identity_links') is null
     or to_regclass('public.club_payment_attempts') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_stripe_commerce_events') is null
     or to_regclass('public.club_members') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Shared provider finance and identity prerequisites are missing';
  end if;
  select count(*) into gc_rows from public.club_provider_financial_transactions where provider_type='gocardless';
  select count(*) into identity_rows from public.club_provider_customer_identity_links where provider_type='gocardless';
  perform set_config('r12.stripe_financial_history.gc_rows',gc_rows::text,true);
  perform set_config('r12.stripe_financial_history.gc_identity_rows',identity_rows::text,true);
end;
$preflight$;

alter table public.club_provider_financial_transactions
  drop constraint if exists club_provider_financial_transactions_provider_type_check,
  drop constraint if exists club_provider_financial_transactions_provider_account_key_check;
alter table public.club_provider_financial_transactions
  add constraint club_provider_financial_transactions_provider_type_check
    check (provider_type in ('gocardless','stripe')),
  add constraint club_provider_financial_transactions_provider_account_key_check
    check ((provider_type='gocardless' and provider_account_key in ('carlton','rotherham'))
        or (provider_type='stripe' and provider_account_key in ('madhouse_franchise','madhouse_products_services')));

alter table public.club_provider_financial_transactions
  add column if not exists event_kind text,
  add column if not exists payment_intent_reference text,
  add column if not exists charge_reference text,
  add column if not exists invoice_reference text,
  add column if not exists balance_transaction_reference text,
  add column if not exists payout_reference text,
  add column if not exists gross_minor integer,
  add column if not exists fee_minor integer,
  add column if not exists net_minor integer,
  add column if not exists settlement_status text,
  add column if not exists settlement_created_at timestamptz,
  add column if not exists provider_metadata jsonb not null default '{}'::jsonb,
  add column if not exists r12_duplicate boolean not null default false;
alter table public.club_provider_financial_transactions
  add constraint club_provider_financial_transactions_event_kind_check
    check (event_kind is null or event_kind in ('payment','failed_attempt','refund','dispute')),
  add constraint club_provider_financial_transactions_provider_metadata_check
    check (jsonb_typeof(provider_metadata)='object');
create index if not exists club_provider_financial_transactions_stripe_customer_idx
  on public.club_provider_financial_transactions(organisation_id,provider_account_key,provider_customer_reference,provider_created_at desc)
  where provider_type='stripe';
create index if not exists club_provider_financial_transactions_stripe_payment_intent_idx
  on public.club_provider_financial_transactions(organisation_id,provider_account_key,payment_intent_reference)
  where provider_type='stripe' and payment_intent_reference is not null;

alter table public.club_provider_customer_identity_links
  drop constraint if exists club_provider_customer_identity_links_provider_type_check,
  drop constraint if exists club_provider_customer_identity_links_provider_account_key_check,
  drop constraint if exists club_provider_customer_identity_links_provider_customer_reference_check;
alter table public.club_provider_customer_identity_links
  add constraint club_provider_customer_identity_links_provider_type_check
    check (provider_type in ('gocardless','stripe')),
  add constraint club_provider_customer_identity_links_provider_account_key_check
    check ((provider_type='gocardless' and provider_account_key in ('carlton','rotherham'))
        or (provider_type='stripe' and provider_account_key in ('madhouse_franchise','madhouse_products_services'))),
  add constraint club_provider_customer_identity_links_provider_customer_reference_check
    check ((provider_type='gocardless' and provider_customer_reference ~ '^CU[A-Za-z0-9_-]+$')
        or (provider_type='stripe' and provider_customer_reference ~ '^cus_[A-Za-z0-9]+$'));

create or replace function public.club_apply_provider_customer_identity_link()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare linked_customer_id uuid; arrangement_customer_id uuid;
begin
  if new.provider_type not in ('gocardless','stripe') or new.provider_customer_reference is null then return new; end if;
  select customer_id into linked_customer_id from public.club_provider_customer_identity_links
   where organisation_id=new.organisation_id and provider_type=new.provider_type
     and provider_account_key=new.provider_account_key and provider_customer_reference=new.provider_customer_reference;
  if linked_customer_id is null then return new; end if;
  if new.customer_id is not null and new.customer_id<>linked_customer_id then
    raise exception 'Provider customer identity conflicts with the approved reconciliation link' using errcode='23505';
  end if;
  if new.arrangement_id is not null then
    select customer_id into arrangement_customer_id from public.club_membership_billing_arrangements
     where id=new.arrangement_id and organisation_id=new.organisation_id;
    if arrangement_customer_id is not null and arrangement_customer_id<>linked_customer_id then
      raise exception 'Provider customer link conflicts with the mapped billing arrangement' using errcode='23505';
    end if;
  end if;
  new.customer_id:=linked_customer_id;
  new.reconciliation_state:='matched';
  return new;
end;
$$;
alter function public.club_apply_provider_customer_identity_link() owner to postgres;
revoke all on function public.club_apply_provider_customer_identity_link() from public,anon,authenticated,service_role;

create or replace function public.club_import_stripe_financial_batch(
  p_actor_user_id uuid,p_organisation_id uuid,p_account_key text,p_transactions jsonb,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; item jsonb; ref text; customer_ref text; status_value text; kind_value text;
  amount_value integer; gross_value integer; fee_value integer; net_value integer; currency_value text;
  created_value timestamptz; settlement_value timestamptz; existing public.club_provider_financial_transactions%rowtype;
  inserted_count integer:=0; updated_count integer:=0; unchanged_count integer:=0; linked_count integer:=0; unallocated_count integer:=0; deduplicated_count integer:=0;
begin
  if jsonb_typeof(p_transactions) is distinct from 'array' then
    raise exception 'Stripe transaction import must be a JSON array' using errcode='22023';
  end if;
  if jsonb_array_length(p_transactions)<1 or jsonb_array_length(p_transactions)>100 then
    raise exception 'Stripe transaction import batch size is invalid' using errcode='22023';
  end if;
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_account_key is null or p_account_key not in ('madhouse_franchise','madhouse_products_services')
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Stripe transaction import scope or batch is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id
    and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Stripe transaction import is not permitted' using errcode='42501';
  end if;
  for item in select value from jsonb_array_elements(p_transactions) loop
    ref:=item->>'provider_transaction_reference'; customer_ref:=nullif(item->>'provider_customer_reference','');
    status_value:=item->>'provider_status'; kind_value:=item->>'event_kind';
    if ref is null or ref !~ '^(ch|pi|re|dp)_[A-Za-z0-9]+$' or (customer_ref is not null and customer_ref !~ '^cus_[A-Za-z0-9]+$')
       or kind_value is null or kind_value not in ('payment','failed_attempt','refund','dispute') or nullif(status_value,'') is null
       or item->>'amount_minor' is null or (item->>'amount_minor') !~ '^[1-9][0-9]{0,8}$' or (item->>'amount_minor')::numeric>2147483647
       or item->>'currency' is null or upper(item->>'currency') !~ '^[A-Z]{3}$'
       or item->>'gross_minor' is null or (item->>'gross_minor') !~ '^-?[0-9]{1,9}$' or (item->>'gross_minor')::numeric not between -2147483648 and 2147483647
       or ((item ? 'fee_minor') and item->>'fee_minor'<>'' and ((item->>'fee_minor') !~ '^-?[0-9]{1,9}$' or (item->>'fee_minor')::numeric not between -2147483648 and 2147483647))
       or ((item ? 'net_minor') and item->>'net_minor'<>'' and ((item->>'net_minor') !~ '^-?[0-9]{1,9}$' or (item->>'net_minor')::numeric not between -2147483648 and 2147483647))
       or jsonb_typeof(coalesce(item->'metadata','{}'::jsonb))<>'object' then
      raise exception 'Stripe transaction row failed validation' using errcode='22023';
    end if;
    amount_value:=(item->>'amount_minor')::integer; gross_value:=(item->>'gross_minor')::integer;
    fee_value:=nullif(item->>'fee_minor','')::integer; net_value:=nullif(item->>'net_minor','')::integer;
    currency_value:=upper(item->>'currency'); created_value:=nullif(item->>'provider_created_at','')::timestamptz;
    settlement_value:=nullif(item->>'settlement_created_at','')::timestamptz;
    -- R12 commerce and membership payment rows remain their own source of
    -- truth. Do not create a second gross payment event for an already-recorded
    -- PaymentIntent; retain its later refunds/disputes as distinct provider events.
    if kind_value='payment' and nullif(item->>'payment_intent_reference','') is not null and (
      exists(select 1 from public.club_payment_attempts a where a.stripe_merchant_entity=p_account_key and a.stripe_payment_intent_id=item->>'payment_intent_reference')
      or exists(select 1 from public.club_membership_join_requests j where j.stripe_merchant_entity=p_account_key and j.stripe_payment_intent_id=item->>'payment_intent_reference')
      or exists(select 1 from public.club_stripe_commerce_events e where e.merchant_entity=p_account_key and e.payment_intent_id=item->>'payment_intent_reference')
    ) then
      update public.club_provider_financial_transactions set r12_duplicate=true,last_seen_at=now(),source_reason=btrim(p_reason)
       where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key=p_account_key
         and event_kind='payment' and payment_intent_reference=item->>'payment_intent_reference';
      deduplicated_count:=deduplicated_count+1; continue;
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_account_key||':'||ref));
    select * into existing from public.club_provider_financial_transactions where organisation_id=p_organisation_id
      and provider_type='stripe' and provider_account_key=p_account_key and provider_transaction_reference=ref for update;
    if found and (existing.amount_minor<>amount_value or existing.currency<>currency_value
      or existing.event_kind<>kind_value or existing.provider_customer_reference is distinct from customer_ref) then
      raise exception 'Stripe event conflicts with previously imported provider evidence' using errcode='23505';
    end if;
    if existing.id is not null and existing.provider_status= status_value
      and existing.fee_minor is not distinct from fee_value and existing.net_minor is not distinct from net_value
      and existing.settlement_status is not distinct from nullif(item->>'settlement_status','') then
      update public.club_provider_financial_transactions set last_seen_at=now() where id=existing.id;
      unchanged_count:=unchanged_count+1; continue;
    end if;
    insert into public.club_provider_financial_transactions(
      organisation_id,provider_type,provider_account_key,provider_transaction_reference,provider_customer_reference,
      provider_status,amount_minor,currency,provider_created_at,provider_status_updated_at,event_kind,
      payment_intent_reference,charge_reference,invoice_reference,balance_transaction_reference,payout_reference,
      gross_minor,fee_minor,net_minor,settlement_status,settlement_created_at,provider_metadata,
      first_imported_by,source_reason,reconciliation_state
    ) values (
      p_organisation_id,'stripe',p_account_key,ref,customer_ref,status_value,amount_value,currency_value,created_value,now(),kind_value,
      nullif(item->>'payment_intent_reference',''),nullif(item->>'charge_reference',''),nullif(item->>'invoice_reference',''),
      nullif(item->>'balance_transaction_reference',''),nullif(item->>'payout_reference',''),gross_value,fee_value,net_value,
      nullif(item->>'settlement_status',''),settlement_value,coalesce(item->'metadata','{}'::jsonb),p_actor_user_id,btrim(p_reason),'unmatched'
    ) on conflict(organisation_id,provider_type,provider_account_key,provider_transaction_reference) do update set
      provider_status=excluded.provider_status,provider_status_updated_at=now(),provider_created_at=coalesce(club_provider_financial_transactions.provider_created_at,excluded.provider_created_at),
      payment_intent_reference=coalesce(excluded.payment_intent_reference,club_provider_financial_transactions.payment_intent_reference),
      charge_reference=coalesce(excluded.charge_reference,club_provider_financial_transactions.charge_reference),
      invoice_reference=coalesce(excluded.invoice_reference,club_provider_financial_transactions.invoice_reference),
      balance_transaction_reference=coalesce(excluded.balance_transaction_reference,club_provider_financial_transactions.balance_transaction_reference),
      payout_reference=coalesce(excluded.payout_reference,club_provider_financial_transactions.payout_reference),
      gross_minor=excluded.gross_minor,fee_minor=coalesce(excluded.fee_minor,club_provider_financial_transactions.fee_minor),
      net_minor=coalesce(excluded.net_minor,club_provider_financial_transactions.net_minor),
      settlement_status=coalesce(excluded.settlement_status,club_provider_financial_transactions.settlement_status),
      settlement_created_at=coalesce(excluded.settlement_created_at,club_provider_financial_transactions.settlement_created_at),
      provider_metadata=excluded.provider_metadata,r12_duplicate=excluded.r12_duplicate,last_seen_at=now(),source_reason=excluded.source_reason;
    if existing.id is null then inserted_count:=inserted_count+1; else updated_count:=updated_count+1; end if;
    if customer_ref is not null and exists(select 1 from public.club_provider_customer_identity_links l
      where l.organisation_id=p_organisation_id and l.provider_type='stripe' and l.provider_account_key=p_account_key and l.provider_customer_reference=customer_ref) then linked_count:=linked_count+1;
    else unallocated_count:=unallocated_count+1; end if;
  end loop;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,reason,metadata)
  values(p_organisation_id,p_actor_user_id,actor_role,'stripe.financial_history_imported','provider_financial_transactions',btrim(p_reason),
    jsonb_build_object('account_key',p_account_key,'inserted',inserted_count,'updated',updated_count,'unchanged',unchanged_count,'linked',linked_count,'unallocated',unallocated_count,'deduplicated',deduplicated_count));
  return jsonb_build_object('inserted',inserted_count,'updated',updated_count,'unchanged',unchanged_count,'linked',linked_count,'unallocated',unallocated_count,'deduplicated',deduplicated_count);
end;
$$;

create or replace function public.club_link_verified_stripe_customer(
  p_actor_user_id uuid,p_organisation_id uuid,p_account_key text,p_provider_customer_reference text,
  p_customer_id uuid,p_match_basis text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; existing public.club_provider_customer_identity_links%rowtype; customer_record public.club_customers%rowtype; count_rows integer;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_account_key not in ('madhouse_franchise','madhouse_products_services')
     or p_provider_customer_reference !~ '^cus_[A-Za-z0-9]+$'
     or p_match_basis not in ('provider_member_metadata','imported_provider_references','corroborated_identity','manual_verified')
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'Stripe customer identity reconciliation input is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'Stripe customer identity reconciliation is not permitted' using errcode='42501'; end if;
  select * into customer_record from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if customer_record.id is null then raise exception 'Selected customer does not belong to this organisation' using errcode='23514'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext(p_account_key||':'||p_provider_customer_reference));
  if exists(select 1 from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='stripe'
    and provider_account_key=p_account_key and provider_customer_reference=p_provider_customer_reference and customer_id is not null and customer_id<>p_customer_id) then
    raise exception 'Imported Stripe financial history is already associated with another customer' using errcode='23505';
  end if;
  select * into existing from public.club_provider_customer_identity_links where organisation_id=p_organisation_id and provider_type='stripe'
    and provider_account_key=p_account_key and provider_customer_reference=p_provider_customer_reference for update;
  if found then
    if existing.customer_id<>p_customer_id then raise exception 'Stripe customer is already linked to another R12 customer' using errcode='23505'; end if;
    return jsonb_build_object('already_linked',true,'transactions_associated',0);
  end if;
  if exists(select 1 from public.club_provider_customer_identity_links where organisation_id=p_organisation_id and provider_type='stripe'
    and provider_account_key=p_account_key and customer_id=p_customer_id) then
    raise exception 'R12 customer already has a different Stripe customer in this account' using errcode='23505';
  end if;
  insert into public.club_provider_customer_identity_links(organisation_id,provider_type,provider_account_key,provider_customer_reference,customer_id,match_basis,reason,verified_by)
    values(p_organisation_id,'stripe',p_account_key,p_provider_customer_reference,p_customer_id,p_match_basis,btrim(p_reason),p_actor_user_id);
  update public.club_provider_financial_transactions set customer_id=p_customer_id,reconciliation_state='matched',last_seen_at=now()
    where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key=p_account_key
      and provider_customer_reference=p_provider_customer_reference and (customer_id is null or customer_id=p_customer_id);
  get diagnostics count_rows=row_count;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'stripe.provider_customer_identity_linked','club_customer',p_customer_id,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'provider_customer_reference',p_provider_customer_reference,'match_basis',p_match_basis,'transactions_associated',count_rows));
  return jsonb_build_object('already_linked',false,'transactions_associated',count_rows);
end;
$$;

alter function public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text) owner to postgres;
alter function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) owner to postgres;
revoke all on function public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text) to service_role;
grant execute on function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) to service_role;

do $postflight$
declare fn regprocedure; meta record; gc_rows bigint; identity_rows bigint;
begin
  foreach fn in array array[
    to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)'),
    to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)')
  ] loop
    select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name into meta from pg_proc p where p.oid=fn;
    if fn is null or not meta.prosecdef or meta.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(meta.proconfig)) then
      raise exception 'Stripe reconciliation RPC security postflight failed for %',fn;
    end if;
  end loop;
  if has_function_privilege('authenticated','public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)','EXECUTE')
     or has_function_privilege('anon','public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)','EXECUTE') then
    raise exception 'Stripe reconciliation RPC grants are too broad';
  end if;
  select count(*) into gc_rows from public.club_provider_financial_transactions where provider_type='gocardless';
  select count(*) into identity_rows from public.club_provider_customer_identity_links where provider_type='gocardless';
  if gc_rows<>current_setting('r12.stripe_financial_history.gc_rows')::bigint
     or identity_rows<>current_setting('r12.stripe_financial_history.gc_identity_rows')::bigint then
    raise exception 'Stripe finance migration changed existing GoCardless rows or identity links';
  end if;
end;
$postflight$;
commit;
