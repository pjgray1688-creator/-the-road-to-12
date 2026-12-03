-- Permit multiple historical provider customer records to belong to one
-- verified R12 customer. Provider identities remain unique within tenant,
-- provider and account, so no provider record can be shared by R12 customers.
begin;

do $preflight$
begin
  if to_regclass('public.club_provider_customer_identity_links') is null
     or to_regclass('public.club_provider_financial_transactions') is null
     or to_regprocedure('public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)') is null
     or to_regprocedure('public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)') is null then
    raise exception 'Provider customer identity reconciliation prerequisites are missing';
  end if;
end;
$preflight$;

do $drop_old_uniqueness$
declare constraint_row record;
begin
  for constraint_row in
    select conname from pg_constraint
     where conrelid='public.club_provider_customer_identity_links'::regclass and contype='u'
       and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, customer_id)'
  loop
    execute format('alter table public.club_provider_customer_identity_links drop constraint %I',constraint_row.conname);
  end loop;
end;
$drop_old_uniqueness$;

create or replace function public.club_link_verified_gocardless_customer(
  p_actor_user_id uuid,p_organisation_id uuid,p_account_key text,p_provider_customer_reference text,
  p_customer_id uuid,p_match_basis text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; existing public.club_provider_customer_identity_links%rowtype; customer_record public.club_customers%rowtype;
  transaction_count integer; already_linked boolean:=false;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_account_key not in ('carlton','rotherham')
     or p_provider_customer_reference !~ '^CU[A-Za-z0-9_-]+$'
     or p_match_basis not in ('provider_member_metadata','imported_provider_references','corroborated_identity','manual_verified')
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'GoCardless customer identity reconciliation input is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members
   where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'GoCardless customer identity reconciliation is not permitted' using errcode='42501';
  end if;
  select * into customer_record from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if customer_record.id is null then raise exception 'Selected Club customer does not belong to this organisation' using errcode='23514'; end if;
  perform pg_advisory_xact_lock(hashtext(p_organisation_id::text),hashtext(p_account_key||':'||p_provider_customer_reference));
  if exists(select 1 from public.club_provider_financial_transactions
    where organisation_id=p_organisation_id and provider_type='gocardless' and provider_account_key=p_account_key
      and provider_customer_reference=p_provider_customer_reference and customer_id is not null and customer_id<>p_customer_id) then
    raise exception 'Imported financial records contain a conflicting member association' using errcode='23505';
  end if;
  select * into existing from public.club_provider_customer_identity_links
   where organisation_id=p_organisation_id and provider_type='gocardless'
     and provider_account_key=p_account_key and provider_customer_reference=p_provider_customer_reference for update;
  if found then
    if existing.customer_id<>p_customer_id then raise exception 'Provider customer is already linked to a different Club customer' using errcode='23505'; end if;
    already_linked:=true;
  else
    insert into public.club_provider_customer_identity_links(
      organisation_id,provider_type,provider_account_key,provider_customer_reference,customer_id,match_basis,reason,verified_by
    ) values(p_organisation_id,'gocardless',p_account_key,p_provider_customer_reference,p_customer_id,p_match_basis,btrim(p_reason),p_actor_user_id);
  end if;
  update public.club_provider_financial_transactions
     set customer_id=p_customer_id,reconciliation_state='matched',last_seen_at=now()
   where organisation_id=p_organisation_id and provider_type='gocardless' and provider_account_key=p_account_key
     and provider_customer_reference=p_provider_customer_reference
     and (customer_id is null or (customer_id=p_customer_id and reconciliation_state<>'matched'));
  get diagnostics transaction_count=row_count;
  if not already_linked then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.provider_customer_identity_linked',
      'club_customer',p_customer_id,btrim(p_reason),jsonb_build_object('account_key',p_account_key,
        'provider_customer_reference',p_provider_customer_reference,'match_basis',p_match_basis,
        'provider_transactions_associated',transaction_count,'coverage_changed',false,'collection_control','unchanged'));
  end if;
  return jsonb_build_object('already_linked',already_linked,'transactions_associated',transaction_count);
end;
$$;
alter function public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text) owner to postgres;
revoke all on function public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text) to service_role;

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
alter function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) owner to postgres;
revoke all on function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text) to service_role;

do $postflight$
begin
  if exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, customer_id)') then
    raise exception 'Provider customer identity still has the old one-provider-per-R12-customer restriction';
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass
    and contype='u' and pg_get_constraintdef(oid)='UNIQUE (organisation_id, provider_type, provider_account_key, provider_customer_reference)') then
    raise exception 'Provider customer identity uniqueness is missing';
  end if;
end;
$postflight$;

commit;
