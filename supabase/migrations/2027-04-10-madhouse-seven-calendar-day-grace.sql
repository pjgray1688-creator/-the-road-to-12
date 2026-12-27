-- Reconcile the reviewed Madhouse seven-calendar-day grace policy with the
-- repository. This does not create obligations or enable provider collection.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if to_regclass('public.club_organisations') is null
    or to_regprocedure('public.club_add_billing_working_days(uuid,timestamptz,integer)') is null
    or to_regprocedure('public.club_membership_grace_expires_at(uuid,text,timestamptz)') is null
    or not exists(select 1 from public.club_organisations where slug='madhouse-gym') then
    raise exception 'Membership grace prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_membership_grace_expires_at(uuid,text,timestamptz)'::regprocedure) into definition;
  if position('club_add_billing_working_days' in definition)=0
    and position('interval ''7 days''' in definition)=0 then
    raise exception 'Installed grace function differs from the reviewed baseline; inspect its definition before applying this migration';
  end if;
end;
$preflight$;

create or replace function public.club_membership_grace_expires_at(
  p_organisation_id uuid,
  p_method text,
  p_failure_at timestamptz
)
returns timestamptz
language sql stable security definer set search_path=pg_catalog,public
as $$
  select case
    when exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym')
      then p_failure_at+interval '7 days'
    when p_method='cash' then p_failure_at+interval '7 days'
    else public.club_add_billing_working_days(p_organisation_id,p_failure_at,3)
  end;
$$;

do $postflight$
declare madhouse_id uuid; baseline timestamptz:=timestamptz '2026-12-27 12:00:00+00'; method_name text;
begin
  select id into strict madhouse_id from public.club_organisations where slug='madhouse-gym';
  foreach method_name in array array['recurring_card','direct_debit','cash'] loop
    if public.club_membership_grace_expires_at(madhouse_id,method_name,baseline) is distinct from baseline+interval '7 days' then
      raise exception 'Seven-day Madhouse grace postflight failed for method %',method_name;
    end if;
  end loop;
  if has_function_privilege('anon','public.club_membership_grace_expires_at(uuid,text,timestamptz)','execute') then
    raise exception 'Public grace function execution must remain revoked';
  end if;
end;
$postflight$;

commit;
