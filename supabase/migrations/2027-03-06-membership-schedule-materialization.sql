-- Explicit, reversible materialization of reviewed external membership schedules.
-- This records R12 billing state only; every imported arrangement remains externally
-- controlled and blocked, and no provider is contacted by this migration or RPC.
begin;

do $$
begin
  if to_regclass('public.club_membership_schedule_imports') is null
    or to_regclass('public.club_membership_schedule_import_rows') is null
    or to_regclass('public.club_membership_collection_handovers') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_billing_provider_events') is null
    or to_regclass('public.club_provider_customer_identity_links') is null
    or to_regclass('public.club_provider_financial_transactions') is null
    or to_regclass('public.club_member_import_rows') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_audit_events') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Membership schedule materialization prerequisites are missing; apply the reviewed Membership, Billing and Provider Identity migrations first';
  end if;
end; $$;

alter table public.club_membership_billing_arrangements drop constraint if exists club_membership_billing_arrangements_frequency_check;
alter table public.club_membership_billing_arrangements add constraint club_membership_billing_arrangements_frequency_check
  check (frequency in ('weekly','fortnightly','monthly','quarterly','annual','other'));
alter table public.club_membership_billing_obligations drop constraint if exists club_membership_billing_obligations_frequency_check;
alter table public.club_membership_billing_obligations add constraint club_membership_billing_obligations_frequency_check
  check (frequency in ('weekly','fortnightly','monthly','quarterly','annual','other'));

create or replace function public.club_next_membership_billing_due(p_due_at timestamptz,p_frequency text)
returns timestamptz language plpgsql immutable set search_path=pg_catalog,public as $$
declare months integer; target date; day integer; last_day integer;
begin
  if p_frequency='weekly' then return p_due_at+interval '7 days'; end if;
  if p_frequency='fortnightly' then return p_due_at+interval '14 days'; end if;
  if p_frequency='annual' then return p_due_at+interval '1 year'; end if;
  if p_frequency not in ('monthly','quarterly') then return null; end if;
  months:=case when p_frequency='monthly' then 1 else 3 end;
  day:=extract(day from p_due_at)::integer;
  target:=(date_trunc('month',p_due_at)::date+(months||' months')::interval)::date;
  last_day:=extract(day from (date_trunc('month',target::timestamp)+interval '1 month - 1 day'))::integer;
  return target+(least(day,last_day)-1)*interval '1 day'+(p_due_at-date_trunc('day',p_due_at));
end; $$;

