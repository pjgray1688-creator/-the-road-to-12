-- Additive staging and handover evidence for externally managed recurring collections.
-- Staging never creates an arrangement, obligation, payment, mandate, or subscription.

create table if not exists public.club_membership_schedule_imports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  source_name text not null,
  source_fingerprint text not null check (source_fingerprint ~ '^[a-f0-9]{64}$'),
  source_row_count integer not null check (source_row_count > 0),
  status text not null default 'staged' check (status in ('staged','approved','rejected')),
  staged_by uuid not null references auth.users(id) on delete restrict,
  staged_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  approval_note text,
  unique (organisation_id, source_fingerprint),
  unique (id, organisation_id)
);

create table if not exists public.club_membership_schedule_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null,
  organisation_id uuid not null,
  source_row_number integer not null check (source_row_number > 0),
  source_schedule_reference text not null,
  row_fingerprint text not null check (row_fingerprint ~ '^[a-f0-9]{64}$'),
  schedule_data jsonb not null check (jsonb_typeof(schedule_data)='object'),
  validation_issues jsonb not null default '[]'::jsonb check (jsonb_typeof(validation_issues)='array'),
  review_exclusions jsonb not null default '[]'::jsonb check (jsonb_typeof(review_exclusions)='array'),
  created_at timestamptz not null default now(),
  foreign key (import_id, organisation_id) references public.club_membership_schedule_imports(id, organisation_id) on delete restrict,
  unique (import_id, source_row_number),
  unique (import_id, source_schedule_reference),
  unique (organisation_id, source_schedule_reference)
);
create index if not exists club_membership_schedule_imports_org_idx
  on public.club_membership_schedule_imports(organisation_id, staged_at desc);
create index if not exists club_membership_schedule_import_rows_org_idx
  on public.club_membership_schedule_import_rows(organisation_id, import_id);

create table if not exists public.club_membership_collection_handovers (
  organisation_id uuid primary key references public.club_organisations(id) on delete restrict,
  current_scheduling_owner text,
  confirmed_external_cutoff_at timestamptz,
  approved_import_id uuid,
  pending_provider_payments_reviewed_at timestamptz,
  external_cutoff_evidence text,
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  first_collection_verified_at timestamptz,
  first_collection_provider_reference text,
  first_collection_evidence text,
  emergency_suspension_tested_at timestamptz,
  emergency_suspended_at timestamptz,
  updated_at timestamptz not null default now(),
  foreign key (approved_import_id, organisation_id)
    references public.club_membership_schedule_imports(id, organisation_id) on delete restrict,
  check ((approved_by is null) = (approved_at is null))
);

create or replace function public.club_enforce_membership_collection_emergency_suspension()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.collection_status in ('ready','pending') and exists(
    select 1 from public.club_membership_collection_handovers h
    where h.organisation_id=new.organisation_id and h.emergency_suspended_at is not null
  ) then
    new.collection_status:='blocked';
    new.action_required_reason:='emergency_suspension';
  end if;
  return new;
end; $$;
revoke all on function public.club_enforce_membership_collection_emergency_suspension() from public,anon,authenticated;
drop trigger if exists club_membership_collection_emergency_suspension on public.club_membership_billing_arrangements;
create trigger club_membership_collection_emergency_suspension
before insert or update of collection_status,organisation_id on public.club_membership_billing_arrangements
for each row execute function public.club_enforce_membership_collection_emergency_suspension();

