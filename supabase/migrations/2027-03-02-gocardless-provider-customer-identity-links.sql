-- Manager-approved provider-customer to imported Club-customer identity links.
-- A single approved customer link allocates all account-scoped historical
-- transactions; this does not require membership coverage or create a billing
-- arrangement. Household and ambiguous cases remain unlinked for review.
begin;

do $preflight$
begin
  if to_regclass('public.club_provider_financial_transactions') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_members') is null
     or to_regclass('public.club_audit_events') is null
     or to_regprocedure('public.club_import_verified_gocardless_arrangement(uuid,uuid,uuid,uuid,text,text,text,text,integer,text,text,timestamptz,text)') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Provider identity reconciliation prerequisites are missing';
  end if;
end;
$preflight$;

create table if not exists public.club_provider_customer_identity_links (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_type text not null check (provider_type='gocardless'),
  provider_account_key text not null check (provider_account_key in ('carlton','rotherham')),
  provider_customer_reference text not null check (provider_customer_reference ~ '^CU[A-Za-z0-9_-]+$'),
  customer_id uuid not null,
  match_basis text not null check (match_basis in ('provider_member_metadata','imported_provider_references','corroborated_identity','manual_verified')),
  reason text not null check (length(btrim(reason)) between 10 and 500),
  verified_by uuid not null references auth.users(id) on delete restrict,
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  unique (organisation_id,provider_type,provider_account_key,provider_customer_reference),
  unique (organisation_id,provider_type,provider_account_key,customer_id)
);
alter table public.club_provider_customer_identity_links owner to postgres;
alter table public.club_provider_customer_identity_links enable row level security;
revoke all on public.club_provider_customer_identity_links from public,anon,authenticated,service_role;

-- MemberId is kept separate from MembershipNumber and MembershipId. Only
-- explicit MemberId fields qualify for provider metadata identity matching.
create or replace function public.club_gocardless_source_member_id(p_normalized jsonb,p_raw jsonb)
returns text language sql immutable set search_path=pg_catalog,public as $$
  select case when count(distinct value)=1 then min(value) end
  from (
    select nullif(btrim(coalesce(p_normalized,'{}'::jsonb)->>'memberId'),'') as value
    union all select nullif(btrim(coalesce(p_normalized,'{}'::jsonb)->>'clubManagerMemberId'),'')
    union all select nullif(btrim(coalesce(p_normalized,'{}'::jsonb)->>'legacyMemberId'),'')
    union all select nullif(btrim(entry.value),'') from jsonb_each_text(
      case when jsonb_typeof(coalesce(p_raw,'{}'::jsonb))='object' then coalesce(p_raw,'{}'::jsonb) else '{}'::jsonb end
    ) entry
      where lower(regexp_replace(entry.key,'[^a-zA-Z0-9]','','g')) in ('memberid','clubmanagermemberid','legacymemberid')
  ) refs where value is not null;