alter table public.club_membership_billing_arrangements
  add column if not exists imported_schedule_row_id uuid references public.club_membership_schedule_import_rows(id) on delete restrict,
  add column if not exists stripe_merchant_entity text check (stripe_merchant_entity is null or stripe_merchant_entity in ('madhouse_franchise','madhouse_products_services')),
  add column if not exists stripe_account_id text check (stripe_account_id is null or stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  add column if not exists provider_payment_method_reference text,
  add column if not exists provider_account_reference text;
alter table public.club_membership_billing_obligations
  add column if not exists imported_schedule_row_id uuid references public.club_membership_schedule_import_rows(id) on delete restrict,
  add column if not exists provider_notice_due_at date,
  add column if not exists provider_notice_lead_days integer check (provider_notice_lead_days is null or provider_notice_lead_days between 0 and 60),
  add column if not exists provider_notice_requirement text,
  add column if not exists provider_notice_evidence text,
  add column if not exists provider_account_reference text;
alter table public.club_membership_collection_handovers
  add column if not exists final_collection_reconciliation_evidence text;

create table if not exists public.club_membership_schedule_materializations (
  import_row_id uuid primary key references public.club_membership_schedule_import_rows(id) on delete restrict,
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  arrangement_id uuid not null,
  obligation_id uuid not null,
  materialized_by uuid not null references auth.users(id) on delete restrict,
  materialized_at timestamptz not null default now(),
  authority_evidence text not null,
  consent_evidence text not null,
  notification_requirement text not null,
  notification_lead_days integer not null check(notification_lead_days between 0 and 60),
  notification_evidence text not null,
  approval_reason text not null,
  reversed_by uuid references auth.users(id) on delete restrict,
  reversed_at timestamptz,
  reversal_reason text,
  unique (arrangement_id), unique (obligation_id),
  foreign key (arrangement_id,organisation_id) references public.club_membership_billing_arrangements(id,organisation_id) on delete restrict,
  foreign key (obligation_id,organisation_id) references public.club_membership_billing_obligations(id,organisation_id) on delete restrict,
  check ((reversed_by is null)=(reversed_at is null)),
  check ((reversed_at is null)=(reversal_reason is null))
);
create unique index if not exists club_billing_imported_schedule_row_uq
  on public.club_membership_billing_arrangements(imported_schedule_row_id) where imported_schedule_row_id is not null;
create unique index if not exists club_billing_obligation_imported_schedule_row_uq
  on public.club_membership_billing_obligations(imported_schedule_row_id) where imported_schedule_row_id is not null;
create unique index if not exists club_billing_stripe_imported_subscription_uq
  on public.club_membership_billing_arrangements(stripe_account_id,provider_subscription_reference)
  where provider_type='stripe' and stripe_account_id is not null and provider_subscription_reference is not null;

alter table public.club_membership_schedule_materializations enable row level security;
revoke all on public.club_membership_schedule_materializations from public,anon,authenticated;
grant select on public.club_membership_schedule_materializations to authenticated;
drop policy if exists club_membership_schedule_materializations_manager_read on public.club_membership_schedule_materializations;
create policy club_membership_schedule_materializations_manager_read on public.club_membership_schedule_materializations
  for select to authenticated using (public.club_capability_allowed(organisation_id,auth.uid(),'memberships.manage'));

create or replace function public.club_record_membership_collection_handover_reconciled(
  p_organisation_id uuid,p_current_scheduling_owner text,p_external_cutoff_at timestamptz,p_import_id uuid,
  p_cutoff_evidence text,p_final_collection_reconciliation_evidence text,p_emergency_suspension_tested boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection handover is not permitted' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0));
  if length(btrim(coalesce(p_final_collection_reconciliation_evidence,''))) not between 10 and 1000 then
    raise exception 'Final Club Manager collection reconciliation evidence is required' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_collection_handovers where organisation_id=p_organisation_id and emergency_suspended_at is not null) then
    raise exception 'Emergency suspension is active; handover cannot resume collection work' using errcode='55000';
  end if;
  result:=public.club_record_membership_collection_handover(p_organisation_id,p_current_scheduling_owner,p_external_cutoff_at,
    p_import_id,true,p_cutoff_evidence,p_emergency_suspension_tested);
  update public.club_membership_collection_handovers set final_collection_reconciliation_evidence=left(btrim(p_final_collection_reconciliation_evidence),1000),updated_at=now()
    where organisation_id=p_organisation_id and approved_import_id=p_import_id;
  if not found then raise exception 'Final reconciliation evidence could not be linked to the approved import' using errcode='P0002'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    select p_organisation_id,auth.uid(),m.role,'membership_final_collection_reconciliation_recorded','membership_collection_handover',p_organisation_id,
      left(btrim(p_final_collection_reconciliation_evidence),500),jsonb_build_object('import_id',p_import_id,'confirmed_external_cutoff_at',p_external_cutoff_at)
    from public.club_members m where m.organisation_id=p_organisation_id and m.user_id=auth.uid() and m.active;
  return result||jsonb_build_object('final_reconciliation_recorded',true);
end; $$;
revoke all on function public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean) from public,anon,authenticated;
revoke all on function public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean) from public,anon;
grant execute on function public.club_record_membership_collection_handover_reconciled(uuid,text,timestamptz,uuid,text,text,boolean) to authenticated;

