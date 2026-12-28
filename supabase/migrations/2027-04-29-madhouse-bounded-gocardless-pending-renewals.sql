-- Preserve paid members' access while a verified GoCardless payment is
-- processing. Access is bounded by the provider's scheduled charge date.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regclass('public.club_gocardless_account_events') is null
  or to_regclass('public.club_provider_customer_identity_links') is null
  or to_regprocedure('public.club_madhouse_has_verified_previous_period_payment(uuid,uuid,uuid,timestamptz)') is null
  or to_regprocedure('public.club_refresh_customer_access_projection(uuid,uuid)') is null then
  raise exception 'Madhouse pending-renewal prerequisites changed';
 end if;
end;
$preflight$;

create or replace function public.club_madhouse_verified_gocardless_pending_until(p_obligation_id uuid,p_as_of timestamptz default now())
returns timestamptz language sql stable security definer set search_path=pg_catalog,public as $$
 select (transaction.charge_date+5)::timestamp at time zone 'Europe/London'
 from public.club_membership_billing_obligations obligation
 join public.club_memberships membership on membership.id=obligation.membership_id and membership.organisation_id=obligation.organisation_id
 join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
 join public.club_provider_financial_transactions transaction on transaction.organisation_id=obligation.organisation_id
  and transaction.provider_type='gocardless' and transaction.provider_transaction_reference=obligation.provider_payment_reference
  and transaction.provider_status in ('created','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled')
  and transaction.provider_mandate_reference is not null and transaction.charge_date is not null
  and transaction.amount_minor=obligation.amount_minor and transaction.currency=obligation.currency and not coalesce(transaction.r12_duplicate,false)
 join public.club_provider_customer_identity_links identity on identity.organisation_id=transaction.organisation_id
  and identity.provider_type='gocardless' and identity.provider_account_key=transaction.provider_account_key
  and identity.provider_customer_reference=transaction.provider_customer_reference and identity.customer_id=obligation.customer_id
  and identity.verified_by is not null and identity.verified_at is not null
 where obligation.id=p_obligation_id and obligation.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and obligation.provider_type='gocardless' and obligation.frequency='monthly'
  and obligation.state in ('payment_pending','grace','overdue')
  and product.kind='membership' and product.billing='recurring' and not product.is_lifetime and coalesce(product.duration_days,0) not in (1,7)
  and transaction.charge_date between (obligation.next_due_at at time zone 'Europe/London')::date-3 and (obligation.next_due_at at time zone 'Europe/London')::date+14
  and public.club_madhouse_has_verified_previous_period_payment(obligation.organisation_id,obligation.membership_id,obligation.arrangement_id,obligation.next_due_at)
  and not exists(select 1 from public.club_gocardless_account_events revoked where revoked.organisation_id=transaction.organisation_id
   and revoked.account_key=transaction.provider_account_key and revoked.resource_type='mandates'
   and revoked.resource_id=transaction.provider_mandate_reference and revoked.action in ('failed','cancelled','expired','replaced')
   and revoked.occurred_at>=coalesce(transaction.provider_status_updated_at,transaction.provider_created_at,transaction.imported_at,'-infinity'::timestamptz))
 order by transaction.provider_status_updated_at desc nulls last,transaction.id desc limit 1
$$;
alter function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) to service_role;

-- Legacy Club Manager payments can predate both an R12 billing obligation and
-- a customer-identity-link row. A previously allocated paid_out payment is
-- authoritative member evidence only when the current pending payment has
-- the exact same account-scoped customer and mandate, amount and currency.
-- Ambiguous mandate reuse is excluded rather than guessed.
create or replace function public.club_madhouse_verified_legacy_gocardless_pending_candidates(
 p_account_key text default null,p_payment_reference text default null,p_as_of timestamptz default now()
) returns table(membership_id uuid,customer_id uuid,amount_minor integer,currency text,due_at timestamptz,
 provider_account_key text,provider_transaction_reference text,provider_status text,provider_charge_date date,grace_until timestamptz,candidate_count integer)
