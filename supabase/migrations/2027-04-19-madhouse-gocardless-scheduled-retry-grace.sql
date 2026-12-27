-- Apply verified GoCardless resubmission dates to Madhouse grace only.
begin;
set local lock_timeout='5s';

alter table public.club_membership_billing_obligations
  add column if not exists provider_retry_until timestamptz;

create table if not exists public.club_madhouse_gocardless_retry_evidence (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  obligation_id uuid not null,
  provider_event_key text not null,
  provider_account_key text not null check(provider_account_key in ('rotherham','carlton')),
  provider_payment_reference text not null,
  provider_mandate_reference text not null,
  scheduled_charge_date date not null,
  retry_number smallint not null check(retry_number in (1,2)),
  settlement_deadline timestamptz not null,
  observed_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique(provider_account_key,provider_event_key),
  unique(obligation_id,retry_number),
  unique(obligation_id,scheduled_charge_date),
  foreign key(obligation_id,organisation_id) references public.club_membership_billing_obligations(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_gocardless_retry_evidence enable row level security;
revoke all on public.club_madhouse_gocardless_retry_evidence from public,anon,authenticated;
grant select,insert on public.club_madhouse_gocardless_retry_evidence to service_role;

-- Keep the already-applied projection and scheduled evaluator authoritative.
do $projection_patch$
declare d text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into d;
  needle:='greatest(o.grace_expires_at,coalesce((select max(extension.new_grace_expires_at)';
  replacement:='greatest(o.grace_expires_at,coalesce(o.provider_retry_until,o.grace_expires_at),coalesce((select max(extension.new_grace_expires_at)';
  if position(replacement in d)=0 then
    if position(needle in d)=0 then raise exception 'Projection grace expression changed'; end if;
    d:=replace(d,needle,replacement);
  end if;
  needle:='greatest(current.grace_expires_at,coalesce((select max(extension.new_grace_expires_at)';
  replacement:='greatest(current.grace_expires_at,coalesce(current.provider_retry_until,current.grace_expires_at),coalesce((select max(extension.new_grace_expires_at)';
  if position(replacement in d)=0 then
    if position(needle in d)=0 then raise exception 'Projection obligation grace expression changed'; end if;
    d:=replace(d,needle,replacement);
  end if;
  execute d;
end;
$projection_patch$;

do $evaluator_patch$
declare d text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into d;
  needle:=$q$where extension.organisation_id=org_id and extension.obligation_id=o.id and closure.extension_id is null;$q$;
  replacement:=needle||' extension_expiry:=greatest(coalesce(extension_expiry,base_expiry),coalesce(o.provider_retry_until,base_expiry));';
  if position(replacement in d)=0 then
    if position(needle in d)=0 then raise exception 'Grace evaluator extension lookup changed'; end if;
    d:=replace(d,needle,replacement);
  end if;
  execute d;
end;
$evaluator_patch$;

create or replace function public.club_record_madhouse_gocardless_retry_schedule(
  p_provider_event_key text,p_payment_reference text,p_account_key text,p_mandate_reference text,p_scheduled_charge_date date
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; tx public.club_provider_financial_transactions%rowtype; candidate record;
  candidate_count integer; prior_paid boolean; retry_number integer; deadline timestamptz; person record;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_account_key not in ('rotherham','carlton') or p_provider_event_key !~ '^EV[A-Za-z0-9]+$'
    or p_payment_reference !~ '^PM[A-Za-z0-9]+$' or p_mandate_reference !~ '^MD[A-Za-z0-9_-]+$'
    or p_scheduled_charge_date is null then raise exception 'Verified retry evidence is invalid' using errcode='22023'; end if;
  select id into strict org_id from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym';
  -- Materialize the already-evidenced current obligation in the same transaction.
  perform public.club_evaluate_madhouse_recurring_grace(now());
  select * into tx from public.club_provider_financial_transactions where organisation_id=org_id and provider_type='gocardless'
    and provider_account_key=p_account_key and provider_transaction_reference=p_payment_reference
    and provider_mandate_reference=p_mandate_reference and provider_status in ('retry_scheduled','submitted','confirmed')
    and not coalesce(r12_duplicate,false) order by provider_status_updated_at desc nulls last,id desc limit 1 for update;
  if not found then return jsonb_build_object('recorded',false,'reason','provider_transaction_not_verified'); end if;
  select count(distinct obligation.id) into candidate_count
  from public.club_membership_billing_obligations obligation
  join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=org_id and membership.status='active'
  join public.club_products product on product.id=membership.product_id and product.organisation_id=org_id
  where obligation.organisation_id=org_id and obligation.state not in ('paid','recovered','cancelled','waived')
    and obligation.provider_type='gocardless' and obligation.frequency='monthly' and obligation.next_due_at<=now()+interval '7 days'
    and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
    and (obligation.provider_payment_reference=p_payment_reference or obligation.membership_id=tx.membership_id
      or (obligation.customer_id=tx.customer_id and exists(select 1 from public.club_madhouse_legacy_due_evidence(now()) evidence
        where evidence.membership_id=obligation.membership_id and evidence.provider_transaction_reference=p_payment_reference
          and evidence.provider_account_key=p_account_key and evidence.provider_count=1 and evidence.candidate_count=1)))
    and (obligation.arrangement_id is null or exists(select 1 from public.club_membership_billing_arrangements arrangement
      where arrangement.id=obligation.arrangement_id and arrangement.organisation_id=org_id and arrangement.state='active'
        and arrangement.provider_type='gocardless' and arrangement.provider_subscription_reference=p_mandate_reference
        and arrangement.provider_account_key=p_account_key));
  if candidate_count<>1 then return jsonb_build_object('recorded',false,'reason','ambiguous_or_missing_obligation'); end if;
  select obligation.id,obligation.membership_id,obligation.arrangement_id,obligation.next_due_at
    into strict candidate from public.club_membership_billing_obligations obligation
  join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=org_id and membership.status='active'
  join public.club_products product on product.id=membership.product_id and product.organisation_id=org_id
  where obligation.organisation_id=org_id and obligation.state not in ('paid','recovered','cancelled','waived')
    and obligation.provider_type='gocardless' and obligation.frequency='monthly' and obligation.next_due_at<=now()+interval '7 days'
    and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
    and (obligation.provider_payment_reference=p_payment_reference or obligation.membership_id=tx.membership_id
      or (obligation.customer_id=tx.customer_id and exists(select 1 from public.club_madhouse_legacy_due_evidence(now()) evidence
        where evidence.membership_id=obligation.membership_id and evidence.provider_transaction_reference=p_payment_reference
          and evidence.provider_account_key=p_account_key and evidence.provider_count=1 and evidence.candidate_count=1)))
    and (obligation.arrangement_id is null or exists(select 1 from public.club_membership_billing_arrangements arrangement
      where arrangement.id=obligation.arrangement_id and arrangement.organisation_id=org_id and arrangement.state='active'
        and arrangement.provider_type='gocardless' and arrangement.provider_subscription_reference=p_mandate_reference
        and arrangement.provider_account_key=p_account_key));
  prior_paid:=public.club_madhouse_has_verified_previous_period_payment(org_id,candidate.membership_id,candidate.arrangement_id,candidate.next_due_at);
  if not prior_paid then return jsonb_build_object('recorded',false,'reason','previous_period_not_verified'); end if;
  if p_scheduled_charge_date<current_date or p_scheduled_charge_date>candidate.next_due_at::date+30 then return jsonb_build_object('recorded',false,'reason','retry_date_out_of_bounds'); end if;
  if exists(select 1 from public.club_madhouse_gocardless_retry_evidence where provider_account_key=p_account_key and provider_event_key=p_provider_event_key) then return jsonb_build_object('recorded',true,'duplicate',true); end if;
  if exists(select 1 from public.club_madhouse_gocardless_retry_evidence where obligation_id=candidate.id and scheduled_charge_date=p_scheduled_charge_date) then return jsonb_build_object('recorded',true,'duplicate',true); end if;
  select count(*)+1 into retry_number from public.club_madhouse_gocardless_retry_evidence where obligation_id=candidate.id;
  if retry_number>2 then return jsonb_build_object('recorded',false,'reason','retry_limit_reached'); end if;
  deadline:=(p_scheduled_charge_date+5)::timestamp at time zone 'Europe/London';
  insert into public.club_madhouse_gocardless_retry_evidence(organisation_id,obligation_id,provider_event_key,provider_account_key,provider_payment_reference,
    provider_mandate_reference,scheduled_charge_date,retry_number,settlement_deadline)
  values(org_id,candidate.id,p_provider_event_key,p_account_key,p_payment_reference,p_mandate_reference,p_scheduled_charge_date,retry_number,deadline);
  update public.club_membership_billing_obligations set provider_retry_until=greatest(coalesce(provider_retry_until,deadline),deadline),provider_retry_expected=true,updated_at=now()
    where id=candidate.id and organisation_id=org_id;
  for person in select distinct customer.id from public.club_membership_holders holder join public.club_customers customer
      on customer.organisation_id=org_id and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
      where holder.organisation_id=org_id and holder.membership_id=candidate.membership_id loop
    perform public.club_refresh_customer_access_projection(org_id,person.id);
  end loop;
  return jsonb_build_object('recorded',true,'retry_number',retry_number,'access_until',deadline);
end $$;
alter function public.club_record_madhouse_gocardless_retry_schedule(text,text,text,text,date) owner to postgres;
revoke all on function public.club_record_madhouse_gocardless_retry_schedule(text,text,text,text,date) from public,anon,authenticated;
grant execute on function public.club_record_madhouse_gocardless_retry_schedule(text,text,text,text,date) to service_role;

create or replace function public.club_revoke_madhouse_gocardless_retry_grace(p_account_key text,p_mandate_reference text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid; updated_count integer; person record;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_account_key not in ('rotherham','carlton') or p_mandate_reference !~ '^MD[A-Za-z0-9_-]+$' then
    raise exception 'GoCardless mandate revocation evidence is invalid' using errcode='22023'; end if;
  select id into strict org_id from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym';
  update public.club_madhouse_gocardless_retry_evidence evidence set revoked_at=coalesce(revoked_at,now())
    where evidence.organisation_id=org_id and evidence.provider_account_key=p_account_key
      and evidence.provider_mandate_reference=p_mandate_reference and evidence.revoked_at is null;
  update public.club_membership_billing_obligations obligation
    set provider_retry_until=(select max(evidence.settlement_deadline) from public.club_madhouse_gocardless_retry_evidence evidence
          where evidence.organisation_id=org_id and evidence.obligation_id=obligation.id and evidence.revoked_at is null),
        provider_retry_expected=exists(select 1 from public.club_madhouse_gocardless_retry_evidence evidence
          where evidence.organisation_id=org_id and evidence.obligation_id=obligation.id and evidence.revoked_at is null),
        updated_at=now()
    where obligation.organisation_id=org_id and obligation.provider_retry_until is not null
      and (exists(select 1 from public.club_madhouse_gocardless_retry_evidence evidence
          where evidence.organisation_id=org_id and evidence.obligation_id=obligation.id
            and evidence.provider_account_key=p_account_key and evidence.provider_mandate_reference=p_mandate_reference)
        or exists(select 1 from public.club_membership_billing_arrangements arrangement
          where arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
            and arrangement.provider_type='gocardless' and arrangement.provider_account_key=p_account_key
            and arrangement.provider_subscription_reference=p_mandate_reference));
  get diagnostics updated_count=ROW_COUNT;
  for person in select distinct customer.id from public.club_membership_holders holder join public.club_customers customer
      on customer.organisation_id=org_id and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
      join public.club_membership_billing_obligations obligation on obligation.membership_id=holder.membership_id and obligation.organisation_id=holder.organisation_id
      where holder.organisation_id=org_id and (exists(select 1 from public.club_madhouse_gocardless_retry_evidence evidence
          where evidence.organisation_id=org_id and evidence.obligation_id=obligation.id
            and evidence.provider_account_key=p_account_key and evidence.provider_mandate_reference=p_mandate_reference)
        or exists(select 1 from public.club_membership_billing_arrangements arrangement
          where arrangement.id=obligation.arrangement_id and arrangement.organisation_id=obligation.organisation_id
            and arrangement.provider_type='gocardless' and arrangement.provider_account_key=p_account_key
            and arrangement.provider_subscription_reference=p_mandate_reference)) loop
    perform public.club_refresh_customer_access_projection(org_id,person.id);
  end loop;
  return jsonb_build_object('revoked',true,'updated_obligations',updated_count);
end $$;
alter function public.club_revoke_madhouse_gocardless_retry_grace(text,text) owner to postgres;
revoke all on function public.club_revoke_madhouse_gocardless_retry_grace(text,text) from public,anon,authenticated;
grant execute on function public.club_revoke_madhouse_gocardless_retry_grace(text,text) to service_role;

do $postflight$
declare projection_definition text; evaluator_definition text; revoke_definition text;
begin
  select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into projection_definition;
  select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into evaluator_definition;
  select pg_get_functiondef('public.club_revoke_madhouse_gocardless_retry_grace(text,text)'::regprocedure) into revoke_definition;
  if position('provider_retry_until' in projection_definition)=0 or position('provider_retry_until' in evaluator_definition)=0
    or position('evidence.provider_mandate_reference=p_mandate_reference' in revoke_definition)=0
    or position('obligation.arrangement_id' in revoke_definition)=0
    or position('provider_retry_expected=exists' in revoke_definition)=0
    or position('evidence.revoked_at is null' in revoke_definition)=0
    or has_function_privilege('authenticated','public.club_record_madhouse_gocardless_retry_schedule(text,text,text,text,date)','execute')
    or has_function_privilege('anon','public.club_record_madhouse_gocardless_retry_schedule(text,text,text,text,date)','execute') then
    raise exception 'GoCardless retry grace permissions or projection failed';
  end if;
end;
$postflight$;

commit;