create or replace function public.club_materialize_membership_schedule_row(
  p_organisation_id uuid,p_import_row_id uuid,p_approval_reason text,p_authority_evidence text,
  p_stripe_transferable_authority_confirmed boolean default false
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor_role text; r public.club_membership_schedule_import_rows%rowtype;
  import_record public.club_membership_schedule_imports%rowtype;
  handover public.club_membership_collection_handovers%rowtype;
  materialized public.club_membership_schedule_materializations%rowtype;
  schedule jsonb; member_import public.club_member_import_rows%rowtype; payer_import public.club_member_import_rows%rowtype;
  member_customer public.club_customers%rowtype; payer_customer public.club_customers%rowtype;
  m public.club_memberships%rowtype; product public.club_products%rowtype; holder_count integer;
  a public.club_membership_billing_arrangements%rowtype; o public.club_membership_billing_obligations%rowtype;
  frequency text; due_date date; due_at timestamptz; provider text; account_key text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership schedule materialization is not permitted' using errcode='42501';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  if actor_role is null then raise exception 'Active organisation membership required' using errcode='42501'; end if;
  if length(btrim(coalesce(p_approval_reason,''))) not between 10 and 500 or length(btrim(coalesce(p_authority_evidence,''))) not between 10 and 1000 then
    raise exception 'Record the authorization reason and evidence reference' using errcode='22023';
  end if;
  select * into r from public.club_membership_schedule_import_rows where id=p_import_row_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Schedule row is unavailable in this organisation' using errcode='P0002'; end if;
  select * into materialized from public.club_membership_schedule_materializations where import_row_id=r.id for update;
  if found then
    if materialized.reversed_at is null then return jsonb_build_object('materialized',true,'already_materialized',true,'arrangement_id',materialized.arrangement_id,'obligation_id',materialized.obligation_id); end if;
    raise exception 'This schedule row was reversed; stage a corrected import before retrying' using errcode='23505';
  end if;
  select * into import_record from public.club_membership_schedule_imports where id=r.import_id and organisation_id=p_organisation_id for share;
  select * into handover from public.club_membership_collection_handovers where organisation_id=p_organisation_id for share;
  if import_record.status<>'approved' or handover.approved_import_id is distinct from import_record.id
    or handover.confirmed_external_cutoff_at is null or handover.confirmed_external_cutoff_at>now()
    or handover.pending_provider_payments_reviewed_at is null or nullif(btrim(handover.final_collection_reconciliation_evidence),'') is null
    or handover.emergency_suspension_tested_at is null
    or handover.emergency_suspended_at is not null then
    raise exception 'Approved schedule, confirmed elapsed cutoff, reconciled pending collections, and tested unsuspended handover are required' using errcode='22023';
  end if;
  schedule:=r.schedule_data;
  if jsonb_array_length(r.validation_issues)>0 or jsonb_array_length(r.review_exclusions)>0
    or coalesce(schedule->>'organisationId','')<>p_organisation_id::text
    or coalesce(schedule->>'instruction','')<>'active'
    or coalesce(schedule->>'pendingRetryStatus','')<>'clear'
    or jsonb_typeof(schedule->'pendingProviderPaymentReferences') is distinct from 'array'
    or case when jsonb_typeof(schedule->'pendingProviderPaymentReferences')='array' then jsonb_array_length(schedule->'pendingProviderPaymentReferences')>0 else false end
    or jsonb_typeof(schedule->'outstandingObligationReferences') is distinct from 'array'
    or case when jsonb_typeof(schedule->'outstandingObligationReferences')='array' then jsonb_array_length(schedule->'outstandingObligationReferences')>0 else false end
    or nullif(btrim(schedule->>'collectionAuthorityEvidence'),'') is null
    or nullif(btrim(schedule->>'consentEvidence'),'') is null
    or nullif(btrim(schedule->>'providerNotificationRequirement'),'') is null
    or nullif(btrim(schedule->>'providerNotificationEvidence'),'') is null
    or coalesce(schedule->>'providerNotificationLeadDays','') !~ '^\d{1,2}$'
    or (schedule->>'providerNotificationLeadDays')::integer not between 0 and 60
    or nullif(btrim(schedule->>'sourceScheduleId'),'') is null then
    raise exception 'Schedule row has unresolved authority, consent, pending-payment, or retry evidence' using errcode='22023';
  end if;
  provider:=schedule->>'provider';
  due_date:=(schedule->>'nextVerifiedCollection')::date;
  if due_date<=current_date or coalesce(schedule->>'amountMinor','') !~ '^[1-9][0-9]*$'
    or (schedule->>'amountMinor')::numeric<1 or (schedule->>'amountMinor')::numeric>2147483647
    or (schedule->>'currency') !~ '^[A-Z]{3}$' then raise exception 'Schedule amount, currency, or collection date is invalid' using errcode='22023'; end if;
  frequency:=case schedule->>'cadence' when 'weekly' then 'weekly' when 'fortnightly' then 'fortnightly' when 'monthly' then 'monthly' when 'quarterly' then 'quarterly' when 'annual' then 'annual' else null end;
  if frequency is null then raise exception 'This billing cadence is not supported by the obligation ledger' using errcode='22023'; end if;
  due_at:=due_date::timestamp at time zone 'UTC';
  account_key:=case lower(schedule->>'venue') when 'carlton' then 'carlton' when 'rotherham' then 'rotherham' else null end;
  if account_key is null or nullif(btrim(schedule->>'merchantAccount'),'') is null then raise exception 'Provider account and venue routing are required' using errcode='22023'; end if;

  select * into member_import from public.club_member_import_rows where organisation_id=p_organisation_id
    and normalized_values->>'legacyReference'=schedule->>'memberReference' and imported_customer_id is not null and imported_membership_id is not null
    order by updated_at desc limit 2;
  if member_import.id is null or member_import.normalized_values->>'legacyReference' is distinct from schedule->>'memberReference' then
    raise exception 'Member reference must resolve to one authoritative imported membership' using errcode='23514'; end if;
  if (select count(*) from public.club_member_import_rows where organisation_id=p_organisation_id and normalized_values->>'legacyReference'=schedule->>'memberReference' and imported_customer_id is not null and imported_membership_id is not null)<>1 then
    raise exception 'Member reference is ambiguous; resolve the duplicate import identity first' using errcode='23514'; end if;
  select * into payer_import from public.club_member_import_rows where organisation_id=p_organisation_id
    and normalized_values->>'legacyReference'=schedule->>'payerReference' and imported_customer_id is not null order by updated_at desc limit 2;
  if payer_import.id is null or (select count(*) from public.club_member_import_rows where organisation_id=p_organisation_id and normalized_values->>'legacyReference'=schedule->>'payerReference' and imported_customer_id is not null)<>1 then
    raise exception 'Payer reference must resolve to one authoritative imported customer' using errcode='23514'; end if;
  select * into member_customer from public.club_customers where id=member_import.imported_customer_id and organisation_id=p_organisation_id for share;
  select * into payer_customer from public.club_customers where id=payer_import.imported_customer_id and organisation_id=p_organisation_id for share;
  select * into m from public.club_memberships where id=member_import.imported_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status<>'active' or member_customer.id is null or payer_customer.id is null then raise exception 'Imported member, payer, or active membership no longer resolves' using errcode='23514'; end if;
  if nullif(btrim(schedule->>'membershipReference'),'') is null
    or (schedule->>'membershipReference'<>m.id::text
      and schedule->>'membershipReference' is distinct from member_import.normalized_values->>'membershipReference') then
    raise exception 'Membership reference does not resolve to the authoritative imported membership' using errcode='23514'; end if;
  if payer_customer.user_id is null then raise exception 'The authoritative payer must be linked to a verified R12 account before billing can be materialized' using errcode='23514'; end if;
  select * into product from public.club_products where id=m.product_id and organisation_id=p_organisation_id for share;
  if product.name is distinct from schedule->>'productReference' or product.billing<>'recurring' or product.duration_days in (1,7) then
    raise exception 'Imported product does not match an active recurring membership product' using errcode='23514'; end if;
  if (member_customer.user_id is not null and not exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.organisation_id=p_organisation_id and h.user_id=member_customer.user_id))
    or (member_customer.user_id is null and not exists(select 1 from public.club_membership_holders h where h.membership_id=m.id and h.organisation_id=p_organisation_id and h.customer_id=member_customer.id)) then
    raise exception 'Member is not a holder of the imported membership' using errcode='23514'; end if;
  if coalesce(payer_import.normalized_values->>'providerCustomerReference','')<>coalesce(schedule->>'providerCustomerReference','') then
    raise exception 'Provider customer reference does not match the authoritative payer import identity' using errcode='23514'; end if;
  if exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=m.id) then
    raise exception 'A billing arrangement already exists; native R12 arrangements are preserved' using errcode='23505'; end if;

  if provider='gocardless' then
    if (schedule->>'providerNotificationLeadDays')::integer<10 then raise exception 'GoCardless notice evidence must preserve at least the existing ten-calendar-day submission buffer' using errcode='22023'; end if;
    if schedule->>'providerCustomerReference' !~ '^CU[A-Za-z0-9_-]+$' or schedule->>'mandateOrPaymentMethodReference' !~ '^MD[A-Za-z0-9_-]+$'
      or (nullif(schedule->>'providerSubscriptionReference','') is not null and schedule->>'providerSubscriptionReference' !~ '^SB[A-Za-z0-9_-]+$') then
      raise exception 'GoCardless customer, mandate, or native subscription identity is invalid' using errcode='22023'; end if;
    if exists(select 1 from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and provider_type='gocardless'
      and provider_account_key=account_key and provider_subscription_reference=schedule->>'mandateOrPaymentMethodReference') then
      raise exception 'GoCardless mandate is already mapped in this provider account' using errcode='23505'; end if;
    if coalesce(payer_import.normalized_values->>'providerSubscriptionReference','')<>coalesce(schedule->>'mandateOrPaymentMethodReference','') then
      raise exception 'GoCardless mandate does not match the authoritative payer import identity' using errcode='23514'; end if;
    if not exists(select 1 from public.club_provider_customer_identity_links where organisation_id=p_organisation_id and provider_type='gocardless'
      and provider_account_key=account_key and provider_customer_reference=schedule->>'providerCustomerReference' and customer_id=payer_customer.id) then
      raise exception 'GoCardless customer is not verified against the selected provider account and payer' using errcode='23514'; end if;
  elsif provider='stripe' then
    if schedule->>'providerCustomerReference' !~ '^cus_[A-Za-z0-9]+$' or schedule->>'providerSubscriptionReference' !~ '^sub_[A-Za-z0-9]+$'
      or schedule->>'mandateOrPaymentMethodReference' !~ '^pm_[A-Za-z0-9]+$' or schedule->>'merchantAccount' !~ '^acct_[A-Za-z0-9]+$'
      or coalesce(schedule->>'stripeMerchantEntity','')<>'madhouse_franchise'
      or schedule->>'stripeAuthorityState' not in ('transferable','fresh_authorization')
      or not p_stripe_transferable_authority_confirmed
      or nullif(btrim(schedule->>'stripeMigrationOrReauthorisationEvidence'),'') is null then
      raise exception 'Stripe requires verified Franchise routing and transferable or fresh payer authority' using errcode='22023'; end if;
    if coalesce(payer_import.normalized_values->>'providerSubscriptionReference','')<>coalesce(schedule->>'providerSubscriptionReference','') then
      raise exception 'Stripe subscription does not match the authoritative payer import identity' using errcode='23514'; end if;
    if not exists(select 1 from public.club_provider_customer_identity_links where organisation_id=p_organisation_id and provider_type='stripe'
      and provider_account_key='madhouse_franchise' and provider_customer_reference=schedule->>'providerCustomerReference' and customer_id=payer_customer.id) then
      raise exception 'Stripe customer is not verified against the Franchise account and payer' using errcode='23514'; end if;
  else raise exception 'Unsupported recurring provider' using errcode='22023'; end if;

  insert into public.club_membership_billing_arrangements(
    organisation_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,provider_account_key,provider_plan_reference,
    amount_minor,currency,frequency,next_due_at,state,provider_authority_state,collection_status,
    collection_control,schedule_source,anniversary_established_at,imported_schedule_row_id,
    stripe_merchant_entity,stripe_account_id,provider_payment_method_reference,provider_account_reference
  ) values(
    p_organisation_id,m.id,payer_customer.user_id,payer_customer.id,provider,
    case when provider='gocardless' then 'direct_debit' else 'recurring_card' end,
    schedule->>'providerCustomerReference',
    case when provider='gocardless' then schedule->>'mandateOrPaymentMethodReference' else schedule->>'providerSubscriptionReference' end,
    case when provider='gocardless' then account_key else null end,
    case when provider='gocardless' then nullif(schedule->>'providerSubscriptionReference','') else null end,
    (schedule->>'amountMinor')::integer,schedule->>'currency',frequency,due_at,'active','active','blocked','external','imported_contract',due_at,r.id,
    case when provider='stripe' then 'madhouse_franchise' else null end,
    case when provider='stripe' then schedule->>'merchantAccount' else null end,
    case when provider='stripe' then schedule->>'mandateOrPaymentMethodReference' else null end,
    schedule->>'merchantAccount'
  ) returning * into a;
  insert into public.club_membership_billing_obligations(
    organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,payment_method_family,
    provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,period_key,state,
    provider_charge_date,provider_account_key,imported_schedule_row_id,
    provider_notice_due_at,provider_notice_lead_days,provider_notice_requirement,provider_notice_evidence,provider_account_reference
  ) values(
    p_organisation_id,a.id,m.id,a.user_id,payer_customer.id,provider,a.payment_method_family,a.provider_customer_reference,
    a.provider_subscription_reference,a.amount_minor,a.currency,frequency,due_at,'imported-schedule:'||r.row_fingerprint,'upcoming',due_date,
    case when provider='gocardless' then account_key else null end,r.id,
    due_date-(schedule->>'providerNotificationLeadDays')::integer,(schedule->>'providerNotificationLeadDays')::integer,
    schedule->>'providerNotificationRequirement',left(btrim(schedule->>'providerNotificationEvidence'),1000),schedule->>'merchantAccount'
  ) returning * into o;
  insert into public.club_membership_schedule_materializations(import_row_id,organisation_id,arrangement_id,obligation_id,materialized_by,authority_evidence,consent_evidence,notification_requirement,notification_lead_days,notification_evidence,approval_reason)
    values(r.id,p_organisation_id,a.id,o.id,auth.uid(),left(btrim(p_authority_evidence),1000),left(btrim(schedule->>'consentEvidence'),1000),
      left(btrim(schedule->>'providerNotificationRequirement'),500),(schedule->>'providerNotificationLeadDays')::integer,
      left(btrim(schedule->>'providerNotificationEvidence'),1000),left(btrim(p_approval_reason),500)) returning * into materialized;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_schedule_materialized','membership_billing_arrangement',a.id,btrim(p_approval_reason),
      jsonb_build_object('import_id',r.import_id,'import_row_id',r.id,'source_schedule_id',schedule->>'sourceScheduleId','provider',provider,
        'provider_account_key',account_key,'next_collection_date',due_date,'amount_minor',a.amount_minor,'currency',a.currency,
        'collection_control','external','collection_status','blocked','authority_evidence',left(btrim(p_authority_evidence),1000),
        'consent_evidence',left(btrim(schedule->>'consentEvidence'),1000),
        'provider_notification_requirement',left(btrim(schedule->>'providerNotificationRequirement'),500),
        'provider_notification_lead_days',(schedule->>'providerNotificationLeadDays')::integer,
        'provider_notification_evidence',left(btrim(schedule->>'providerNotificationEvidence'),1000)));
  return jsonb_build_object('materialized',true,'already_materialized',false,'arrangement_id',a.id,'obligation_id',o.id,'collection_date',due_date,'collection_control','external');
