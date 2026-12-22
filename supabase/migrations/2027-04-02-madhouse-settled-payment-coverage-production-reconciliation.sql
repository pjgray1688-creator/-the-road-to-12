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
commit;