language sql stable security definer set search_path=pg_catalog,public as $$
 with prior as (
   select distinct on (allocation.membership_id) allocation.membership_id,allocation.customer_id,
     allocation.amount_minor,allocation.currency,allocation.coverage_end_at as due_at,
     paid.provider_account_key,paid.provider_customer_reference,paid.provider_mandate_reference
   from public.club_membership_legacy_payment_allocations allocation
   join public.club_provider_financial_transactions paid on paid.id=allocation.provider_transaction_id
     and paid.organisation_id=allocation.organisation_id
   join public.club_memberships membership on membership.id=allocation.membership_id
     and membership.organisation_id=allocation.organisation_id and membership.status='active'
     and membership.ended_at is null and membership.end_requested_at is null
   join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
   where allocation.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and allocation.reversed_at is null and not coalesce(paid.r12_duplicate,false)
     and paid.provider_type='gocardless' and paid.provider_status='paid_out'
     and paid.provider_transaction_reference like 'PM%' and paid.amount_minor>0
     and (paid.customer_id is null or paid.customer_id=allocation.customer_id) and paid.provider_mandate_reference is not null
     and paid.provider_customer_reference is not null and paid.provider_account_key in ('carlton','rotherham')
     and allocation.amount_minor=paid.amount_minor and allocation.currency=paid.currency
     and allocation.coverage_end_at-allocation.coverage_start_at between interval '25 days' and interval '35 days'
     and product.kind='membership' and product.billing='recurring' and not product.is_lifetime
     and coalesce(product.duration_days,0) not in (1,7)
     and (exists(select 1 from public.club_membership_holders holder where holder.organisation_id=allocation.organisation_id
           and holder.membership_id=allocation.membership_id and (holder.customer_id=allocation.customer_id or exists(
             select 1 from public.club_customers holder_customer where holder_customer.id=allocation.customer_id
               and holder_customer.organisation_id=allocation.organisation_id and holder_customer.user_id is not null
               and holder.user_id=holder_customer.user_id)))
       or exists(select 1 from public.club_membership_shared_contracts shared where shared.organisation_id=allocation.organisation_id
           and shared.membership_id=allocation.membership_id and shared.responsible_payer_customer_id=allocation.customer_id))
   order by allocation.membership_id,allocation.coverage_end_at desc,allocation.allocated_at desc,allocation.id desc
 ), matched as (
   select prior.membership_id,prior.customer_id,prior.amount_minor,prior.currency,prior.due_at,
     current.provider_account_key,current.provider_transaction_reference,current.provider_status,current.charge_date,
     greatest(((prior.due_at at time zone 'Europe/London')::date+7)::timestamp at time zone 'Europe/London',
       coalesce((case when current.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled')
         then (current.charge_date+5)::timestamp at time zone 'Europe/London' end),'-infinity'::timestamptz),
       coalesce((select (max(scheduled.charge_date)+5)::timestamp at time zone 'Europe/London' from (
         select coalesce(retry.charge_date,current.charge_date) as charge_date from public.club_gocardless_account_events retry
         where retry.organisation_id=current.organisation_id and retry.account_key=current.provider_account_key
           and retry.resource_type='payments' and retry.resource_id=current.provider_transaction_reference
           and retry.action in ('retry_scheduled','resubmission_requested')
           and coalesce(retry.charge_date,current.charge_date) between (prior.due_at at time zone 'Europe/London')::date-3
             and (prior.due_at at time zone 'Europe/London')::date+30
         order by retry.occurred_at desc limit 2) scheduled),
         '-infinity'::timestamptz)) as deadline
   from prior
   join public.club_provider_financial_transactions current on current.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and current.provider_type='gocardless' and current.provider_account_key=prior.provider_account_key
     and current.provider_customer_reference=prior.provider_customer_reference
     and current.provider_mandate_reference=prior.provider_mandate_reference
     and (current.customer_id is null or current.customer_id=prior.customer_id)
     and current.amount_minor=prior.amount_minor and current.currency=prior.currency
     and current.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed','failed','resubmission_requested','retry_scheduled')
     and ((current.charge_date between (prior.due_at at time zone 'Europe/London')::date-3
       and (prior.due_at at time zone 'Europe/London')::date+30)
       or (current.provider_status='failed' and current.charge_date is null
         and coalesce(current.provider_status_updated_at,current.provider_created_at,current.imported_at)
           between prior.due_at-interval '7 days' and p_as_of+interval '1 day'))
     and not coalesce(current.r12_duplicate,false)
     and (p_account_key is null or current.provider_account_key=p_account_key)
     and (p_payment_reference is null or current.provider_transaction_reference=p_payment_reference)
   where p_as_of < greatest(((prior.due_at at time zone 'Europe/London')::date+7)::timestamp at time zone 'Europe/London',
     coalesce((case when current.provider_status in ('created','pending_customer_approval','pending_submission','submitted','confirmed','resubmission_requested','retry_scheduled')
       then (current.charge_date+5)::timestamp at time zone 'Europe/London' end),'-infinity'::timestamptz),
     coalesce((select (max(scheduled.charge_date)+5)::timestamp at time zone 'Europe/London' from (
       select coalesce(retry.charge_date,current.charge_date) as charge_date from public.club_gocardless_account_events retry
       where retry.organisation_id=current.organisation_id and retry.account_key=current.provider_account_key
         and retry.resource_type='payments' and retry.resource_id=current.provider_transaction_reference
         and retry.action in ('retry_scheduled','resubmission_requested')
         and coalesce(retry.charge_date,current.charge_date) between (prior.due_at at time zone 'Europe/London')::date-3
           and (prior.due_at at time zone 'Europe/London')::date+30
       order by retry.occurred_at desc limit 2) scheduled),
       '-infinity'::timestamptz))
     and not exists(select 1 from public.club_gocardless_account_events revoked
       where revoked.organisation_id=current.organisation_id and revoked.account_key=current.provider_account_key
         and revoked.resource_type='mandates' and revoked.resource_id=current.provider_mandate_reference
         and revoked.action in ('failed','cancelled','expired','replaced')
         and revoked.occurred_at>=coalesce(current.provider_status_updated_at,current.provider_created_at,current.imported_at,'-infinity'::timestamptz))
 ), counts as (
   select matched.provider_account_key,matched.provider_transaction_reference,count(distinct matched.membership_id) as member_count
   from matched group by matched.provider_account_key,matched.provider_transaction_reference
 )
 select distinct on (matched.membership_id) matched.membership_id,matched.customer_id,matched.amount_minor,matched.currency,
   matched.due_at,matched.provider_account_key,matched.provider_transaction_reference,matched.provider_status,matched.charge_date,matched.deadline,
   counts.member_count::integer
 from matched join counts using(provider_account_key,provider_transaction_reference)
 order by matched.membership_id,matched.charge_date desc,matched.deadline desc