end; $$;

-- Serialize handover and emergency suspension updates so recording an older
-- handover cannot clear a suspension committed concurrently.
create or replace function public.club_suspend_membership_collections(p_organisation_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare in_flight_count integer; blocked_arrangements integer;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection suspension is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_reason),'') is null then raise exception 'A suspension reason is required' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0));
  select count(*) into in_flight_count from public.club_membership_billing_obligations
    where organisation_id=p_organisation_id and (provider_payment_reference is not null or collection_claimed_at is not null or state='payment_pending');
  insert into public.club_membership_collection_handovers(organisation_id,emergency_suspended_at,updated_at)
    values(p_organisation_id,now(),now())
    on conflict(organisation_id) do update set emergency_suspended_at=coalesce(club_membership_collection_handovers.emergency_suspended_at,excluded.emergency_suspended_at),updated_at=now();
  update public.club_membership_billing_arrangements set collection_status='blocked',action_required_reason='emergency_suspension',updated_at=now()
    where organisation_id=p_organisation_id and provider_type in ('gocardless','stripe') and state='active';
  get diagnostics blocked_arrangements=row_count;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_collections_emergency_suspended','organisation',p_organisation_id,
      jsonb_build_object('reason',left(btrim(p_reason),500),'blocked_arrangements',blocked_arrangements,'in_flight_payments_requiring_reconciliation',in_flight_count));
  return jsonb_build_object('suspended',true,'blocked_arrangements',blocked_arrangements,'in_flight_payments_requiring_reconciliation',in_flight_count);
