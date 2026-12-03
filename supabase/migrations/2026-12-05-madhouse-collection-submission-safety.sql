-- Reinforce recurring collection boundaries after the schedule handover
-- migration. Imported/external schedules stay non-actionable; native R12
-- collection claims recheck suspension immediately before provider submit.
begin;

-- A corrected export is a new immutable import. Keep per-import duplicate
-- protection while allowing the same source schedule identity in a later
-- fingerprinted revision.
alter table public.club_membership_schedule_import_rows
  drop constraint if exists club_membership_schedule_import_rows_organisation_id_source_schedule_reference_key;

-- Imports with pending payments, outstanding obligations, or non-active
-- collection instructions are review exclusions, not approval-ready rows.
do $approval_guard$
declare
  fn oid:=to_regprocedure('public.club_approve_membership_schedule_import(uuid,uuid,text)');
  definition text;
  patched text;
begin
  if fn is null then raise exception 'Membership schedule approval RPC is missing'; end if;
  definition:=pg_get_functiondef(fn);
  if position('jsonb_array_length(review_exclusions)>0' in definition)>0 then return; end if;
  patched:=replace(definition,
    'or coalesce(schedule_data->>''organisationId'','''')<>p_organisation_id::text',
    'or jsonb_array_length(review_exclusions)>0 or coalesce(schedule_data->>''organisationId'','''')<>p_organisation_id::text');
  if patched=definition then raise exception 'Could not add schedule review-exclusion approval guard'; end if;
  execute patched;
  if position('jsonb_array_length(review_exclusions)>0' in pg_get_functiondef(fn))=0 then
    raise exception 'Schedule review-exclusion approval guard postflight failed';
  end if;
end;
$approval_guard$;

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
      and a.collection_control='r12' and a.state='active' and a.provider_authority_state='active'
      and a.collection_status in ('ready','pending') and a.provider_account_key in ('carlton','rotherham')
      and ob.provider_account_key=a.provider_account_key and nullif(a.provider_subscription_reference,'') is not null
      and m.status='active' and ob.provider_payment_reference is null
      and ob.state in ('upcoming','due','payment_pending')
      and ((ob.next_due_at>now() and ob.next_due_at<=now()+interval '10 days')
        or (ob.collection_claimed_at is not null and ob.collection_claimed_at<now()-make_interval(secs=>p_claim_ttl_seconds)))
      and (ob.collection_claimed_at is null or ob.collection_claimed_at<now()-make_interval(secs=>p_claim_ttl_seconds))
      and not exists(select 1 from public.club_membership_collection_handovers h
        where h.organisation_id=a.organisation_id and h.emergency_suspended_at is not null)
    order by ob.next_due_at,ob.id for update of ob skip locked limit p_limit
  loop
    update public.club_membership_billing_obligations set state='payment_pending',collection_claimed_at=now(),collection_claimed_by=p_worker_id,collection_attempted_at=now(),updated_at=now() where id=o.id returning * into o;
    update public.club_membership_billing_arrangements set collection_status='pending',updated_at=now() where id=o.arrangement_id;
    return next o;
  end loop;
end; $$;

create or replace function public.club_authorize_gocardless_collection_submission(p_obligation_id uuid,p_worker_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare o public.club_membership_billing_obligations%rowtype;
begin
  if auth.role()<>'service_role' then raise exception 'Billing worker access is not permitted' using errcode='42501'; end if;
  select * into o from public.club_membership_billing_obligations
    where id=p_obligation_id and collection_claimed_by=p_worker_id and provider_payment_reference is null
      and state='payment_pending' for update;
  if not found then return jsonb_build_object('authorized',false,'reason','claim_unavailable'); end if;
  if not exists (
    select 1 from public.club_membership_billing_arrangements a
    join public.club_memberships m on m.id=a.membership_id and m.organisation_id=a.organisation_id
    where a.id=o.arrangement_id and a.organisation_id=o.organisation_id
      and a.provider_type='gocardless' and a.collection_control='r12'
      and a.state='active' and a.provider_authority_state='active' and a.collection_status='pending'
      and m.status='active'
      and not exists(select 1 from public.club_membership_collection_handovers h
        where h.organisation_id=a.organisation_id and h.emergency_suspended_at is not null)
  ) then return jsonb_build_object('authorized',false,'reason','arrangement_or_collection_suspended'); end if;
  return jsonb_build_object('authorized',true);
end; $$;

-- Release unsubmitted GoCardless claims on suspension. A provider payment
-- reference is the durable boundary: once present, reconciliation owns it.
create or replace function public.club_suspend_membership_collections(p_organisation_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare released_count integer;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Collection suspension is not permitted' using errcode='42501';
  end if;
  if nullif(btrim(p_reason),'') is null then raise exception 'A suspension reason is required' using errcode='22023'; end if;
  update public.club_membership_collection_handovers set emergency_suspended_at=now(),updated_at=now() where organisation_id=p_organisation_id;
  update public.club_membership_billing_arrangements set collection_status='blocked',action_required_reason='emergency_suspension',updated_at=now()
    where organisation_id=p_organisation_id and provider_type in ('gocardless','stripe') and state='active';
  update public.club_membership_billing_obligations ob
    set state=case when ob.next_due_at>now() then 'upcoming' else 'due' end,
        collection_claimed_at=null,collection_claimed_by=null,updated_at=now()
    from public.club_membership_billing_arrangements a
    where a.id=ob.arrangement_id and a.organisation_id=ob.organisation_id and a.organisation_id=p_organisation_id
      and a.provider_type='gocardless' and ob.provider_payment_reference is null
      and ob.collection_claimed_by is not null and ob.state='payment_pending';
  get diagnostics released_count=row_count;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_collections_emergency_suspended','organisation',p_organisation_id,
      jsonb_build_object('reason',left(btrim(p_reason),500),'unsubmitted_gocardless_claims_released',released_count));
  return jsonb_build_object('suspended',true,'unsubmitted_claims_released',released_count);
end; $$;

revoke all on function public.club_claim_due_gocardless_collections(integer,text,integer),
  public.club_authorize_gocardless_collection_submission(uuid,text),
  public.club_suspend_membership_collections(uuid,text) from public,anon,authenticated;
grant execute on function public.club_claim_due_gocardless_collections(integer,text,integer),
  public.club_authorize_gocardless_collection_submission(uuid,text) to service_role;
grant execute on function public.club_suspend_membership_collections(uuid,text) to authenticated;

commit;
