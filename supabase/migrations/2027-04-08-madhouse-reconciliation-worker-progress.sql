-- Forward-only reconciliation worker state. Production provider/account rows
-- are isolated so a slow account cannot starve the others.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
create table if not exists public.club_madhouse_reconciliation_worker_state (
  organisation_id uuid not null,
  provider_type text not null check (provider_type in ('stripe','gocardless')),
  provider_account_key text not null,
  page_cursor text,
  initial_scan_complete boolean not null default false,
  lease_token uuid,
  lease_until timestamptz,
  last_page_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (organisation_id,provider_type,provider_account_key)
);
alter table public.club_madhouse_reconciliation_worker_state enable row level security;
revoke all on public.club_madhouse_reconciliation_worker_state from public,anon,authenticated;
grant select,insert,update,delete on public.club_madhouse_reconciliation_worker_state to service_role;

create or replace function public.club_claim_madhouse_reconciliation_page(p_provider text,p_account text,p_token uuid)
returns table(acquired boolean,page_cursor text,initial_scan_complete boolean)
language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Reconciliation worker state is service-only' using errcode='42501'; end if;
  if (p_provider='stripe' and p_account not in ('madhouse_franchise','madhouse_products_services'))
     or (p_provider='gocardless' and p_account not in ('rotherham','carlton'))
     or p_provider not in ('stripe','gocardless') then raise exception 'Invalid provider account'; end if;
  insert into public.club_madhouse_reconciliation_worker_state(organisation_id,provider_type,provider_account_key)
  values(org_id,p_provider,p_account) on conflict do nothing;
  return query update public.club_madhouse_reconciliation_worker_state s
    set lease_token=p_token,lease_until=now()+interval '4 minutes',updated_at=now()
    where s.organisation_id=org_id and s.provider_type=p_provider and s.provider_account_key=p_account
      and (s.lease_until is null or s.lease_until<now())
    returning true,s.page_cursor,s.initial_scan_complete;
  if not found then return query select false,null::text,false; end if;
end $$;
alter function public.club_claim_madhouse_reconciliation_page(text,text,uuid) owner to postgres;
revoke all on function public.club_claim_madhouse_reconciliation_page(text,text,uuid) from public,anon,authenticated;
grant execute on function public.club_claim_madhouse_reconciliation_page(text,text,uuid) to service_role;

create or replace function public.club_finish_madhouse_reconciliation_page(p_provider text,p_account text,p_token uuid,p_next_cursor text,p_page_complete boolean)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Reconciliation worker state is service-only' using errcode='42501'; end if;
  update public.club_madhouse_reconciliation_worker_state set
    page_cursor=case when p_page_complete then null else p_next_cursor end,
    initial_scan_complete=initial_scan_complete or p_page_complete,
    lease_token=null,lease_until=null,last_page_at=now(),updated_at=now()
  where organisation_id=org_id and provider_type=p_provider and provider_account_key=p_account and lease_token=p_token;
  return found;
end $$;
alter function public.club_finish_madhouse_reconciliation_page(text,text,uuid,text,boolean) owner to postgres;
revoke all on function public.club_finish_madhouse_reconciliation_page(text,text,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.club_finish_madhouse_reconciliation_page(text,text,uuid,text,boolean) to service_role;

-- Preserve provider charge dates as immutable evidence while permitting only
-- the system allocator's already-verified ±10 day billing-boundary tolerance.
-- Manual allocations keep the original exact-date requirement.
do $gocardless_charge_date_patch$
declare d text; n text; r text;
begin
  select pg_get_functiondef('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure) into d;
  n:='or tx.charge_date is distinct from (p_coverage_start_at at time zone ''Europe/London'')::date then';
  r:='or (not system_actor and tx.charge_date is distinct from (p_coverage_start_at at time zone ''Europe/London'')::date)'||E'\n'
    ||'       or (system_actor and tx.charge_date is distinct from nullif(p_provider_evidence->>''charge_date'','''')::date)'||E'\n'
    ||'       or (system_actor and abs((p_coverage_start_at at time zone ''Europe/London'')::date-tx.charge_date)>10) then';
  if position(n in d)>0 then d:=replace(d,n,r); execute d;
  elsif position('not system_actor and tx.charge_date is distinct from' in d)>0
    and position('system_actor and tx.charge_date is distinct from nullif(p_provider_evidence' in d)>0 then null;
  else raise exception 'Allocator charge-date rule changed; refusing unsafe reconciliation';
  end if;
end $gocardless_charge_date_patch$;

-- System audit rows may omit a human actor; human rows must always keep one.
alter table public.club_audit_events alter column actor_user_id drop not null;
do $audit_actor_guard$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.club_audit_events'::regclass and conname='club_audit_events_system_actor_guard') then
    alter table public.club_audit_events add constraint club_audit_events_system_actor_guard
      check(actor_user_id is not null or actor_role='system') not valid;
  end if;
end $audit_actor_guard$;

-- Indexes already present in production; IF NOT EXISTS makes this safe there
-- and creates them in clean environments. Partial predicates match allocator
-- duplicate and coverage lookups.
create index if not exists club_import_rows_org_membership_idx on public.club_member_import_rows(organisation_id,imported_membership_id);
create index if not exists club_import_rows_org_customer_idx on public.club_member_import_rows(organisation_id,imported_customer_id);
create index if not exists club_import_rows_org_matched_user_idx on public.club_member_import_rows(organisation_id,matched_user_id);
create index if not exists club_provider_transactions_customer_amount_idx on public.club_provider_financial_transactions(organisation_id,customer_id,amount_minor);
create index if not exists club_provider_transactions_successful_amount_idx on public.club_provider_financial_transactions(organisation_id,amount_minor,provider_status) where not coalesce(r12_duplicate,false);
create index if not exists club_provider_identity_customer_idx on public.club_provider_customer_identity_links(organisation_id,customer_id,provider_type,provider_account_key);
create index if not exists club_legacy_allocations_membership_coverage_idx on public.club_membership_legacy_payment_allocations(organisation_id,membership_id,coverage_start_at,coverage_end_at) where reversed_at is null;
create index if not exists club_billing_obligations_membership_coverage_idx on public.club_membership_billing_obligations(organisation_id,membership_id,coverage_start_at,coverage_end_at) where state='paid';
commit;