end; $$;
revoke all on function public.club_suspend_membership_collections(uuid,text) from public,anon;
grant execute on function public.club_suspend_membership_collections(uuid,text) to authenticated;

create or replace function public.club_resume_membership_collections(p_organisation_id uuid,p_reconciliation_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; in_flight_count integer;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection resumption is not permitted' using errcode='42501';
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  if actor_role is null then raise exception 'Active organisation membership required' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reconciliation_evidence,''))) not between 10 and 1000 then
    raise exception 'Record evidence that submitted provider activity has been reconciled' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0));
  perform 1 from public.club_membership_collection_handovers where organisation_id=p_organisation_id and emergency_suspended_at is not null for update;
  if not found then raise exception 'Emergency suspension is not active' using errcode='55000'; end if;
  select count(*) into in_flight_count from public.club_membership_billing_obligations
    where organisation_id=p_organisation_id and (collection_claimed_at is not null or state='payment_pending');
  if in_flight_count>0 then raise exception 'Submitted or in-flight provider payments must be reconciled before resumption' using errcode='55000'; end if;
  update public.club_membership_collection_handovers set emergency_suspended_at=null,updated_at=now() where organisation_id=p_organisation_id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_collections_emergency_resumed','organisation',p_organisation_id,
      left(btrim(p_reconciliation_evidence),500),jsonb_build_object('in_flight_payments_requiring_reconciliation',in_flight_count,'arrangements_remain_blocked',true));
  return jsonb_build_object('resumed',true,'arrangements_remain_blocked',true,'collection_activation_changed',false);
