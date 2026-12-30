begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regprocedure('public.club_assign_membership(uuid,uuid,uuid,uuid[],timestamptz,timestamptz,text,text)') is null
    or to_regclass('public.club_membership_counter_payments') is null
    or to_regclass('public.club_memberships') is null
    or to_regclass('public.club_products') is null
    or to_regclass('public.club_locations') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Golden Ticket counter-sale prerequisites are missing';
  end if;
end;
$preflight$;

-- Records a real staff-confirmed in-person receipt and its lifetime membership
-- in one transaction. It never creates provider payment evidence or a schedule.
create or replace function public.club_record_madhouse_golden_ticket_counter_sale(
  p_organisation_id uuid,p_customer_id uuid,p_location_id uuid,p_method text,
  p_external_reference text,p_terminal_success_confirmed boolean,p_payment_received_at timestamptz,
  p_evidence_note text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare product public.club_products%rowtype; customer public.club_customers%rowtype;
  membership_result jsonb; membership_id uuid; payment public.club_membership_counter_payments%rowtype;
  actor_role text; paid_at timestamptz; reference text; key text;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take')
    or p_method not in ('cash','bank_transfer','external_card')
    or (p_method='cash' and not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash'))
    or (p_method='bank_transfer' and nullif(btrim(coalesce(p_external_reference,'')),'') is null)
    or (p_method='external_card' and not coalesce(p_terminal_success_confirmed,false))
    or char_length(btrim(coalesce(p_evidence_note,''))) not between 8 and 500
    or p_payment_received_at is null or p_payment_received_at>now()+interval '5 minutes'
    or char_length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then
    raise exception 'Golden Ticket sale requires authorised staff and verified in-person payment evidence' using errcode='42501';
  end if;
  if not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'The selected venue is not authorised' using errcode='42501';
  end if;
  select * into customer from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for share;
  if not found then raise exception 'The member is not available in Madhouse' using errcode='42501'; end if;
  select * into product from public.club_products where organisation_id=p_organisation_id and kind='membership'
    and is_lifetime and sellable and archived_at is null and price_minor>0 and currency='GBP' for share;
  if not found then raise exception 'An active priced Golden Ticket product is not configured' using errcode='55000'; end if;
  key:=btrim(p_idempotency_key); reference:=nullif(btrim(coalesce(p_external_reference,'')),''); paid_at:=p_payment_received_at;
  select * into payment from public.club_membership_counter_payments where organisation_id=p_organisation_id and idempotency_key=key for update;
  if found then
    if payment.customer_id<>p_customer_id or payment.product_id<>product.id or payment.location_id<>p_location_id
      or payment.method<>p_method or payment.amount_minor<>product.price_minor or payment.external_reference is distinct from reference
      or payment.payment_received_at<>paid_at or payment.state<>'confirmed' or payment.reconciliation_state<>'verified' then
      raise exception 'This sale key belongs to different lifetime payment evidence' using errcode='23505';
    end if;
    return jsonb_build_object('membership_id',payment.membership_id,'payment_id',payment.id,'status','already_recorded','amount_minor',payment.amount_minor);
  end if;
  if exists(select 1 from public.club_memberships existing where existing.organisation_id=p_organisation_id and existing.customer_id=p_customer_id
    and existing.product_id=product.id and existing.status='active') then
    raise exception 'This member already has an active Golden Ticket membership' using errcode='23505';
  end if;
  membership_result:=public.club_assign_membership(p_organisation_id,product.id,p_customer_id,'{}'::uuid[],
    date_trunc('day',p_payment_received_at at time zone 'Europe/London') at time zone 'Europe/London',null,'staff_assignment','golden-ticket:'||key);
  membership_id:=nullif(membership_result->'membership'->>'id','')::uuid;
  if membership_id is null then raise exception 'Golden Ticket membership assignment could not be verified' using errcode='40001'; end if;
  insert into public.club_membership_counter_payments(
    organisation_id,product_id,customer_id,membership_id,location_id,method,amount_minor,currency,state,reconciliation_state,
    external_reference,terminal_success_confirmed,evidence_note,starts_at,payment_received_at,initiated_by,verified_by,verified_at,
    verification_note,idempotency_key
  ) values(p_organisation_id,product.id,p_customer_id,membership_id,p_location_id,p_method,product.price_minor,'GBP','confirmed','verified',
    reference,coalesce(p_terminal_success_confirmed,false),btrim(p_evidence_note),
    date_trunc('day',p_payment_received_at at time zone 'Europe/London') at time zone 'Europe/London',paid_at,auth.uid(),auth.uid(),now(),
    btrim(p_evidence_note),key) returning * into payment;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,location_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership.golden_ticket_counter_sale','club_membership',membership_id,p_location_id,
      btrim(p_evidence_note),jsonb_build_object('payment_id',payment.id,'customer_id',p_customer_id,'method',p_method,
        'amount_minor',product.price_minor,'currency','GBP','payment_received_at',paid_at,'recurring_collection_created',false,
        'provider_transaction_fabricated',false));
  return jsonb_build_object('membership_id',membership_id,'payment_id',payment.id,'status','recorded','amount_minor',product.price_minor);
end; $$;
revoke all on function public.club_record_madhouse_golden_ticket_counter_sale(uuid,uuid,uuid,text,text,boolean,timestamptz,text,text) from public,anon;
grant execute on function public.club_record_madhouse_golden_ticket_counter_sale(uuid,uuid,uuid,text,text,boolean,timestamptz,text,text) to authenticated;

do $postflight$
begin
  if has_function_privilege('anon','public.club_record_madhouse_golden_ticket_counter_sale(uuid,uuid,uuid,text,text,boolean,timestamptz,text,text)','execute')
    or not has_function_privilege('authenticated','public.club_record_madhouse_golden_ticket_counter_sale(uuid,uuid,uuid,text,text,boolean,timestamptz,text,text)','execute') then
    raise exception 'Golden Ticket sale function privileges are incorrect';
  end if;
end;
$postflight$;

commit;