$$;
alter function public.club_madhouse_verified_legacy_gocardless_pending_candidates(text,text,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_verified_legacy_gocardless_pending_candidates(text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_verified_legacy_gocardless_pending_candidates(text,text,timestamptz) to service_role;

create or replace function public.club_madhouse_verified_legacy_gocardless_pending_until(p_membership_id uuid,p_as_of timestamptz default now())
returns timestamptz language sql stable security definer set search_path=pg_catalog,public as $$
 select max(candidate.grace_until) from public.club_madhouse_verified_legacy_gocardless_pending_candidates(null,null,p_as_of) candidate
 where candidate.membership_id=p_membership_id
$$;
alter function public.club_madhouse_verified_legacy_gocardless_pending_until(uuid,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_verified_legacy_gocardless_pending_until(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_verified_legacy_gocardless_pending_until(uuid,timestamptz) to service_role;

create or replace function public.club_record_madhouse_verified_legacy_gocardless_retry_date(
 p_account_key text,p_payment_reference text,p_mandate_reference text,p_scheduled_charge_date date
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare changed integer;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
 if p_account_key not in ('carlton','rotherham') or p_payment_reference !~ '^PM[A-Za-z0-9_-]+$'
   or p_mandate_reference !~ '^MD[A-Za-z0-9_-]+$' or p_scheduled_charge_date is null
   or p_scheduled_charge_date < (now() at time zone 'Europe/London')::date-30
   or p_scheduled_charge_date > (now() at time zone 'Europe/London')::date+30 then
   raise exception 'Verified GoCardless retry date is invalid or outside bounds' using errcode='22023';
 end if;
 update public.club_provider_financial_transactions set charge_date=p_scheduled_charge_date,last_seen_at=now()
 where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and provider_type='gocardless'
   and provider_account_key=p_account_key and provider_transaction_reference=p_payment_reference
   and provider_mandate_reference=p_mandate_reference and provider_status='retry_scheduled'
   and not coalesce(r12_duplicate,false);
 get diagnostics changed=row_count;
 if changed>1 then raise exception 'GoCardless retry reference is not unique within account' using errcode='23505'; end if;
 return jsonb_build_object('recorded',changed=1);
end $$;
alter function public.club_record_madhouse_verified_legacy_gocardless_retry_date(text,text,text,date) owner to postgres;
revoke all on function public.club_record_madhouse_verified_legacy_gocardless_retry_date(text,text,text,date) from public,anon,authenticated;
grant execute on function public.club_record_madhouse_verified_legacy_gocardless_retry_date(text,text,text,date) to service_role;

create or replace function public.club_refresh_madhouse_legacy_gocardless_pending_access(p_account_key text,p_payment_reference text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare candidate record; person_id uuid; refreshed integer:=0;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
 if p_account_key not in ('carlton','rotherham') or p_payment_reference !~ '^PM[A-Za-z0-9_-]+$' then
   raise exception 'Verified GoCardless payment reference is invalid' using errcode='22023';
 end if;
 for candidate in select * from public.club_madhouse_verified_legacy_gocardless_pending_candidates(p_account_key,p_payment_reference,now()) loop
   if candidate.candidate_count>1 then
     insert into public.club_membership_legacy_payment_coverage_review(organisation_id,provider_transaction_id,reason_code,
       candidate_membership_ids,provider_evidence,review_state,last_checked_at)
     select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,transaction.id,'legacy_pending_payment_membership_ambiguous',
       array_agg(distinct possible.membership_id order by possible.membership_id),
       jsonb_build_object('account_key',p_account_key,'provider_transaction_reference',p_payment_reference,
         'mandate_reference',transaction.provider_mandate_reference,'amount_minor',transaction.amount_minor,
         'currency',transaction.currency,'scheduled_charge_date',transaction.charge_date),
       'open',now()
     from public.club_provider_financial_transactions transaction
     join public.club_madhouse_verified_legacy_gocardless_pending_candidates(p_account_key,p_payment_reference,now()) possible
       on possible.provider_account_key=transaction.provider_account_key
       and possible.provider_transaction_reference=transaction.provider_transaction_reference
     where transaction.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
       and transaction.provider_type='gocardless' and transaction.provider_account_key=p_account_key
       and transaction.provider_transaction_reference=p_payment_reference
     group by transaction.id,transaction.provider_mandate_reference,transaction.amount_minor,transaction.currency,transaction.charge_date
     on conflict(organisation_id,provider_transaction_id) do update set reason_code=excluded.reason_code,
       candidate_membership_ids=excluded.candidate_membership_ids,provider_evidence=excluded.provider_evidence,last_checked_at=now();
   end if;
   for person_id in
     select distinct customer.id from public.club_membership_holders holder
     join public.club_customers customer on customer.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
       and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
     where holder.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and holder.membership_id=candidate.membership_id
     union select candidate.customer_id
   loop
     perform public.club_refresh_customer_access_projection('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,person_id);
     refreshed:=refreshed+1;
   end loop;
 end loop;
 return jsonb_build_object('refreshed',refreshed);
end $$;
alter function public.club_refresh_madhouse_legacy_gocardless_pending_access(text,text) owner to postgres;
revoke all on function public.club_refresh_madhouse_legacy_gocardless_pending_access(text,text) from public,anon,authenticated;
grant execute on function public.club_refresh_madhouse_legacy_gocardless_pending_access(text,text) to service_role;

-- Successful recoveries use the same strong mandate continuity evidence as
-- the access-preservation path. Do not create a provider identity link: use
-- the customer identity already attached to the prior allocated payment and
-- proceed only if it identifies exactly one membership.
do $legacy_payment_match$
declare definition text; needle text; replacement text;
begin
 select pg_get_functiondef('public.club_reconcile_gocardless_legacy_payment_v2(text,text,text,text,text,text,integer,text,date,timestamptz,text,text,text)'::regprocedure)
   into definition;
 needle:=$needle$  if linked_customer is null and nullif(lower(btrim(p_customer_email)),'') is not null then$needle$;
 replacement:=$q$  if linked_customer is null then
    select (array_agg(distinct prior.customer_id))[1] into linked_customer
    from public.club_membership_legacy_payment_allocations prior
    join public.club_provider_financial_transactions paid on paid.id=prior.provider_transaction_id
      and paid.organisation_id=prior.organisation_id
    where prior.organisation_id=org_id and prior.reversed_at is null and prior.amount_minor=tx.amount_minor
      and prior.currency=tx.currency and prior.customer_id is not null
      and paid.provider_type='gocardless' and paid.provider_status='paid_out' and not coalesce(paid.r12_duplicate,false)
      and paid.provider_account_key=p_account_key and paid.provider_customer_reference=p_provider_customer_reference
      and paid.provider_mandate_reference=p_provider_mandate_reference
      and paid.provider_transaction_reference like 'PM%' and paid.amount_minor=tx.amount_minor and paid.currency=tx.currency
    having count(distinct prior.membership_id)=1 and count(distinct prior.customer_id)=1;
  end if;
$q$||needle;
 if position(replacement in definition)=0 then
   if position(needle in definition)=0 then raise exception 'Legacy GoCardless identity fallback changed'; end if;
   definition:=replace(definition,needle,replacement);
   execute definition;
 end if;
end $legacy_payment_match$;

do $patch$
declare d text; n text; r text;
begin
 select pg_get_functiondef('public.club_evaluate_madhouse_recurring_grace(timestamptz)'::regprocedure) into d;
 n:='extension_expiry:=greatest(coalesce(extension_expiry,base_expiry),coalesce(o.provider_retry_until,base_expiry));';
 r:='extension_expiry:=greatest(coalesce(extension_expiry,base_expiry),coalesce(o.provider_retry_until,base_expiry),coalesce(public.club_madhouse_verified_gocardless_pending_until(o.id,p_as_of),base_expiry));';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse evaluator changed'; end if;
  d:=replace(d,n,r);
 end if;
 n:='set state=''grace'',grace_started_at=least(coalesce(grace_started_at,next_due_at),next_due_at),';
 r:='set state=case when o.state=''payment_pending'' and public.club_madhouse_verified_gocardless_pending_until(o.id,p_as_of)>p_as_of then ''payment_pending'' else ''grace'' end,grace_started_at=least(coalesce(grace_started_at,next_due_at),next_due_at),';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse pending-state transition changed'; end if;
  d:=replace(d,n,r);
 end if;
 execute d;
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into d;
 n:='case when o.state in (''grace'',''overdue'') then greatest(o.grace_expires_at,coalesce(o.provider_retry_until,o.grace_expires_at),';
 r:='case when o.state in (''grace'',''overdue'',''payment_pending'') then greatest(o.grace_expires_at,coalesce(o.provider_retry_until,o.grace_expires_at),coalesce(public.club_madhouse_verified_gocardless_pending_until(o.id,now()),o.grace_expires_at),';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse projection grace expression changed'; end if;
  d:=replace(d,n,r);
 end if;
 n:='or (p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and current.state=''overdue''))';
 r:='or (p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and current.state in (''overdue'',''payment_pending'')))';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse projection pending eligibility changed'; end if;
  d:=replace(d,n,r);
 end if;
 n:='greatest(current.grace_expires_at,coalesce(current.provider_retry_until,current.grace_expires_at),coalesce((select max(extension.new_grace_expires_at)';
 r:='greatest(current.grace_expires_at,coalesce(current.provider_retry_until,current.grace_expires_at),coalesce(public.club_madhouse_verified_gocardless_pending_until(current.id,now()),current.grace_expires_at),coalesce((select max(extension.new_grace_expires_at)';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse projection obligation deadline changed'; end if;
  d:=replace(d,n,r);
 end if;
 execute d;
 n:='from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=selected.id order by o.next_due_at desc limit 1;';
 r:=n||E'\n  if p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid\n    and public.club_madhouse_verified_legacy_gocardless_pending_until(selected.id,now()) is not null then\n    grace_until:=greatest(coalesce(grace_until,public.club_madhouse_verified_legacy_gocardless_pending_until(selected.id,now())),\n      public.club_madhouse_verified_legacy_gocardless_pending_until(selected.id,now()));\n  end if;';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Projection legacy pending lookup changed'; end if;
  d:=replace(d,n,r);
 end if;
 if (length(d)-length(replace(d,'into grace_eligible;','')))/length('into grace_eligible;')<>1 then
  raise exception 'Projection eligibility assignment is not unique';
 end if;
 d:=replace(d,'into grace_eligible;','into grace_eligible; grace_eligible:=coalesce(grace_eligible,false) or (p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and coalesce(public.club_madhouse_verified_legacy_gocardless_pending_until(selected.id,now())>now(),false));');
 execute d;
 select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into d;
 n:='greatest(coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),';
 r:='greatest(coalesce(public.club_madhouse_verified_gocardless_pending_until(o.id,now()),''-infinity''::timestamptz),coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse arrears deadline expression changed'; end if;
  d:=replace(d,n,r);
  execute d;
 end if;
 select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into d;
 n:='  ) rows;';
 r:=$q$    union all
    select null::uuid as obligation_id,pending.membership_id,customer.id as customer_id,customer.display_name,product.name as membership_type,
      location.name as venue_name,pending.amount_minor,pending.currency,pending.due_at as next_due_at,pending.grace_until as grace_expires_at,
      case when pending.candidate_count>1 then 'review_required' else 'payment_pending' end as state,
      not coalesce(access_state.access_allowed,false) as access_suspended,
      case when pending.candidate_count>1 then 'review_required' else 'within_grace' end as grace_category,
      case when access_state.access_allowed and pending.candidate_count>1 then 'ambiguous provider evidence; access retained pending review'
        when access_state.access_allowed then 'access active during verified pending collection' else 'access not currently eligible' end as access_status
    from public.club_madhouse_verified_legacy_gocardless_pending_candidates(null,null,now()) pending
    join public.club_memberships membership on membership.id=pending.membership_id and membership.organisation_id=p_organisation_id
    join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
    join public.club_customers customer on customer.id=pending.customer_id and customer.organisation_id=p_organisation_id
      and customer.acceptance_test is not true
    left join public.club_locations location on location.id=coalesce(customer.preferred_location_id,
      (select staff.preferred_location_id from public.club_members staff where staff.organisation_id=customer.organisation_id
        and staff.user_id=customer.user_id limit 1)) and location.organisation_id=p_organisation_id
    left join lateral (
      select projection.access_allowed and coalesce(projection.valid_from<=now(),true)
        and (projection.valid_until is null or projection.valid_until>now())
        and (p_location_id is null or projection.access_scope='organisation' or p_location_id=any(projection.location_ids)) as access_allowed
      from public.club_member_access_projection projection
      where projection.organisation_id=p_organisation_id and projection.customer_id=customer.id
      order by projection.recalculated_at desc limit 1
    ) access_state on true
    where p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and membership.acceptance_test is not true
      and (p_location_id is null or coalesce(customer.preferred_location_id,location.id,p_location_id)=p_location_id)
      and ((location.id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (location.id is not null and public.club_location_authorized(p_organisation_id,location.id)))
      and not exists(select 1 from public.club_membership_billing_obligations materialized
        where materialized.organisation_id=p_organisation_id and materialized.membership_id=pending.membership_id
          and materialized.arrangement_id is null and materialized.next_due_at between pending.due_at-interval '1 day' and pending.due_at+interval '1 day')
  ) rows;$q$;
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Open arrears result boundary changed'; end if;
  d:=replace(d,n,r);
  execute d;
 end if;
end;
$patch$;

-- Refresh affected projections at deployment and on every subsequent signed
-- pending/retry webhook, so already-ingested events do not wait for a daily
-- evaluator before retaining eligible access.
do $pending_projection_backfill$
declare candidate record; person_id uuid;
begin
 for candidate in select * from public.club_madhouse_verified_legacy_gocardless_pending_candidates(null,null,now()) loop
   for person_id in
     select distinct customer.id from public.club_membership_holders holder
     join public.club_customers customer on customer.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
       and (customer.id=holder.customer_id or (customer.user_id is not null and customer.user_id=holder.user_id))
     where holder.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and holder.membership_id=candidate.membership_id
     union select candidate.customer_id
   loop
     perform public.club_refresh_customer_access_projection('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,person_id);
   end loop;
 end loop;
end $pending_projection_backfill$;

do $postflight$
declare d text;
begin
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into d;
 if position('club_madhouse_verified_gocardless_pending_until' in d)=0
  or has_function_privilege('authenticated','public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz)','execute')
  or has_function_privilege('authenticated','public.club_madhouse_verified_legacy_gocardless_pending_candidates(text,text,timestamptz)','execute')
  or has_function_privilege('authenticated','public.club_refresh_madhouse_legacy_gocardless_pending_access(text,text)','execute') then
  raise exception 'GoCardless pending access is not bounded or helper is exposed';
 end if;
 select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into d;
 if position('club_madhouse_verified_gocardless_pending_until' in d)=0
   or position('club_madhouse_verified_legacy_gocardless_pending_candidates' in d)=0 then
  raise exception 'Arrears dashboard does not reflect verified pending collection dates';
 end if;
end;
$postflight$;
commit;