-- Submit verified GoCardless due dates ten calendar days early. Ten days
-- provides a conservative buffer for the Bacs three-business-day advance
-- notice rule; the provider still receives the exact requested charge_date.
create or replace function public.club_claim_due_gocardless_collections(p_limit integer default 25,p_worker_id text default null,p_claim_ttl_seconds integer default 900)
returns setof public.club_membership_billing_obligations language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'Billing worker access is not permitted' using errcode='42501'; end if;
  if p_limit<1 or p_limit>100 or nullif(btrim(p_worker_id),'') is null or p_claim_ttl_seconds<60 or p_claim_ttl_seconds>3600 then raise exception 'Invalid collection claim' using errcode='22023'; end if;
  for o in
    select ob.* from public.club_membership_billing_obligations ob
    join public.club_membership_billing_arrangements a on a.id=ob.arrangement_id and a.organisation_id=ob.organisation_id
    join public.club_memberships m on m.id=a.membership_id and m.organisation_id=a.organisation_id
    where a.provider_type='gocardless' and a.payment_method_family='direct_debit' and a.frequency='monthly'
      and a.state='active' and a.provider_authority_state='active' and a.collection_status in ('ready','pending')
      and a.provider_account_key in ('carlton','rotherham') and ob.provider_account_key=a.provider_account_key
      and nullif(a.provider_subscription_reference,'') is not null and m.status='active'
      and ob.provider_payment_reference is null and ob.state in ('upcoming','due','payment_pending')
      and ((ob.next_due_at>now() and ob.next_due_at<=now()+interval '10 days')
        or (ob.collection_claimed_at is not null and ob.collection_claimed_at<now()-make_interval(secs=>p_claim_ttl_seconds)))
      and (ob.collection_claimed_at is null or ob.collection_claimed_at<now()-make_interval(secs=>p_claim_ttl_seconds))
    order by ob.next_due_at,ob.id for update of ob skip locked limit p_limit
  loop
    update public.club_membership_billing_obligations set state='payment_pending',collection_claimed_at=now(),collection_claimed_by=p_worker_id,collection_attempted_at=now(),updated_at=now() where id=o.id returning * into o;
    update public.club_membership_billing_arrangements set collection_status='pending',updated_at=now() where id=o.arrangement_id;
    return next o;
  end loop;
end; $$;

