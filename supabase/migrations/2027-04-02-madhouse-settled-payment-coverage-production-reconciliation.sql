-- Production already contains the guarded settled-payment coverage helper in
-- a modified form. Verify that exact function body and leave it untouched.
-- This forward reconciliation deliberately does not replay the 2027-03-30
-- migration or claim its published checksum describes the installed function.
begin;
do $reconcile$
declare
  installed_prosrc_md5 text;
begin
  select md5(p.prosrc) into installed_prosrc_md5
    from pg_proc p
   where p.oid='public.club_apply_paid_membership_obligation_coverage(uuid)'::regprocedure;
  if installed_prosrc_md5 is distinct from '1349b9bfdce3e61842d25c0df72156b4' then
    raise exception 'Installed paid-coverage function is not the reviewed Production implementation; stop for review';
  end if;
  if exists(select 1 from public.r12_schema_migrations
      where migration_name='supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql') then
    raise exception 'The 2027-03-30 migration name is already present; verify its ledger entry manually';
  end if;
end;
$reconcile$;

-- The payment trigger fires for both obligations and payment rows. Use JSON
-- field access so the obligation-only reversal fields are never resolved on a
-- payment row (which has no provider_type/provider_status columns).
create or replace function public.club_apply_paid_membership_obligation_coverage_trigger()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  row_json jsonb:=to_jsonb(new);
  obligation_id uuid;
begin
  if tg_table_name='club_membership_billing_payments' then
    obligation_id:=(row_json->>'obligation_id')::uuid;
  else
    obligation_id:=(row_json->>'id')::uuid;
  end if;
  perform public.club_apply_paid_membership_obligation_coverage(obligation_id);
  if tg_table_name='club_membership_billing_obligations'
     and row_json->>'provider_type'='gocardless'
     and row_json->>'provider_status'='charged_back' then
    insert into public.club_membership_payment_access_suspensions(organisation_id,membership_id,user_id,obligation_id,reason)
      values((row_json->>'organisation_id')::uuid,(row_json->>'membership_id')::uuid,(row_json->>'user_id')::uuid,
        (row_json->>'id')::uuid,'payment_reversed')
      on conflict(obligation_id) do update set active=true,cleared_at=null,reason=excluded.reason;
  end if;
  return new;
end;
$$;
alter function public.club_apply_paid_membership_obligation_coverage_trigger() owner to postgres;
revoke all on function public.club_apply_paid_membership_obligation_coverage_trigger() from public,anon,authenticated,service_role;

-- A late cash receipt is evidence for its scheduled period. Recording it today
-- must not move an established monthly anchor to today's day-of-month.
create or replace function public.club_initialise_membership_anniversary()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.frequency='monthly' and new.schedule_source='first_successful_payment'
     and new.anniversary_established_at is null and new.last_successful_payment_at is not null
     and new.payment_method_family<>'cash' then
    new.anniversary_established_at:=new.last_successful_payment_at;
    new.billing_anchor_day:=extract(day from new.last_successful_payment_at at time zone 'UTC')::integer;
  end if;
  return new;
end;
$$;
alter function public.club_initialise_membership_anniversary() owner to postgres;
revoke all on function public.club_initialise_membership_anniversary() from public,anon,authenticated,service_role;

create or replace function public.club_establish_membership_anniversary()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  arrangement public.club_membership_billing_arrangements%rowtype;
  obligation public.club_membership_billing_obligations%rowtype;
begin
  select * into obligation from public.club_membership_billing_obligations where id=new.obligation_id;
  select * into arrangement from public.club_membership_billing_arrangements where id=obligation.arrangement_id for update;
  if arrangement.frequency='monthly' and arrangement.schedule_source='first_successful_payment'
     and arrangement.anniversary_established_at is null then
    if arrangement.payment_method_family='cash' then return new; end if;
    update public.club_membership_billing_arrangements
       set anniversary_established_at=new.occurred_at,
           billing_anchor_day=extract(day from new.occurred_at at time zone 'UTC')::integer,
           updated_at=now()
     where id=arrangement.id and organisation_id=arrangement.organisation_id;
    update public.club_memberships set starts_at=new.occurred_at
     where id=arrangement.membership_id and organisation_id=arrangement.organisation_id and source<>'legacy_import';
  end if;
  return new;
end;
$$;
alter function public.club_establish_membership_anniversary() owner to postgres;
revoke all on function public.club_establish_membership_anniversary() from public,anon,authenticated,service_role;
commit;