$$;
alter function public.club_gocardless_source_member_id(jsonb,jsonb) owner to postgres;
revoke all on function public.club_gocardless_source_member_id(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.club_import_verified_gocardless_arrangement_from_metadata(
  p_actor_user_id uuid,p_organisation_id uuid,p_customer_id uuid,p_membership_id uuid,
  p_account_key text,p_provider_customer_reference text,p_provider_mandate_reference text,
  p_amount_minor integer,p_currency text,p_frequency text,p_next_due_at timestamptz,
  p_legacy_reference text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; source_customer_count integer; source_reference_count integer; source_household_count integer;
  source_missing_customer_count integer; conflicting_provider_count integer; changed_rows integer; result jsonb;
  c public.club_customers%rowtype; m public.club_memberships%rowtype; h public.club_membership_holders%rowtype;
  a public.club_membership_billing_arrangements%rowtype; holder_count integer; transaction_count integer;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or p_account_key not in ('carlton','rotherham')
     or p_provider_customer_reference !~ '^CU[A-Za-z0-9_-]+$'
     or p_provider_mandate_reference !~ '^MD[A-Za-z0-9_-]+$'
     or p_amount_minor is null or p_amount_minor<=0 or p_currency is distinct from 'GBP'
     or p_frequency not in ('weekly','monthly','quarterly','annual') or p_next_due_at is null
     or nullif(btrim(p_legacy_reference),'') is null
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'GoCardless metadata identity reconciliation input is invalid' using errcode='22023';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id
    and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'GoCardless management access is not permitted' using errcode='42501';
  end if;
  select count(distinct r.imported_customer_id),count(distinct lower(public.club_gocardless_source_member_id(r.normalized_values,r.raw_values))),
    count(*) filter(where nullif(btrim(r.normalized_values->>'householdReference'),'') is not null
      or nullif(btrim(r.normalized_values->>'responsiblePayerReference'),'') is not null),
    count(*) filter(where r.imported_customer_id is null),
    count(*) filter(where (nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is not null
        and r.normalized_values->>'providerCustomerReference'<>p_provider_customer_reference)
      or (nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is not null
        and r.normalized_values->>'providerSubscriptionReference'<>p_provider_mandate_reference))
    into source_customer_count,source_reference_count,source_household_count,source_missing_customer_count,conflicting_provider_count
    from public.club_member_import_rows r join public.club_member_import_batches b
      on b.id=r.batch_id and b.organisation_id=r.organisation_id
   where r.organisation_id=p_organisation_id and lower(b.source_system)='clubmanager'
     and lower(public.club_gocardless_source_member_id(r.normalized_values,r.raw_values))=lower(btrim(p_legacy_reference));
  if source_customer_count<>1 or source_reference_count<>1 or source_household_count>0
     or source_missing_customer_count>0 or conflicting_provider_count>0
     or not exists(select 1 from public.club_member_import_rows r join public.club_member_import_batches b
       on b.id=r.batch_id and b.organisation_id=r.organisation_id
       where r.organisation_id=p_organisation_id and lower(b.source_system)='clubmanager'
         and r.imported_customer_id=p_customer_id
         and lower(public.club_gocardless_source_member_id(r.normalized_values,r.raw_values))=lower(btrim(p_legacy_reference))) then
    raise exception 'GoCardless metadata MemberId is not one unambiguous non-household imported customer' using errcode='23514';
  end if;
  update public.club_member_import_rows r
     set normalized_values=coalesce(r.normalized_values,'{}'::jsonb)||jsonb_build_object(
       'providerCustomerReference',p_provider_customer_reference,'providerSubscriptionReference',p_provider_mandate_reference),updated_at=now()
    from public.club_member_import_batches b
   where b.id=r.batch_id and b.organisation_id=r.organisation_id and r.organisation_id=p_organisation_id
     and lower(b.source_system)='clubmanager' and r.imported_customer_id=p_customer_id
     and lower(public.club_gocardless_source_member_id(r.normalized_values,r.raw_values))=lower(btrim(p_legacy_reference))
     and (nullif(btrim(r.normalized_values->>'providerCustomerReference'),'') is null or r.normalized_values->>'providerCustomerReference'=p_provider_customer_reference)
     and (nullif(btrim(r.normalized_values->>'providerSubscriptionReference'),'') is null or r.normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference);
  get diagnostics changed_rows=row_count;
  if changed_rows=0 and not exists(select 1 from public.club_member_import_rows r
    where r.organisation_id=p_organisation_id and r.imported_customer_id=p_customer_id
      and lower(public.club_gocardless_source_member_id(r.normalized_values,r.raw_values))=lower(btrim(p_legacy_reference))
      and r.normalized_values->>'providerCustomerReference'=p_provider_customer_reference
      and r.normalized_values->>'providerSubscriptionReference'=p_provider_mandate_reference) then
    raise exception 'GoCardless metadata provider references could not be recorded' using errcode='23514';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for share;
  if c.id is null or m.id is null or m.status is distinct from 'active' then
    raise exception 'Selected imported customer or membership is not an active same-organisation record' using errcode='23514';
  end if;
  select count(*) into holder_count from public.club_membership_holders where membership_id=m.id and organisation_id=p_organisation_id;
  if holder_count<>1 then raise exception 'Multi-holder and household memberships require individual payer review' using errcode='23514'; end if;
  select * into h from public.club_membership_holders where membership_id=m.id and organisation_id=p_organisation_id for share;
  if not ((h.customer_id=p_customer_id) or (c.user_id is not null and h.user_id=c.user_id))
     or (c.user_id is not null and h.user_id is not null and c.user_id<>h.user_id) then
    raise exception 'Selected customer is not the exact verified membership holder' using errcode='23514';
  end if;
  select * into a from public.club_membership_billing_arrangements
    where organisation_id=p_organisation_id and membership_id=m.id for update;
  if found then
    if a.provider_type='gocardless' and a.collection_control='external' and a.provider_account_key=p_account_key
       and a.customer_id=p_customer_id and a.provider_customer_reference=p_provider_customer_reference
       and a.provider_subscription_reference=p_provider_mandate_reference and a.provider_plan_reference is null then
      -- Idempotent repair path: an arrangement can predate the transaction
      -- import. Re-running the approved mapping must still attach the rows
      -- already present for this exact account/customer/mandate tuple.
      update public.club_provider_financial_transactions
         set arrangement_id=a.id,membership_id=a.membership_id,customer_id=a.customer_id,
             reconciliation_state='matched',last_seen_at=now()
       where organisation_id=p_organisation_id and provider_type='gocardless'
         and provider_account_key=p_account_key and provider_customer_reference=p_provider_customer_reference
         and provider_mandate_reference=p_provider_mandate_reference
         and (arrangement_id is null or arrangement_id=a.id)
         and (customer_id is null or customer_id=p_customer_id);
      get diagnostics transaction_count=row_count;
      return jsonb_build_object('arrangement_id',a.id,'already_registered',true,
        'financial_transactions_linked',transaction_count);
    end if;
    raise exception 'Membership already has a different billing arrangement' using errcode='23505';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements
    where organisation_id=p_organisation_id and provider_type='gocardless'
      and ((provider_account_key=p_account_key and provider_subscription_reference=p_provider_mandate_reference)
        or (provider_account_key is not null and provider_account_key<>p_account_key
          and (provider_customer_reference=p_provider_customer_reference or provider_subscription_reference=p_provider_mandate_reference)))) then
    raise exception 'GoCardless customer or mandate is already mapped or conflicts across accounts' using errcode='23505';
  end if;
  insert into public.club_membership_billing_arrangements(
    organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,state,provider_authority_state,collection_status,
    collection_control,schedule_source,anniversary_established_at
  ) values (
    p_organisation_id,m.id,c.user_id,c.id,'gocardless','direct_debit',p_provider_customer_reference,
    p_provider_mandate_reference,p_account_key,null,p_amount_minor,p_currency,p_frequency,p_next_due_at,
    'active','active','blocked','external','imported_contract',p_next_due_at
  ) returning * into a;
  update public.club_provider_financial_transactions
     set arrangement_id=a.id,membership_id=a.membership_id,customer_id=a.customer_id,
         reconciliation_state='matched',last_seen_at=now()
   where organisation_id=p_organisation_id and provider_type='gocardless' and provider_account_key=p_account_key
     and provider_customer_reference=p_provider_customer_reference and provider_mandate_reference=p_provider_mandate_reference
     and (arrangement_id is null or arrangement_id=a.id)
     and (customer_id is null or customer_id=p_customer_id);
  get diagnostics transaction_count=row_count;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.external_arrangement_registered',
    'membership_billing_arrangement',a.id,btrim(p_reason),jsonb_build_object('account_key',p_account_key,
      'customer_reference',p_provider_customer_reference,'mandate_reference',p_provider_mandate_reference,
      'source_member_id',btrim(p_legacy_reference),'schedule_source','imported_contract',
      'collection_control','external','collection_status','blocked','financial_transactions_linked',transaction_count));
  result:=jsonb_build_object('arrangement_id',a.id,'already_registered',false);
  if changed_rows>0 then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'gocardless.metadata_identity_reference_recorded',
      'membership_billing_arrangement',(result->>'arrangement_id')::uuid,btrim(p_reason),
      jsonb_build_object('account_key',p_account_key,'source_member_id',btrim(p_legacy_reference),
        'provider_customer_reference',p_provider_customer_reference,'provider_mandate_reference',p_provider_mandate_reference,
        'changed_import_rows',changed_rows,'collection_control','external'));
  end if;
  return result;