create or replace function public.club_flag_gocardless_charge_date_mismatch(
  p_obligation_id uuid,p_requested_charge_date date,p_provider_charge_date date
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'Collection reconciliation is not permitted' using errcode='42501'; end if;
  if p_requested_charge_date is null or p_provider_charge_date is not distinct from p_requested_charge_date then
    raise exception 'A provider charge date mismatch is required' using errcode='22023';
  end if;
  select * into o from public.club_membership_billing_obligations where id=p_obligation_id and provider_type='gocardless' and provider_payment_reference is not null for update;
  if not found then raise exception 'GoCardless payment is unavailable' using errcode='P0002'; end if;
  update public.club_membership_billing_arrangements set collection_status='action_required',action_required_reason='provider_charge_date_mismatch',updated_at=now()
    where id=o.arrangement_id and organisation_id=o.organisation_id;
  update public.club_membership_billing_obligations set failure_reason='Provider charge date differs from the verified schedule.',updated_at=now() where id=o.id;
  return jsonb_build_object('flagged',true,'obligation_id',o.id);
end; $$;
revoke all on function public.club_claim_due_gocardless_collections(integer,text,integer),
  public.club_flag_gocardless_charge_date_mismatch(uuid,date,date) from public,anon,authenticated;
grant execute on function public.club_claim_due_gocardless_collections(integer,text,integer),
  public.club_flag_gocardless_charge_date_mismatch(uuid,date,date) to service_role;

alter table public.club_membership_schedule_imports enable row level security;
alter table public.club_membership_schedule_import_rows enable row level security;
alter table public.club_membership_collection_handovers enable row level security;
revoke all on table public.club_membership_schedule_imports, public.club_membership_schedule_import_rows,
  public.club_membership_collection_handovers from public, anon, authenticated;
grant select on table public.club_membership_schedule_imports, public.club_membership_schedule_import_rows,
  public.club_membership_collection_handovers to authenticated;
drop policy if exists club_membership_schedule_imports_manager_read on public.club_membership_schedule_imports;
create policy club_membership_schedule_imports_manager_read on public.club_membership_schedule_imports
  for select to authenticated using (public.club_capability_allowed(organisation_id,auth.uid(),'memberships.manage'));
drop policy if exists club_membership_schedule_import_rows_manager_read on public.club_membership_schedule_import_rows;
create policy club_membership_schedule_import_rows_manager_read on public.club_membership_schedule_import_rows
  for select to authenticated using (public.club_capability_allowed(organisation_id,auth.uid(),'memberships.manage'));
drop policy if exists club_membership_collection_handovers_manager_read on public.club_membership_collection_handovers;
create policy club_membership_collection_handovers_manager_read on public.club_membership_collection_handovers
  for select to authenticated using (public.club_capability_allowed(organisation_id,auth.uid(),'memberships.manage'));

create or replace function public.club_stage_membership_schedule_import(
  p_organisation_id uuid, p_source_name text, p_source_fingerprint text, p_rows jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_import public.club_membership_schedule_imports%rowtype; v_row jsonb; v_index integer:=0; v_issues jsonb; v_org public.club_organisations%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership schedule import is not permitted' using errcode='42501';
  end if;
  if p_source_fingerprint !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)<1
    or jsonb_array_length(p_rows)>10000 or nullif(btrim(p_source_name),'') is null then
    raise exception 'Invalid schedule import' using errcode='22023';
  end if;
  select * into v_org from public.club_organisations where id=p_organisation_id and active for share;
  if not found then raise exception 'Organisation is unavailable' using errcode='42501'; end if;
  insert into public.club_membership_schedule_imports(organisation_id,source_name,source_fingerprint,source_row_count,staged_by)
    values(p_organisation_id,left(btrim(p_source_name),200),p_source_fingerprint,jsonb_array_length(p_rows),auth.uid())
    on conflict(organisation_id,source_fingerprint) do nothing returning * into v_import;
  if v_import.id is null then
    select * into v_import from public.club_membership_schedule_imports where organisation_id=p_organisation_id and source_fingerprint=p_source_fingerprint;
    return jsonb_build_object('duplicate',true,'import_id',v_import.id,'status',v_import.status);
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index:=v_index+1;
    if coalesce(v_row->>'organisationId','')<>p_organisation_id::text then raise exception 'Schedule row organisation does not match' using errcode='22023'; end if;
    v_issues:=coalesce(v_row->'validationIssues','[]'::jsonb);
    if jsonb_typeof(v_issues)<>'array' then raise exception 'Invalid schedule validation report' using errcode='22023'; end if;
    insert into public.club_membership_schedule_import_rows(import_id,organisation_id,source_row_number,source_schedule_reference,row_fingerprint,schedule_data,validation_issues,review_exclusions)
    values(v_import.id,p_organisation_id,v_index,left(concat_ws(':',v_row->'schedule'->>'provider',v_row->'schedule'->>'merchantAccount',v_row->'schedule'->>'venue',coalesce(v_row->>'sourceScheduleId','row-'||v_index::text)),200),
      v_row->>'fingerprint',coalesce(v_row->'schedule','{}'::jsonb),v_issues,coalesce(v_row->'reviewExclusions','[]'::jsonb));
  end loop;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_schedule_import_staged','membership_schedule_import',v_import.id,
      jsonb_build_object('fingerprint',p_source_fingerprint,'rows',v_index,'source_name',left(p_source_name,200)));
  return jsonb_build_object('duplicate',false,'import_id',v_import.id,'status',v_import.status,'rows',v_index);
end; $$;

