-- Account-scoped, idempotent GoCardless webhook observations.
-- This migration records provider facts only. It creates no mandates,
-- subscriptions, collection obligations, or payment requests.

create table if not exists public.club_gocardless_account_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  account_key text not null check (account_key in ('carlton','rotherham')),
  provider_event_key text not null,
  resource_type text not null check (resource_type in ('customers','mandates','subscriptions','payments')),
  action text not null,
  resource_id text not null,
  customer_id text,
  mandate_id text,
  subscription_id text,
  provider_status text,
  amount_minor integer check (amount_minor is null or amount_minor >= 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  charge_date date,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (account_key, provider_event_key)
);

create index if not exists club_gocardless_account_events_resource_idx
  on public.club_gocardless_account_events(account_key, resource_type, resource_id, occurred_at desc);

alter table public.club_gocardless_account_events enable row level security;
revoke all on table public.club_gocardless_account_events from public, anon, authenticated;

create or replace function public.club_record_gocardless_account_event(
  p_organisation_id uuid, p_account_key text, p_event_id text, p_resource_type text, p_action text, p_resource_id text,
  p_customer_id text, p_mandate_id text, p_subscription_id text, p_provider_status text,
  p_amount_minor integer, p_currency text, p_charge_date date, p_occurred_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare inserted_id uuid;
begin
  if auth.role()<>'service_role' then raise exception 'Provider event access is not permitted' using errcode='42501'; end if;
  if p_organisation_id is null or p_account_key not in ('carlton','rotherham') or nullif(btrim(p_event_id),'') is null
    or p_resource_type not in ('customers','mandates','subscriptions','payments')
    or nullif(btrim(p_action),'') is null or nullif(btrim(p_resource_id),'') is null or p_occurred_at is null
    or (p_currency is not null and p_currency !~ '^[A-Z]{3}$')
    or (p_amount_minor is not null and p_amount_minor<0) then
    raise exception 'Invalid GoCardless provider event' using errcode='22023';
  end if;
  insert into public.club_gocardless_account_events(
    organisation_id,account_key,provider_event_key,resource_type,action,resource_id,customer_id,mandate_id,
    subscription_id,provider_status,amount_minor,currency,charge_date,occurred_at
  ) values (
    p_organisation_id,p_account_key,p_event_id,p_resource_type,p_action,p_resource_id,
    p_customer_id,p_mandate_id,p_subscription_id,p_provider_status,p_amount_minor,upper(p_currency),p_charge_date,p_occurred_at
  ) on conflict(account_key,provider_event_key) do nothing returning id into inserted_id;
  return jsonb_build_object('recorded',inserted_id is not null,'duplicate',inserted_id is null,'account_key',p_account_key);
end; $$;

revoke all on function public.club_record_gocardless_account_event(uuid,text,text,text,text,text,text,text,text,text,integer,text,date,timestamptz) from public,anon,authenticated;
grant execute on function public.club_record_gocardless_account_event(uuid,text,text,text,text,text,text,text,text,text,integer,text,date,timestamptz) to service_role;
