-- Route newly created Madhouse Direct Debit attempts to the correct venue
-- account. Existing provider arrangements remain unclassified until verified;
-- no existing external mandate is adopted by this migration.

alter table public.club_membership_join_requests
  add column if not exists gocardless_account_key text;
alter table public.club_membership_join_requests
  drop constraint if exists club_membership_join_requests_gocardless_account_check;
alter table public.club_membership_join_requests
  add constraint club_membership_join_requests_gocardless_account_check
  check (gocardless_account_key is null or gocardless_account_key in ('carlton','rotherham'));

alter table public.club_membership_billing_arrangements
  add column if not exists provider_account_key text;
alter table public.club_membership_billing_arrangements
  drop constraint if exists club_membership_billing_arrangements_provider_account_check;
alter table public.club_membership_billing_arrangements
  add constraint club_membership_billing_arrangements_provider_account_check
  check (provider_account_key is null or provider_account_key in ('carlton','rotherham'));
create index if not exists club_gc_account_arrangements_idx
  on public.club_membership_billing_arrangements(organisation_id,provider_account_key,state)
  where provider_type='gocardless';

create or replace function public.club_get_my_join_gocardless_account(p_request_id uuid)
returns text language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; venue_name text; organisation_slug text; account_key text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests
    where id=p_request_id and user_id=auth.uid() for update;
  if not found then raise exception 'Joining request is unavailable' using errcode='42501'; end if;
  select lower(o.slug),l.name into organisation_slug,venue_name
    from public.club_organisations o join public.club_locations l
      on l.organisation_id=o.id and l.id=r.location_id
    where o.id=r.organisation_id and o.active and l.active;
  if organisation_slug<>'madhouse-gym' or venue_name is null then
    raise exception 'A Madhouse venue is required for Direct Debit routing' using errcode='22023';
  end if;
  account_key:=case
    when lower(venue_name) like '%carlton%' then 'carlton'
    when lower(venue_name) like '%rotherham%' then 'rotherham'
    else null end;
  if account_key is null then raise exception 'The joining venue has no configured payment account' using errcode='22023'; end if;
  if r.gocardless_account_key is not null and r.gocardless_account_key<>account_key then
    raise exception 'The joining payment account cannot be changed' using errcode='40001';
  end if;
  update public.club_membership_join_requests set gocardless_account_key=account_key
    where id=r.id and gocardless_account_key is distinct from account_key;
  return account_key;
end; $$;
revoke all on function public.club_get_my_join_gocardless_account(uuid) from public,anon;
grant execute on function public.club_get_my_join_gocardless_account(uuid) to authenticated;

create or replace function public.club_set_gocardless_arrangement_account()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare linked_account text;
begin
  if new.provider_type<>'gocardless' then
    new.provider_account_key:=null;
    return new;
  end if;
  select j.gocardless_account_key into linked_account
    from public.club_membership_join_requests j
    where j.organisation_id=new.organisation_id and j.membership_id=new.membership_id
      and j.gocardless_account_key is not null
    order by j.updated_at desc limit 1;
  if linked_account is not null then
    if new.provider_account_key is not null and new.provider_account_key<>linked_account then
      raise exception 'GoCardless arrangement account does not match its joining venue' using errcode='23514';
    end if;
    new.provider_account_key:=linked_account;
  end if;
  return new;
end; $$;
revoke all on function public.club_set_gocardless_arrangement_account() from public,anon,authenticated;
drop trigger if exists club_set_gocardless_arrangement_account on public.club_membership_billing_arrangements;
create trigger club_set_gocardless_arrangement_account
before insert or update of provider_type,membership_id,organisation_id,provider_account_key
on public.club_membership_billing_arrangements
for each row execute function public.club_set_gocardless_arrangement_account();

alter table public.club_membership_billing_obligations
  add column if not exists provider_account_key text;
alter table public.club_membership_billing_obligations
  drop constraint if exists club_membership_billing_obligations_provider_account_check;
alter table public.club_membership_billing_obligations
  add constraint club_membership_billing_obligations_provider_account_check
  check (provider_account_key is null or provider_account_key in ('carlton','rotherham'));

create or replace function public.club_copy_gocardless_obligation_account()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare account_key text;
begin
  if new.provider_type='gocardless' and new.arrangement_id is not null then
    select a.provider_account_key into account_key
      from public.club_membership_billing_arrangements a
      where a.id=new.arrangement_id and a.organisation_id=new.organisation_id;
    new.provider_account_key:=account_key;
  else
    new.provider_account_key:=null;
  end if;
  return new;
end; $$;
revoke all on function public.club_copy_gocardless_obligation_account() from public,anon,authenticated;
drop trigger if exists club_copy_gocardless_obligation_account on public.club_membership_billing_obligations;
create trigger club_copy_gocardless_obligation_account
before insert or update of provider_type,arrangement_id,organisation_id
on public.club_membership_billing_obligations
for each row execute function public.club_copy_gocardless_obligation_account();