end;
$$;
alter function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) owner to postgres;
revoke all on function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.club_import_verified_gocardless_arrangement_from_metadata(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,timestamptz,text,text) to service_role;

create or replace function public.club_apply_provider_customer_identity_link()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare linked_customer_id uuid; arrangement_customer_id uuid;
begin
  if new.provider_type<>'gocardless' or new.provider_customer_reference is null then return new; end if;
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
drop trigger if exists club_apply_provider_customer_identity_link on public.club_provider_financial_transactions;
create trigger club_apply_provider_customer_identity_link
before insert or update of provider_type,provider_account_key,provider_customer_reference,customer_id,arrangement_id
on public.club_provider_financial_transactions
for each row execute function public.club_apply_provider_customer_identity_link();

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
    if exists(select 1 from public.club_provider_customer_identity_links
      where organisation_id=p_organisation_id and provider_type='gocardless'
        and provider_account_key=p_account_key and customer_id=p_customer_id) then
      raise exception 'Club customer already has a different provider customer in this account; individual review is required' using errcode='23505';
    end if;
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

create or replace function public.club_link_verified_gocardless_customers_bulk(
  p_actor_user_id uuid,p_organisation_id uuid,p_links jsonb,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare item jsonb; linked_count integer:=0; already_count integer:=0; transactions_count integer:=0; result jsonb;
begin
  if auth.role() is distinct from 'service_role' or jsonb_typeof(p_links)<>'array'
     or jsonb_array_length(p_links)<1 or jsonb_array_length(p_links)>100
     or length(btrim(coalesce(p_reason,''))) not between 10 and 500 then
    raise exception 'GoCardless bulk identity reconciliation batch is invalid' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(p_links) loop
    result:=public.club_link_verified_gocardless_customer(
      p_actor_user_id,p_organisation_id,item->>'account',item->>'provider_customer_reference',
      nullif(item->>'customer_id','')::uuid,item->>'match_basis',p_reason);
    if coalesce((result->>'already_linked')::boolean,false) then already_count:=already_count+1; else linked_count:=linked_count+1; end if;
    transactions_count:=transactions_count+coalesce((result->>'transactions_associated')::integer,0);
  end loop;
  return jsonb_build_object('linked',linked_count,'already_linked',already_count,'transactions_associated',transactions_count);
end;
$$;
alter function public.club_link_verified_gocardless_customers_bulk(uuid,uuid,jsonb,text) owner to postgres;
revoke all on function public.club_link_verified_gocardless_customers_bulk(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.club_link_verified_gocardless_customers_bulk(uuid,uuid,jsonb,text) to service_role;

create or replace function public.club_list_gocardless_customer_identity_links(
  p_actor_user_id uuid,p_organisation_id uuid
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare actor_role text; result jsonb;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null
     or p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
    raise exception 'GoCardless identity link read is not permitted' using errcode='42501';
  end if;
  select role into actor_role from public.club_members
   where organisation_id=p_organisation_id and user_id=p_actor_user_id and active and role in ('owner','gym_admin');
  if actor_role is null then raise exception 'GoCardless identity link read is not permitted' using errcode='42501'; end if;
  select jsonb_build_object('links',coalesce(jsonb_agg(jsonb_build_object(
    'account_key',provider_account_key,'provider_customer_reference',provider_customer_reference,
    'customer_id',customer_id,'match_basis',match_basis,'verified_at',verified_at
  ) order by provider_account_key,provider_customer_reference),'[]'::jsonb))
    into result from public.club_provider_customer_identity_links
   where organisation_id=p_organisation_id and provider_type='gocardless';
  return result;
end;
$$;
alter function public.club_list_gocardless_customer_identity_links(uuid,uuid) owner to postgres;
revoke all on function public.club_list_gocardless_customer_identity_links(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_list_gocardless_customer_identity_links(uuid,uuid) to service_role;

do $postflight$
declare fn regprocedure; owner_name text; definer boolean; path text;
begin
  if not exists(select 1 from pg_constraint where conrelid='public.club_provider_customer_identity_links'::regclass and contype='f')
     or not exists(select 1 from pg_trigger where tgrelid='public.club_provider_financial_transactions'::regclass and tgname='club_apply_provider_customer_identity_link' and not tgisinternal) then
    raise exception 'Provider customer identity link schema postflight failed';
  end if;
  foreach fn in array array[
    to_regprocedure('public.club_link_verified_gocardless_customer(uuid,uuid,text,text,uuid,text,text)'),
    to_regprocedure('public.club_link_verified_gocardless_customers_bulk(uuid,uuid,jsonb,text)'),
    to_regprocedure('public.club_list_gocardless_customer_identity_links(uuid,uuid)')
  ] loop
    select r.rolname,p.prosecdef,array_to_string(p.proconfig,',') into owner_name,definer,path
      from pg_proc p join pg_roles r on r.oid=p.proowner where p.oid=fn;
    if fn is null or owner_name<>'postgres' or not definer or path not like '%search_path=pg_catalog, public%'
       or not has_function_privilege('service_role',fn,'EXECUTE')
       or has_function_privilege('authenticated',fn,'EXECUTE') or has_function_privilege('anon',fn,'EXECUTE') then
      raise exception 'Provider customer identity RPC security postflight failed';
    end if;
  end loop;
end;
$postflight$;
commit;
