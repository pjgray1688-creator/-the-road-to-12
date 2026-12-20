-- Temporarily close new customer class reservations for Madhouse while keeping
-- timetable reads, existing booking updates, cancellations, and other tenants
-- operational. The guard is attached to booking inserts so authenticated RPCs
-- and elevated server paths cannot bypass the customer-facing gate.
begin;

do $$
begin
  if to_regclass('public.club_organisations') is null then
    raise exception 'Missing required relation public.club_organisations';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_organisations' and column_name='id'
  ) then
    raise exception 'Missing required column public.club_organisations.id';
  end if;
  if not exists (select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid) then
    raise exception 'Madhouse organisation fa44592a-1593-4ad3-a621-63a4a4bcbceb is not present';
  end if;
  if to_regclass('public.club_class_bookings') is null then
    raise exception 'Missing required relation public.club_class_bookings';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='club_class_bookings' and column_name='organisation_id'
  ) then
    raise exception 'Missing required column public.club_class_bookings.organisation_id';
  end if;
end $$;

create table if not exists public.club_customer_class_booking_controls (
  organisation_id uuid primary key references public.club_organisations(id) on delete cascade,
  customer_booking_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.club_customer_class_booking_controls enable row level security;
revoke all on public.club_customer_class_booking_controls from public, anon, authenticated;

-- Only Madhouse receives a control row. Other organisations (including future
-- tenants) retain their current enabled behaviour through the helper default.
insert into public.club_customer_class_booking_controls(organisation_id,customer_booking_enabled)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,false)
on conflict(organisation_id) do update
set customer_booking_enabled=false,updated_at=now(),updated_by=null;

create or replace function public.club_customer_class_booking_is_enabled(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path=pg_catalog,public
as $$
  select coalesce((
    select customer_booking_enabled
    from public.club_customer_class_booking_controls
    where organisation_id=p_organisation_id
  ),true)
$$;
revoke all on function public.club_customer_class_booking_is_enabled(uuid) from public,anon,authenticated;

create or replace function public.club_enforce_customer_class_booking_gate()
returns trigger
language plpgsql
security definer
set search_path=pg_catalog,public
as $$
begin
  if not public.club_customer_class_booking_is_enabled(new.organisation_id) then
    raise exception 'Class booking coming soon.' using errcode='55000';
  end if;
  return new;
end;
$$;
revoke all on function public.club_enforce_customer_class_booking_gate() from public,anon,authenticated;

drop trigger if exists club_customer_class_booking_gate on public.club_class_bookings;
create trigger club_customer_class_booking_gate
before insert on public.club_class_bookings
for each row execute function public.club_enforce_customer_class_booking_gate();

do $$
declare madhouse_enabled boolean; trigger_count integer;
begin
  select customer_booking_enabled into madhouse_enabled
  from public.club_customer_class_booking_controls
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid;
  if madhouse_enabled is distinct from false then
    raise exception 'Madhouse customer class bookings were not disabled';
  end if;
  select count(*) into trigger_count
  from pg_trigger t
  where t.tgrelid='public.club_class_bookings'::regclass
    and t.tgname='club_customer_class_booking_gate'
    and not t.tgisinternal and t.tgenabled in ('O','A');
  if trigger_count<>1 then raise exception 'Customer class booking insert guard is missing or disabled'; end if;
  if has_table_privilege('authenticated','public.club_customer_class_booking_controls','select')
    or has_table_privilege('authenticated','public.club_customer_class_booking_controls','update') then
    raise exception 'Authenticated users can access the class booking control table';
  end if;
  if has_function_privilege('anon','public.club_customer_class_booking_is_enabled(uuid)','execute')
    or has_function_privilege('authenticated','public.club_customer_class_booking_is_enabled(uuid)','execute') then
    raise exception 'Client roles can call the internal class booking control function';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.club_customer_class_booking_controls'::regclass) then
    raise exception 'Class booking control table RLS is not enabled';
  end if;
end $$;

commit;
