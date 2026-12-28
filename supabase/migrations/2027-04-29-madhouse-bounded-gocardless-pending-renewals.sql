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
   and revoked.occurred_at>=coalesce(transaction.provider_status_updated_at,transaction.provider_created_at,transaction.imported_at))
 order by transaction.provider_status_updated_at desc nulls last,transaction.id desc limit 1
$$;
alter function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) owner to postgres;
revoke all on function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz) to service_role;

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
 select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into d;
 n:='greatest(coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),';
 r:='greatest(coalesce(public.club_madhouse_verified_gocardless_pending_until(o.id,now()),''-infinity''::timestamptz),coalesce(o.grace_expires_at,public.club_membership_grace_expires_at(p_organisation_id,o.payment_method_family,o.next_due_at)),';
 if position(r in d)=0 then
  if position(n in d)=0 then raise exception 'Madhouse arrears deadline expression changed'; end if;
  d:=replace(d,n,r);
  execute d;
 end if;
end;
$patch$;

do $postflight$
declare d text;
begin
 select pg_get_functiondef('public.club_refresh_customer_access_projection(uuid,uuid)'::regprocedure) into d;
 if position('club_madhouse_verified_gocardless_pending_until' in d)=0
  or has_function_privilege('authenticated','public.club_madhouse_verified_gocardless_pending_until(uuid,timestamptz)','execute') then
  raise exception 'GoCardless pending access is not bounded or helper is exposed';
 end if;
 select pg_get_functiondef('public.club_get_madhouse_open_arrears(uuid,uuid)'::regprocedure) into d;
 if position('club_madhouse_verified_gocardless_pending_until' in d)=0 then
  raise exception 'Arrears dashboard does not reflect verified pending collection dates';
 end if;
end;
$postflight$;
commit;