create or replace function public.club_approve_membership_schedule_import(
  p_organisation_id uuid, p_import_id uuid, p_approval_note text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_import public.club_membership_schedule_imports%rowtype; v_count integer; v_invalid integer;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership schedule approval is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_approval_note),'') is null then raise exception 'An approval reason is required' using errcode='22023'; end if;
  select * into v_import from public.club_membership_schedule_imports where id=p_import_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Schedule import is unavailable' using errcode='P0002'; end if;
  select count(*),count(*) filter(where case when jsonb_typeof(validation_issues)='array' then jsonb_array_length(validation_issues)>0 else true end
    or coalesce(schedule_data->>'organisationId','')<>p_organisation_id::text
    or coalesce(schedule_data->>'venue','') not in ('Rotherham','Carlton')
    or coalesce(schedule_data->>'provider','') not in ('gocardless','stripe')
    or coalesce(schedule_data->>'instruction','') not in ('active','cancelled','suspended','frozen')
    or coalesce(schedule_data->>'amountMinor','') !~ '^[1-9][0-9]*$'
    or coalesce(schedule_data->>'currency','') !~ '^[A-Z]{3}$'
    or coalesce(schedule_data->>'cadence','') not in ('weekly','fortnightly','monthly','quarterly','annual')
    or coalesce(schedule_data->>'sourceScheduleId','')=''
    or coalesce(schedule_data->>'memberReference','')=''
    or coalesce(schedule_data->>'payerReference','')=''
    or coalesce(schedule_data->>'membershipReference','')=''
    or coalesce(schedule_data->>'productReference','')=''
    or coalesce(schedule_data->>'merchantAccount','')=''
    or coalesce(schedule_data->>'mandateOrPaymentMethodReference','')=''
    or coalesce(schedule_data->>'collectionAuthorityEvidence','')=''
    or coalesce(schedule_data->>'consentEvidence','')=''
    or coalesce(schedule_data->>'schedulingOwner','')=''
    or coalesce(schedule_data->>'nextVerifiedCollection','') !~ '^\d{4}-\d{2}-\d{2}$'
    or coalesce(schedule_data->>'nextVerifiedCollection','')<=to_char(current_date,'YYYY-MM-DD')
    or (nullif(schedule_data->>'lastSuccessfulPayment','') is not null and schedule_data->>'lastSuccessfulPayment' !~ '^\d{4}-\d{2}-\d{2}$')
    or jsonb_typeof(schedule_data->'pendingProviderPaymentReferences') is distinct from 'array'
    or jsonb_typeof(schedule_data->'outstandingObligationReferences') is distinct from 'array'
    or (schedule_data->>'provider'='gocardless' and coalesce(schedule_data->>'mandateOrPaymentMethodReference','') !~ '^MD')
    or (schedule_data->>'provider'='stripe' and (coalesce(schedule_data->>'mandateOrPaymentMethodReference','') !~ '^cus_'
      or coalesce(schedule_data->>'stripeMigrationOrReauthorisationEvidence','')='')))
    into v_count,v_invalid from public.club_membership_schedule_import_rows where import_id=v_import.id and organisation_id=p_organisation_id;
  if v_import.status<>'staged' or v_count<>v_import.source_row_count or v_invalid>0 then
    raise exception 'Schedule import has unresolved validation issues' using errcode='22023';
  end if;
  update public.club_membership_schedule_imports set status='approved',approved_by=auth.uid(),approved_at=now(),approval_note=left(nullif(btrim(p_approval_note),''),1000)
    where id=v_import.id returning * into v_import;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_schedule_import_approved','membership_schedule_import',v_import.id,
      jsonb_build_object('fingerprint',v_import.source_fingerprint,'rows',v_count));
  return jsonb_build_object('approved',true,'import_id',v_import.id,'rows',v_count);
end; $$;

create or replace function public.club_record_membership_collection_handover(
  p_organisation_id uuid, p_current_scheduling_owner text, p_external_cutoff_at timestamptz,
  p_import_id uuid, p_pending_payments_reviewed boolean, p_cutoff_evidence text,
  p_emergency_suspension_tested boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_import public.club_membership_schedule_imports%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection handover is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_current_scheduling_owner),'') is null or p_external_cutoff_at is null
    or not p_pending_payments_reviewed or not p_emergency_suspension_tested or nullif(btrim(p_cutoff_evidence),'') is null then
    raise exception 'Handover evidence is incomplete' using errcode='22023';
  end if;
  select * into v_import from public.club_membership_schedule_imports where id=p_import_id and organisation_id=p_organisation_id and status='approved' for share;
  if not found then raise exception 'An approved schedule import is required' using errcode='22023'; end if;
  insert into public.club_membership_collection_handovers(organisation_id,current_scheduling_owner,confirmed_external_cutoff_at,
    approved_import_id,pending_provider_payments_reviewed_at,external_cutoff_evidence,approved_by,approved_at,emergency_suspension_tested_at,emergency_suspended_at,updated_at)
  values(p_organisation_id,left(btrim(p_current_scheduling_owner),200),p_external_cutoff_at,p_import_id,now(),left(btrim(p_cutoff_evidence),1000),auth.uid(),now(),now(),null,now())
  on conflict(organisation_id) do update set current_scheduling_owner=excluded.current_scheduling_owner,
    confirmed_external_cutoff_at=excluded.confirmed_external_cutoff_at,approved_import_id=excluded.approved_import_id,
    pending_provider_payments_reviewed_at=excluded.pending_provider_payments_reviewed_at,external_cutoff_evidence=excluded.external_cutoff_evidence,
    approved_by=excluded.approved_by,approved_at=excluded.approved_at,emergency_suspension_tested_at=excluded.emergency_suspension_tested_at,
    updated_at=now();
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_collection_handover_recorded','membership_collection_handover',p_organisation_id,
      jsonb_build_object('import_id',p_import_id,'cutoff_at',p_external_cutoff_at,'current_owner',left(p_current_scheduling_owner,200)));
  return jsonb_build_object('recorded',true,'handover_evidence_complete',true,'activation_changed',false);
