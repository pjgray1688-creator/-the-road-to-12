-- Optimise imported Stripe PaymentIntent reconciliation, expose a scoped
-- GoCardless join-reference lookup, and keep both home-gym projections aligned.
-- Forward-only: does not alter provider evidence, membership/payment records,
-- active collection ownership, access grants, or door credentials.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

-- Identity-first candidate seeding uses these partial lookups. Migration 04-08
-- already provides imported-row and provider-link indexes; these two indexes
-- cover payer/holder paths for shared memberships without scanning contracts.
create index if not exists club_membership_holders_org_customer_membership_idx
  on public.club_membership_holders(organisation_id, customer_id, membership_id)
  where customer_id is not null;
create index if not exists club_shared_contracts_org_payer_membership_idx
  on public.club_membership_shared_contracts(organisation_id, responsible_payer_customer_id, membership_id)
  where responsible_payer_customer_id is not null;

-- Retain exceptional Stripe failures independently from the provider page
-- cursor. A failure is retried with backoff; the rest of its page may advance.
create table if not exists public.club_madhouse_stripe_reconciliation_failures (
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  provider_account_key text not null check(provider_account_key in ('madhouse_franchise','madhouse_products_services')),
  payment_intent_reference text not null check(payment_intent_reference ~ '^pi_[A-Za-z0-9]+$'),
  charge_reference text not null check(charge_reference ~ '^ch_[A-Za-z0-9]+$'),
  customer_reference text not null check(customer_reference ~ '^cus_[A-Za-z0-9]+$'),
  stripe_account_id text not null check(stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  connect_application_id text not null check(connect_application_id ~ '^ca_[A-Za-z0-9]+$'),
  amount_minor integer not null check(amount_minor>0),
  currency text not null check(currency='GBP'),
  provider_created_at timestamptz not null,
  application_fee_minor integer not null check(application_fee_minor>0),
  attempt_count integer not null default 1 check(attempt_count>0),
  last_error_code text not null check(last_error_code ~ '^[0-9A-Z_]{1,32}$'),
  last_attempt_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now()+interval '15 minutes',
  last_outcome text,
  resolved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key(organisation_id,provider_account_key,payment_intent_reference)
);
alter table public.club_madhouse_stripe_reconciliation_failures enable row level security;
revoke all on public.club_madhouse_stripe_reconciliation_failures from public,anon,authenticated;
revoke all on public.club_madhouse_stripe_reconciliation_failures from service_role;
create index if not exists club_madhouse_stripe_reconciliation_failures_due_idx
  on public.club_madhouse_stripe_reconciliation_failures(provider_account_key,next_attempt_at)
  where resolved_at is null;

create or replace function public.club_record_madhouse_stripe_reconciliation_failure(
  p_account_key text,p_payment_intent_reference text,p_charge_reference text,
  p_customer_reference text,p_stripe_account_id text,p_connect_application_id text,
  p_amount_minor integer,p_provider_created_at timestamptz,p_application_fee_minor integer,p_error_code text
) returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare org_id uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Stripe retry state is service-only' using errcode='42501'; end if;
  if p_account_key not in ('madhouse_franchise','madhouse_products_services')
    or coalesce(p_payment_intent_reference,'') !~ '^pi_[A-Za-z0-9]+$'
    or coalesce(p_charge_reference,'') !~ '^ch_[A-Za-z0-9]+$'
    or coalesce(p_customer_reference,'') !~ '^cus_[A-Za-z0-9]+$'
    or coalesce(p_stripe_account_id,'') !~ '^acct_[A-Za-z0-9]+$'
    or coalesce(p_connect_application_id,'') !~ '^ca_[A-Za-z0-9]+$'
    or p_amount_minor is null or p_amount_minor<=0 or p_provider_created_at is null
    or p_application_fee_minor is null or p_application_fee_minor<=0
    or coalesce(p_error_code,'') !~ '^[0-9A-Z_]{1,32}$' then
    raise exception 'Stripe retry details are invalid' using errcode='22023';
  end if;
  insert into public.club_madhouse_stripe_reconciliation_failures(
    organisation_id,provider_account_key,payment_intent_reference,charge_reference,customer_reference,
    stripe_account_id,connect_application_id,amount_minor,currency,provider_created_at,
    application_fee_minor,last_error_code,attempt_count,last_attempt_at,next_attempt_at
  ) values(org_id,p_account_key,p_payment_intent_reference,p_charge_reference,p_customer_reference,
    p_stripe_account_id,p_connect_application_id,p_amount_minor,'GBP',p_provider_created_at,
    p_application_fee_minor,p_error_code,1,now(),now()+interval '15 minutes')
  on conflict(organisation_id,provider_account_key,payment_intent_reference) do update set
    charge_reference=excluded.charge_reference,customer_reference=excluded.customer_reference,
    stripe_account_id=excluded.stripe_account_id,connect_application_id=excluded.connect_application_id,
    amount_minor=excluded.amount_minor,provider_created_at=excluded.provider_created_at,
    application_fee_minor=excluded.application_fee_minor,last_error_code=excluded.last_error_code,
    attempt_count=club_madhouse_stripe_reconciliation_failures.attempt_count+1,
    last_attempt_at=now(),next_attempt_at=now()+make_interval(mins=>least(1440,15*(2^least(club_madhouse_stripe_reconciliation_failures.attempt_count,6))::integer)),
    resolved_at=null,last_outcome=null,updated_at=now();
end;
$$;
alter function public.club_record_madhouse_stripe_reconciliation_failure(text,text,text,text,text,text,integer,timestamptz,integer,text) owner to postgres;
revoke all on function public.club_record_madhouse_stripe_reconciliation_failure(text,text,text,text,text,text,integer,timestamptz,integer,text) from public,anon,authenticated;
grant execute on function public.club_record_madhouse_stripe_reconciliation_failure(text,text,text,text,text,text,integer,timestamptz,integer,text) to service_role;

create or replace function public.club_list_madhouse_stripe_reconciliation_failures(p_account_key text,p_limit integer default 10)
returns setof public.club_madhouse_stripe_reconciliation_failures
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Stripe retry state is service-only' using errcode='42501'; end if;
  if p_account_key not in ('madhouse_franchise','madhouse_products_services') or p_limit not between 1 and 50 then
    raise exception 'Stripe retry query is invalid' using errcode='22023';
  end if;
  return query select failure.* from public.club_madhouse_stripe_reconciliation_failures failure
    where failure.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and failure.provider_account_key=p_account_key and failure.resolved_at is null
      and failure.next_attempt_at<=now()
    order by failure.next_attempt_at,failure.last_attempt_at
    limit p_limit;
end;
$$;
alter function public.club_list_madhouse_stripe_reconciliation_failures(text,integer) owner to postgres;
revoke all on function public.club_list_madhouse_stripe_reconciliation_failures(text,integer) from public,anon,authenticated;
grant execute on function public.club_list_madhouse_stripe_reconciliation_failures(text,integer) to service_role;

create or replace function public.club_resolve_madhouse_stripe_reconciliation_failure(
  p_account_key text,p_payment_intent_reference text,p_outcome text
) returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Stripe retry state is service-only' using errcode='42501'; end if;
  if p_account_key not in ('madhouse_franchise','madhouse_products_services')
     or coalesce(p_payment_intent_reference,'') !~ '^pi_[A-Za-z0-9]+$'
     or char_length(coalesce(p_outcome,''))>80 then raise exception 'Stripe retry resolution is invalid' using errcode='22023'; end if;
  update public.club_madhouse_stripe_reconciliation_failures
    set resolved_at=now(),last_outcome=nullif(p_outcome,''),updated_at=now()
    where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and provider_account_key=p_account_key and payment_intent_reference=p_payment_intent_reference
      and resolved_at is null;
  return found;
end;
$$;
alter function public.club_resolve_madhouse_stripe_reconciliation_failure(text,text,text) owner to postgres;
revoke all on function public.club_resolve_madhouse_stripe_reconciliation_failure(text,text,text) from public,anon,authenticated;
grant execute on function public.club_resolve_madhouse_stripe_reconciliation_failure(text,text,text) to service_role;

-- The provider can only resolve a join request inside the signed webhook's
-- organisation and GoCardless account. Return one identifier; reject any
-- cross-column or cross-row ambiguity before the event is attached.
create or replace function public.club_lookup_gocardless_join_request(
  p_organisation_id uuid,
  p_account_key text,
  p_provider_reference text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare matches uuid[];
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'GoCardless join lookup is service-only' using errcode = '42501';
  end if;
  if p_organisation_id is distinct from 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or (p_account_key is not null and p_account_key not in ('carlton','rotherham'))
     or nullif(btrim(p_provider_reference),'') is null
     or char_length(p_provider_reference) > 128 then
    raise exception 'GoCardless join reference is invalid' using errcode = '22023';
  end if;

  select array_agg(found.id order by found.id) into matches
  from (
    select request.id
    from public.club_membership_join_requests request
    where request.organisation_id = p_organisation_id
      and request.gocardless_account_key is not distinct from p_account_key
      and (request.gocardless_redirect_flow_id = p_provider_reference
        or request.gocardless_mandate_id = p_provider_reference)
    order by request.id
    limit 2
  ) found;

  if coalesce(cardinality(matches),0) > 1 then
    raise exception 'GoCardless join reference is ambiguous' using errcode = '23505';
  end if;
  return matches[1];
end;
$$;
alter function public.club_lookup_gocardless_join_request(uuid,text,text) owner to postgres;
revoke all on function public.club_lookup_gocardless_join_request(uuid,text,text) from public, anon, authenticated;
grant execute on function public.club_lookup_gocardless_join_request(uuid,text,text) to service_role;

-- Replace only the candidate selection in the deployed verifier. Keep the
-- provider checks, transaction idempotency, exact billing-period derivation,
-- shared-contract rules, overlap checks and allocation path untouched.
do $stripe_candidate_patch$
declare
  definition text;
  start_marker text := '  select array_agg(distinct eligible.membership_id order by eligible.membership_id) into candidate_ids from (';
  end_marker text := E'\n  if coalesce(cardinality(candidate_ids),0)<>1 then';
  start_at integer;
  end_at integer;
  patch text;
begin
  select pg_get_functiondef('public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer)'::regprocedure)
    into definition;
  if definition is null then raise exception 'Stripe legacy reconciliation function is missing'; end if;
  start_at := position(start_marker in definition);
  if start_at = 0 then raise exception 'Stripe candidate selector changed; refusing optimisation'; end if;

  -- Stop before any membership eligibility function is evaluated when the
  -- signed Stripe customer has no verified organisation/account link. The
  -- transaction remains visible in the existing manager review queue.
  if position('no_verified_provider_customer_identity' in definition) = 0 then
    definition := overlay(definition placing $guard$
  if linked_customer is null then
    insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,candidate_membership_ids,provider_evidence,review_state,last_checked_at)
    values(org_id,tx.id,'no_verified_provider_customer_identity','{}'::uuid[],evidence,'open',now())
    on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,review_state=case when club_membership_legacy_payment_coverage_review.review_state='resolved' then 'resolved' else 'open' end,last_checked_at=now();
    return jsonb_build_object('allocated',false,'reason','no_verified_provider_customer_identity');
  end if;

$guard$ from start_at for 0);
    start_at := position(start_marker in definition);
  end if;
  end_at := position(end_marker in substring(definition from start_at));
  if end_at = 0 then raise exception 'Stripe candidate selector terminator changed; refusing optimisation'; end if;
  end_at := start_at + end_at - 1;

  patch := $selector$
  select array_agg(distinct eligible.membership_id order by eligible.membership_id) into candidate_ids from (
    -- Explicitly reviewed identities are already a small, trusted candidate
    -- set; retain the existing verified review and shared-payer constraints.
    select m.id membership_id
    from public.club_legacy_membership_review review
    join public.club_member_import_rows ir on ir.id=review.import_row_id and ir.organisation_id=review.organisation_id
    join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
    join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
    where review.organisation_id=org_id and review.review_state='reviewed'
      and review.person_identity_state='verified' and review.billing_evidence_state='verified'
      and review.verified_recurring_amount_minor=p_amount_minor
      and review.billing_interval in ('weekly','fortnightly','monthly','quarterly','annual')
      and m.status in ('active','expired') and m.ended_at is null and m.end_requested_at is null
      and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
      and (review.customer_id=linked_customer or review.responsible_payer_customer_id=linked_customer
        or exists(select 1 from public.club_membership_shared_contracts sh
          where sh.organisation_id=org_id and sh.membership_id=m.id and sh.responsible_payer_customer_id=linked_customer))
      and (exists(select 1 from public.club_membership_holders h
          where h.organisation_id=org_id and h.membership_id=m.id and h.customer_id=linked_customer)
        or exists(select 1 from public.club_membership_shared_contracts sh
          where sh.organisation_id=org_id and sh.membership_id=m.id and sh.responsible_payer_customer_id=linked_customer))
    union
    -- First build a bounded identity candidate set using indexed import/customer,
    -- matched-user, holder and responsible-payer lookups. Only then run the
    -- detailed imported-payment verifier once per candidate membership.
    select membership.id
    from (
      select ir.imported_membership_id membership_id
      from public.club_member_import_rows ir
      where ir.organisation_id=org_id and ir.imported_customer_id=linked_customer
      union
      select ir.imported_membership_id
      from public.club_customers linked
      join public.club_member_import_rows ir on ir.organisation_id=org_id and ir.matched_user_id=linked.user_id
      where linked.id=linked_customer and linked.organisation_id=org_id and linked.user_id is not null
      union
      select h.membership_id
      from public.club_membership_holders h
      where h.organisation_id=org_id and h.customer_id=linked_customer
      union
      select sh.membership_id
      from public.club_membership_shared_contracts sh
      where sh.organisation_id=org_id and sh.responsible_payer_customer_id=linked_customer
    ) identity_candidate
    join public.club_memberships membership on membership.id=identity_candidate.membership_id and membership.organisation_id=org_id
    where public.club_is_verified_imported_stripe_membership_payment(
      tx.id,membership.id,linked_customer,p_stripe_account_id,p_connect_application_id)
  ) eligible;$selector$;

  definition := overlay(definition placing patch from start_at for end_at-start_at);
  execute definition;
end;
$stripe_candidate_patch$;

-- Home gym is a preference projection on both member and customer. Null clears
-- both; no membership, entitlement, payment or access state is touched.
create or replace function public.club_set_member_home_location(
  p_organisation_id uuid,p_user_id uuid,p_location_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  member_row public.club_members%rowtype;
  customer_id uuid;
begin
  if auth.uid() is null or not public.club_has_active_role(p_organisation_id,array['gym_staff','gym_admin','owner']) then
    raise exception 'Home location update is not permitted' using errcode='42501';
  end if;
  if p_location_id is not null and not exists(
      select 1 from public.club_locations where id=p_location_id and organisation_id=p_organisation_id and active) then
    raise exception 'Home location is invalid' using errcode='22023';
  end if;
  select * into member_row from public.club_members
  where organisation_id=p_organisation_id and user_id=p_user_id and active for update;
  if not found then raise exception 'Member is not active in this organisation' using errcode='P0002'; end if;

  select c.id into customer_id from public.club_customers c
  where c.organisation_id=p_organisation_id and c.user_id=p_user_id for update;
  update public.club_members set preferred_location_id=p_location_id
  where organisation_id=p_organisation_id and user_id=p_user_id;
  if customer_id is not null then
    update public.club_customers set preferred_location_id=p_location_id,updated_at=now()
    where id=customer_id and organisation_id=p_organisation_id;
  end if;
  return public.club_get_member_operational_profile(p_organisation_id,p_user_id);
end;
$$;
alter function public.club_set_member_home_location(uuid,uuid,uuid) owner to postgres;
revoke all on function public.club_set_member_home_location(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_set_member_home_location(uuid,uuid,uuid) to authenticated;

-- Postflight: the webhook lookup exposes only a request UUID and is service-only.
do $$
begin
  if has_function_privilege('authenticated','public.club_lookup_gocardless_join_request(uuid,text,text)','execute')
     or has_function_privilege('anon','public.club_lookup_gocardless_join_request(uuid,text,text)','execute')
     or not has_function_privilege('service_role','public.club_lookup_gocardless_join_request(uuid,text,text)','execute')
     or position('no_verified_provider_customer_identity' in pg_get_functiondef('public.club_reconcile_stripe_legacy_payment_intent_v2(text,text,text,text,text,text,integer,text,timestamptz,text,integer)'::regprocedure))=0 then
    raise exception 'Madhouse reconciliation migration postflight failed';
  end if;
end;
$$;
commit;
