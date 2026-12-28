-- Staff-confirmed expected payment method. This classification records no
-- payment and is not an instruction to collect or cancel with a provider.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regclass('public.club_membership_expected_payment_methods') is null
   or to_regprocedure('public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text)') is null
   or to_regprocedure('public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb)') is null then
   raise exception 'Expected payment method prerequisites changed';
 end if;
end $preflight$;
alter table public.club_membership_expected_payment_methods
 drop constraint if exists club_membership_expected_payment_methods_expected_method_check;
alter table public.club_membership_expected_payment_methods
 add constraint club_membership_expected_payment_methods_expected_method_check
 check(expected_method in ('cash','in_gym_card'));

create or replace function public.club_confirm_madhouse_expected_payment_method(
 p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_expected_method text,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare membership public.club_memberships%rowtype;
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') then
   raise exception 'Payment method confirmation is not permitted' using errcode='42501';
 end if;
 if p_expected_method not in ('cash','in_gym_card') or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then
   raise exception 'Choose an available method and record the confirmation reason' using errcode='22023';
 end if;
 select * into strict membership from public.club_memberships where organisation_id=p_organisation_id and id=p_membership_id for update;
 if not exists(select 1 from public.club_customers customer where customer.organisation_id=p_organisation_id and customer.id=p_customer_id) then
   raise exception 'Payer must be an existing Madhouse customer identity' using errcode='22023';
 end if;
 if not exists(select 1 from public.club_membership_holders holder where holder.organisation_id=p_organisation_id and holder.membership_id=p_membership_id and holder.customer_id=p_customer_id)
   and not exists(select 1 from public.club_membership_shared_contracts contract where contract.organisation_id=p_organisation_id and contract.membership_id=p_membership_id) then
   raise exception 'A separate payer may only be linked to an existing shared membership' using errcode='22023';
 end if;
 if exists(select 1 from public.club_membership_billing_arrangements arrangement where arrangement.organisation_id=p_organisation_id and arrangement.membership_id=p_membership_id
   and arrangement.provider_type in ('stripe','gocardless') and (arrangement.state='active' or coalesce(arrangement.provider_authority_state,'unknown') not in ('cancelled','expired','failed','replaced'))) then
   raise exception 'A current provider arrangement must be explicitly reviewed before changing expected payment method' using errcode='55000';
 end if;
 insert into public.club_membership_expected_payment_methods(organisation_id,membership_id,customer_id,expected_method,reason,confirmed_by)
 values(p_organisation_id,p_membership_id,p_customer_id,p_expected_method,btrim(p_reason),auth.uid())
 on conflict(organisation_id,membership_id,customer_id) do update set expected_method=excluded.expected_method,reason=excluded.reason,confirmed_by=excluded.confirmed_by,confirmed_at=now();
 insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
 values(p_organisation_id,auth.uid(),'membership_expected_payment_method_confirmed','club_membership',p_membership_id,btrim(p_reason),
   jsonb_build_object('customer_id',p_customer_id,'expected_method',p_expected_method,'provider_history_preserved',true,'provider_arrangement_changed',false));
 return jsonb_build_object('confirmed',true,'expected_method',p_expected_method,'membership_id',p_membership_id,'customer_id',p_customer_id);
end $$;
alter function public.club_confirm_madhouse_expected_payment_method(uuid,uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_confirm_madhouse_expected_payment_method(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.club_confirm_madhouse_expected_payment_method(uuid,uuid,uuid,text,text) to authenticated;

do $guard$
declare definition text; original text; replacement text;
begin
 select pg_get_functiondef('public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text)'::regprocedure) into definition;
 original:='e.expected_method=''cash'''; replacement:='e.expected_method in (''cash'',''in_gym_card'')';
 if position(replacement in definition)=0 then
   if position(original in definition)=0 then raise exception 'Stripe expected-method guard changed'; end if;
   definition:=replace(definition,original,replacement); execute definition;
 end if;
 select pg_get_functiondef('public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb)'::regprocedure) into definition;
 if position(replacement in definition)=0 then
   if position(original in definition)=0 then raise exception 'Provider expected-method guard changed'; end if;
   definition:=replace(definition,original,replacement); execute definition;
 end if;
end $guard$;
do $postflight$
declare stripe_definition text; common_definition text;
begin
 select pg_get_functiondef('public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text)'::regprocedure) into stripe_definition;
 select pg_get_functiondef('public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb)'::regprocedure) into common_definition;
 if position('in (''cash'',''in_gym_card'')' in stripe_definition)=0 or position('in (''cash'',''in_gym_card'')' in common_definition)=0
   or has_function_privilege('anon','public.club_confirm_madhouse_expected_payment_method(uuid,uuid,uuid,text,text)','execute') then
   raise exception 'Expected payment method protection is incomplete';
 end if;
end $postflight$;
commit;