end; $$;

create or replace function public.club_suspend_membership_collections(p_organisation_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection suspension is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_reason),'') is null then raise exception 'A suspension reason is required' using errcode='22023'; end if;
  update public.club_membership_collection_handovers set emergency_suspended_at=now(),updated_at=now() where organisation_id=p_organisation_id;
  update public.club_membership_billing_arrangements set collection_status='blocked',action_required_reason='emergency_suspension',updated_at=now()
    where organisation_id=p_organisation_id and provider_type in ('gocardless','stripe') and state='active';
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_collections_emergency_suspended','organisation',p_organisation_id,jsonb_build_object('reason',left(btrim(p_reason),500)));
  return jsonb_build_object('suspended',true);
end; $$;

create or replace function public.club_record_first_membership_collection_verification(
  p_organisation_id uuid,p_import_id uuid,p_provider_payment_reference text,p_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_import public.club_membership_schedule_imports%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'First collection verification is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_provider_payment_reference),'') is null or nullif(btrim(p_evidence),'') is null then
    raise exception 'Provider payment reference and verification evidence are required' using errcode='22023';
  end if;
  select * into v_import from public.club_membership_schedule_imports where id=p_import_id and organisation_id=p_organisation_id and status='approved' for share;
  if not found then raise exception 'An approved schedule import is required' using errcode='22023'; end if;
  update public.club_membership_collection_handovers set first_collection_verified_at=now(),
    first_collection_provider_reference=left(btrim(p_provider_payment_reference),200),first_collection_evidence=left(btrim(p_evidence),1000),updated_at=now()
    where organisation_id=p_organisation_id and approved_import_id=p_import_id;
  if not found then raise exception 'Collection handover evidence is unavailable' using errcode='P0002'; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_first_collection_verified','membership_collection_handover',p_organisation_id,
      jsonb_build_object('import_id',p_import_id,'provider_payment_reference',left(p_provider_payment_reference,200)));
  return jsonb_build_object('verified',true,'activation_changed',false);
end; $$;

revoke all on function public.club_stage_membership_schedule_import(uuid,text,text,jsonb),
  public.club_approve_membership_schedule_import(uuid,uuid,text),
  public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean),
  public.club_suspend_membership_collections(uuid,text),
  public.club_record_first_membership_collection_verification(uuid,uuid,text,text) from public,anon;
grant execute on function public.club_stage_membership_schedule_import(uuid,text,text,jsonb),
  public.club_approve_membership_schedule_import(uuid,uuid,text),
  public.club_record_membership_collection_handover(uuid,text,timestamptz,uuid,boolean,text,boolean),
  public.club_suspend_membership_collections(uuid,text),
  public.club_record_first_membership_collection_verification(uuid,uuid,text,text) to authenticated;

comment on table public.club_membership_schedule_imports is 'Auditable staged legacy billing schedules; approval does not create or activate billing arrangements.';
comment on table public.club_membership_collection_handovers is 'Explicit external scheduler cutoff and operator evidence. This record never changes the global collection feature flag.';