end; $$;
revoke all on function public.club_resume_membership_collections(uuid,text) from public,anon;
grant execute on function public.club_resume_membership_collections(uuid,text) to authenticated;

create or replace function public.club_reverse_membership_schedule_materialization(
  p_organisation_id uuid,p_import_row_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor_role text; x public.club_membership_schedule_materializations%rowtype; a public.club_membership_billing_arrangements%rowtype; o public.club_membership_billing_obligations%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Schedule reversal is not permitted' using errcode='42501'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  if length(btrim(coalesce(p_reason,''))) not between 10 and 500 then raise exception 'A reversal reason is required' using errcode='22023'; end if;
  select * into x from public.club_membership_schedule_materializations where import_row_id=p_import_row_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Materialized schedule row is unavailable' using errcode='P0002'; end if;
  if x.reversed_at is not null then return jsonb_build_object('reversed',true,'already_reversed',true); end if;
  select * into a from public.club_membership_billing_arrangements where id=x.arrangement_id and organisation_id=p_organisation_id for update;
  select * into o from public.club_membership_billing_obligations where id=x.obligation_id and organisation_id=p_organisation_id for update;
  if a.collection_control<>'external' or a.imported_schedule_row_id is distinct from p_import_row_id
    or o.imported_schedule_row_id is distinct from p_import_row_id or o.state<>'upcoming'
    or o.provider_payment_reference is not null or o.collection_claimed_at is not null
    or exists(select 1 from public.club_membership_billing_payments where obligation_id=o.id)
    or exists(select 1 from public.club_membership_billing_provider_events where obligation_id=o.id)
    or exists(select 1 from public.club_provider_financial_transactions where arrangement_id=a.id) then
    raise exception 'This schedule has submitted or in-flight provider activity and cannot be reversed automatically' using errcode='23514'; end if;
  update public.club_membership_billing_obligations set state='cancelled',cancelled_at=now(),updated_at=now() where id=o.id;
  update public.club_membership_billing_arrangements set state='cancelled',collection_status='blocked',action_required_reason='schedule_materialization_reversed',updated_at=now() where id=a.id;
  update public.club_membership_schedule_materializations set reversed_by=auth.uid(),reversed_at=now(),reversal_reason=left(btrim(p_reason),500) where import_row_id=p_import_row_id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_schedule_materialization_reversed','membership_billing_arrangement',a.id,btrim(p_reason),
      jsonb_build_object('import_row_id',p_import_row_id,'obligation_id',o.id,'provider_activity_checked',true));
  return jsonb_build_object('reversed',true,'already_reversed',false);
end; $$;

revoke all on function public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean),public.club_reverse_membership_schedule_materialization(uuid,uuid,text) from public,anon;
grant execute on function public.club_materialize_membership_schedule_row(uuid,uuid,text,text,boolean),public.club_reverse_membership_schedule_materialization(uuid,uuid,text) to authenticated;
comment on table public.club_membership_schedule_materializations is 'Explicit manager-authorized idempotent materialization ledger. Imported arrangements remain externally controlled and blocked until separately authorized.';
commit;
