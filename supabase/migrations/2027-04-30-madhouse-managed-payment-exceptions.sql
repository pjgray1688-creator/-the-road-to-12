-- Audited, bounded one-off payment agreements for legacy Madhouse members.
-- This records an agreed due date and hard access deadline only. It does not
-- create an obligation, payment, mandate, subscription or collection request.
begin;
set local lock_timeout='5s';

create table if not exists public.club_madhouse_management_payment_exceptions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  membership_id uuid not null,
  customer_id uuid not null,
  failed_provider_transaction_id uuid not null references public.club_provider_financial_transactions(id) on delete restrict,
  agreed_payment_date date not null,
  hard_access_deadline timestamptz not null,
  amount_minor integer not null check(amount_minor>0),
  currency text not null check(currency='GBP'),
  reason text not null check(char_length(btrim(reason)) between 8 and 1000),
  collection_control_review text not null check(char_length(btrim(collection_control_review)) between 20 and 1000),
  state text not null default 'active' check(state in ('active','settled','expired','cancelled')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(organisation_id,membership_id),
  foreign key(membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict,
  check(hard_access_deadline=(agreed_payment_date+1)::timestamp at time zone 'Europe/London')
);
create index if not exists club_madhouse_payment_exceptions_customer_idx
  on public.club_madhouse_management_payment_exceptions(organisation_id,customer_id,state);
alter table public.club_madhouse_management_payment_exceptions enable row level security;
revoke all on public.club_madhouse_management_payment_exceptions from public,anon,authenticated;

create or replace function public.club_madhouse_management_exception_until(p_membership_id uuid)
returns timestamptz language sql stable security definer set search_path=pg_catalog,public as $$
 select case when membership.status='active' and membership.ended_at is null and membership.end_requested_at is null
   and not exists(select 1 from public.club_membership_legacy_payment_allocations allocation
     join public.club_provider_financial_transactions payment on payment.id=allocation.provider_transaction_id
       and payment.organisation_id=allocation.organisation_id
     where allocation.organisation_id=exception.organisation_id and allocation.membership_id=exception.membership_id
       and allocation.reversed_at is null and allocation.coverage_end_at>=exception.hard_access_deadline
       and allocation.allocated_at>=exception.agreed_payment_date::timestamp at time zone 'Europe/London'
       and not coalesce(payment.r12_duplicate,false)
       and ((payment.provider_type='stripe' and payment.event_kind='payment' and payment.provider_status='succeeded')
         or (payment.provider_type='gocardless' and payment.provider_status='paid_out'
           and payment.provider_transaction_reference like 'PM%' and payment.amount_minor>0)))
   then exception.hard_access_deadline end
 from public.club_madhouse_management_payment_exceptions exception
 join public.club_memberships membership on membership.id=exception.membership_id
   and membership.organisation_id=exception.organisation_id
 where exception.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   and exception.membership_id=p_membership_id and exception.state='active'
 order by exception.created_at desc limit 1
$$;
alter function public.club_madhouse_management_exception_until(uuid) owner to postgres;
revoke all on function public.club_madhouse_management_exception_until(uuid) from public,anon,authenticated;
grant execute on function public.club_madhouse_management_exception_until(uuid) to service_role;

create or replace function public.club_create_madhouse_management_payment_exception(
 p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_failed_transaction_id uuid,
 p_agreed_payment_date date,p_reason text,p_collection_control_review text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare payment public.club_provider_financial_transactions%rowtype; membership public.club_memberships%rowtype;
  deadline timestamptz; created public.club_madhouse_management_payment_exceptions%rowtype;
  existing public.club_madhouse_management_payment_exceptions%rowtype; holder record;
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.extend_grace') then
   raise exception 'Management payment exception is not authorised' using errcode='42501';
 end if;
 if p_agreed_payment_date is null or char_length(btrim(coalesce(p_reason,''))) not between 8 and 1000
   or char_length(btrim(coalesce(p_collection_control_review,''))) not between 20 and 1000 then
   raise exception 'Agreed date, reason and collection-control review are required' using errcode='22023';
 end if;
 if p_agreed_payment_date<(now() at time zone 'Europe/London')::date then
   raise exception 'Agreed payment date must not be in the past' using errcode='22023';
 end if;
 deadline:=(p_agreed_payment_date+1)::timestamp at time zone 'Europe/London';
 select * into strict membership from public.club_memberships where id=p_membership_id
   and organisation_id=p_organisation_id for update;
 if membership.status<>'active' or membership.ended_at is not null or membership.end_requested_at is not null then
   raise exception 'Only a current, uncancelled membership can receive this exception' using errcode='22023';
 end if;
 if p_membership_id<>'0845140d-2d83-417f-841e-3627404a1ae7'::uuid or p_customer_id<>'0ffca732-25b6-46b9-92bf-cfb4c19d655e'::uuid
   or p_agreed_payment_date<>date '2027-01-10' then
   raise exception 'This approved exception is limited to Jonathan Catley and the agreed 10 January date' using errcode='22023';
 end if;
 select * into existing from public.club_madhouse_management_payment_exceptions
   where organisation_id=p_organisation_id and membership_id=p_membership_id;
 if found then
   if existing.customer_id<>p_customer_id or existing.failed_provider_transaction_id<>p_failed_transaction_id
     or existing.agreed_payment_date<>p_agreed_payment_date or existing.reason<>btrim(p_reason)
     or existing.collection_control_review<>btrim(p_collection_control_review) then
     raise exception 'A different management exception is already recorded for this membership' using errcode='23505';
   end if;
   return jsonb_build_object('id',existing.id,'membershipId',existing.membership_id,'customerId',existing.customer_id,
     'amountMinor',existing.amount_minor,'currency',existing.currency,'agreedPaymentDate',existing.agreed_payment_date,
     'hardAccessDeadline',existing.hard_access_deadline,'state',existing.state,'alreadyRecorded',true);
 end if;
 if not exists(select 1 from public.club_membership_holders holder where holder.organisation_id=p_organisation_id
   and holder.membership_id=p_membership_id and holder.customer_id=p_customer_id) then
   raise exception 'Customer is not a holder of this membership' using errcode='22023';
 end if;
 select * into strict payment from public.club_provider_financial_transactions where id=p_failed_transaction_id
   and organisation_id=p_organisation_id for update;
 if payment.provider_type not in ('stripe','gocardless') or payment.provider_status not in ('failed','requires_payment_method','cancelled')
   or (payment.provider_type='stripe' and payment.event_kind<>'payment')
   or (payment.provider_type='gocardless' and (payment.provider_transaction_reference not like 'PM%' or payment.provider_mandate_reference is null))
   or payment.amount_minor<>2700 or payment.currency<>'GBP' or (payment.customer_id is not null and payment.customer_id<>p_customer_id)
   or (payment.membership_id is not null and payment.membership_id<>p_membership_id) or coalesce(payment.r12_duplicate,false) then
   raise exception 'Selected transaction is not verified failed payment evidence for this member' using errcode='22023';
 end if;
 if not exists(select 1 from public.club_provider_customer_identity_links identity where identity.organisation_id=p_organisation_id
   and identity.customer_id=p_customer_id and identity.provider_type=payment.provider_type
   and identity.provider_account_key=payment.provider_account_key
   and identity.provider_customer_reference=payment.provider_customer_reference
   and identity.verified_by is not null and identity.verified_at is not null) then
   raise exception 'Provider customer identity is not verified' using errcode='22023';
 end if;
 if exists(select 1 from public.club_membership_billing_arrangements arrangement where arrangement.organisation_id=p_organisation_id
   and arrangement.membership_id=p_membership_id and arrangement.state='active')
   or exists(select 1 from public.club_membership_billing_obligations obligation where obligation.organisation_id=p_organisation_id
     and obligation.membership_id=p_membership_id and obligation.state in ('payment_pending','retry_scheduled','due'))
   or exists(select 1 from public.club_provider_financial_transactions pending where pending.organisation_id=p_organisation_id
     and pending.customer_id=p_customer_id and pending.provider_type=payment.provider_type
     and pending.provider_account_key=payment.provider_account_key and pending.provider_customer_reference=payment.provider_customer_reference
     and pending.provider_status in ('created','pending_submission','submitted','confirmed','processing','retry_scheduled','resubmission_requested')
     and pending.amount_minor=payment.amount_minor and pending.currency=payment.currency and not coalesce(pending.r12_duplicate,false)) then
   raise exception 'A collection arrangement or processing payment requires review before this exception' using errcode='22023';
 end if;
 if exists(select 1 from public.club_membership_legacy_payment_allocations allocation
   join public.club_provider_financial_transactions paid on paid.id=allocation.provider_transaction_id and paid.organisation_id=allocation.organisation_id
   where allocation.organisation_id=p_organisation_id and allocation.membership_id=p_membership_id
     and allocation.reversed_at is null and allocation.coverage_end_at>=deadline and not coalesce(paid.r12_duplicate,false)) then
   raise exception 'Membership already has verified coverage through the proposed deadline' using errcode='23505';
 end if;
 insert into public.club_madhouse_management_payment_exceptions(organisation_id,membership_id,customer_id,
   failed_provider_transaction_id,agreed_payment_date,hard_access_deadline,amount_minor,currency,reason,collection_control_review,created_by)
 values(p_organisation_id,p_membership_id,p_customer_id,payment.id,p_agreed_payment_date,deadline,payment.amount_minor,
   payment.currency,btrim(p_reason),btrim(p_collection_control_review),auth.uid()) returning * into created;
 insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
 select p_organisation_id,auth.uid(),staff.role,'madhouse.payment_exception_created','membership',p_membership_id,
   btrim(p_reason),jsonb_build_object('exception_id',created.id,'failed_transaction_id',payment.id,
     'agreed_payment_date',p_agreed_payment_date,'hard_access_deadline',deadline,'amount_minor',payment.amount_minor,
     'currency',payment.currency,'collection_control_review',btrim(p_collection_control_review))
 from public.club_members staff where staff.organisation_id=p_organisation_id and staff.user_id=auth.uid() and staff.active;
 for holder in select distinct customer_id from public.club_membership_holders
   where organisation_id=p_organisation_id and membership_id=p_membership_id and customer_id is not null loop
   perform public.club_refresh_customer_access_projection(p_organisation_id,holder.customer_id);
 end loop;
 return jsonb_build_object('id',created.id,'membershipId',p_membership_id,'customerId',p_customer_id,
   'amountMinor',payment.amount_minor,'currency',payment.currency,'agreedPaymentDate',p_agreed_payment_date,
   'hardAccessDeadline',deadline,'state',created.state);
end $$;
alter function public.club_create_madhouse_management_payment_exception(uuid,uuid,uuid,uuid,date,text,text) owner to postgres;
revoke all on function public.club_create_madhouse_management_payment_exception(uuid,uuid,uuid,uuid,date,text,text) from public,anon;
grant execute on function public.club_create_madhouse_management_payment_exception(uuid,uuid,uuid,uuid,date,text,text) to authenticated;

do $patch$
declare definition text; needle text; replacement text;
begin
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
 needle:=E'    if p_organisation_id<>''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid then\n      grace_until:=null; grace_eligible:=false;\n    end if;';
 replacement:=needle||E'\n    if p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid\n      and public.club_madhouse_management_exception_until(selected.id) is not null then\n      -- A recorded exception is a hard cap; later retries or ordinary grace\n      -- must never extend this management deadline.\n      grace_until:=public.club_madhouse_management_exception_until(selected.id);\n      grace_eligible:=grace_until>now();\n    end if;';
 if position(replacement in definition)=0 then
   if position(needle in definition)=0 then raise exception 'Madhouse grace projection anchor changed'; end if;
   definition:=replace(definition,needle,replacement);
   execute definition;
 end if;
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
 needle:='  )) into suspended;';
 replacement:='  )) and (public.club_madhouse_management_exception_until(selected.id) is null or public.club_madhouse_management_exception_until(selected.id)<=now()) into suspended;';
 if position(replacement in definition)=0 then
   if position(needle in definition)=0 then raise exception 'Madhouse exception suspension anchor changed'; end if;
   definition:=replace(definition,needle,replacement);
   execute definition;
 end if;
end $patch$;

do $postflight$
declare definition text;
begin
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into definition;
 if position('club_madhouse_management_exception_until' in definition)<2
   or has_function_privilege('anon','public.club_create_madhouse_management_payment_exception(uuid,uuid,uuid,uuid,date,text,text)','execute')
   or has_function_privilege('anon','public.club_madhouse_management_exception_until(uuid)','execute') then
   raise exception 'Management exception access integration or permissions failed';
 end if;
end $postflight$;
commit;
