-- Authenticated, obligation-bound Madhouse member recovery checkout. Amount and
-- ownership come exclusively from locked production records. No recurring method
-- or external authority is modified.
begin;
set local lock_timeout='5s';
do $preflight$
begin
  if to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_billing_payments') is null
    or to_regclass('public.club_membership_billing_retries') is null
    or to_regclass('public.club_existing_member_payment_flows') is null
    or to_regprocedure('public.club_store_existing_member_stripe_resource(uuid,text,text,text,text,text,text,text)') is null then
    raise exception 'Member payment recovery prerequisites are missing';
  end if;
end;
$preflight$;
create or replace function public.club_list_my_madhouse_recovery_obligations(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare uid uuid:=auth.uid(); result jsonb;
begin
 if uid is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse billing access is unavailable' using errcode='42501'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'membership_id',o.membership_id,'amount_minor',o.amount_minor,'currency',o.currency,'next_due_at',o.next_due_at,'state',o.state,'grace_expires_at',o.grace_expires_at,'payment_method_family',o.payment_method_family) order by o.next_due_at),'[]'::jsonb) into result
 from public.club_membership_billing_obligations o
 where o.organisation_id=p_organisation_id and o.state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')
  and (exists(select 1 from public.club_membership_holders h join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id)) where h.organisation_id=o.organisation_id and h.membership_id=o.membership_id and (h.user_id=uid or c.user_id=uid)) or o.user_id=uid)
  and (not exists(select 1 from public.club_membership_shared_contracts sh where sh.organisation_id=o.organisation_id and sh.membership_id=o.membership_id)
    or exists(select 1 from public.club_membership_shared_contracts sh join public.club_customers payer on payer.id=sh.responsible_payer_customer_id and payer.organisation_id=sh.organisation_id where sh.organisation_id=o.organisation_id and sh.membership_id=o.membership_id and (payer.user_id=uid or exists(select 1 from public.club_membership_holders h where h.organisation_id=sh.organisation_id and h.membership_id=sh.membership_id and h.customer_id=payer.id and h.user_id=uid))));
 return result;
end; $$;
revoke all on function public.club_list_my_madhouse_recovery_obligations(uuid) from public,anon;
grant execute on function public.club_list_my_madhouse_recovery_obligations(uuid) to authenticated;

create or replace function public.club_prepare_my_madhouse_obligation_checkout(p_organisation_id uuid,p_obligation_id uuid,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare uid uuid:=auth.uid(); o public.club_membership_billing_obligations%rowtype; m public.club_memberships%rowtype; c public.club_customers%rowtype; flow public.club_existing_member_payment_flows%rowtype; amount_due integer; stripe_customer text;
begin
  if uid is null or length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160 then raise exception 'A signed-in member and valid request key are required' using errcode='42501'; end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership payments are unavailable' using errcode='42501'; end if;
  select * into o from public.club_membership_billing_obligations where id=p_obligation_id and organisation_id=p_organisation_id for update;
  if not found or o.state not in ('due','failed','grace','overdue') or o.provider_payment_reference is not null then raise exception 'This obligation is not available for recovery checkout' using errcode='22023'; end if;
  select * into m from public.club_memberships where id=o.membership_id and organisation_id=o.organisation_id for share;
  if not found then raise exception 'Membership is unavailable' using errcode='22023'; end if;
  -- The member can pay their own individual obligation. For a shared contract,
  -- only its designated payer may recover the single shared obligation.
  if exists(select 1 from public.club_membership_shared_contracts sh where sh.organisation_id=o.organisation_id and sh.membership_id=o.membership_id) then
    select customer.* into c from public.club_membership_shared_contracts sh join public.club_customers customer
      on customer.organisation_id=sh.organisation_id and customer.id=sh.responsible_payer_customer_id
      where sh.organisation_id=o.organisation_id and sh.membership_id=o.membership_id and (customer.user_id=uid or exists(select 1 from public.club_membership_holders h where h.organisation_id=sh.organisation_id and h.membership_id=sh.membership_id and h.customer_id=customer.id and h.user_id=uid)) for share of customer;
  else
    select customer.* into c from public.club_customers customer
      where customer.organisation_id=o.organisation_id and (customer.user_id=uid or exists(select 1 from public.club_membership_holders h where h.organisation_id=o.organisation_id and h.membership_id=o.membership_id and h.user_id=uid and h.customer_id=customer.id))
        and (o.customer_id is null or customer.id=o.customer_id) for share;
  end if;
  if c.id is null then raise exception 'This account is not authorised to pay this membership obligation' using errcode='42501'; end if;
  if o.state='retry_scheduled' or exists(select 1 from public.club_membership_billing_retries r where r.organisation_id=o.organisation_id and r.obligation_id=o.id and r.result='pending') then
    raise exception 'A provider payment retry is scheduled; wait for its confirmed outcome before paying again' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_billing_obligations active where active.organisation_id=o.organisation_id and active.membership_id=o.membership_id and active.id<>o.id and active.state in ('payment_pending','retry_scheduled')) then
    raise exception 'Another membership payment is processing; wait for its confirmed outcome' using errcode='22023';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=o.organisation_id and a.membership_id=o.membership_id and a.provider_type in ('stripe','gocardless') and a.collection_status in ('pending','pending_submission','submitted','processing')) then
    raise exception 'A provider collection is already processing; wait for its confirmed outcome' using errcode='22023';
  end if;
  select greatest(0,o.amount_minor-coalesce(sum(p.amount_minor),0))::integer into amount_due from public.club_membership_billing_payments p where p.organisation_id=o.organisation_id and p.obligation_id=o.id;
  if amount_due<=0 then raise exception 'This obligation is already settled' using errcode='22023'; end if;
  select f.* into flow from public.club_existing_member_payment_flows f where f.organisation_id=o.organisation_id and f.obligation_id=o.id and f.action_kind='obligation_payment' and f.state in ('pending','paid') for update;
  if found then
    if flow.state='paid' then raise exception 'This obligation is already paid' using errcode='22023'; end if;
    return jsonb_build_object('flow_id',flow.id,'customer_id',flow.customer_id,'membership_id',flow.membership_id,'obligation_id',flow.obligation_id,'stripe_customer_id',flow.stripe_customer_id,'customer_email',c.email,'amount_minor',flow.amount_minor,'currency',flow.currency,'description','Madhouse membership payment','checkout_url',flow.checkout_url);
  end if;
  select link.provider_customer_reference into stripe_customer from public.club_provider_customer_identity_links link
    where link.organisation_id=o.organisation_id and link.provider_type='stripe' and link.provider_account_key='madhouse_franchise' and link.customer_id=c.id and link.verified_by is not null and link.verified_at is not null;
  insert into public.club_existing_member_payment_flows(organisation_id,membership_id,customer_id,obligation_id,action_kind,idempotency_key,stripe_customer_id,amount_minor,currency,frequency,next_due_at,created_by)
    values(o.organisation_id,o.membership_id,c.id,o.id,'obligation_payment',p_idempotency_key,stripe_customer,amount_due,o.currency,o.frequency,o.next_due_at,uid)
    on conflict(organisation_id,action_kind,idempotency_key) do nothing returning * into flow;
  if flow.id is null then select * into flow from public.club_existing_member_payment_flows where organisation_id=o.organisation_id and action_kind='obligation_payment' and idempotency_key=p_idempotency_key for update; end if;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(o.organisation_id,uid,'member_obligation_stripe_recovery_started','membership_billing_obligation',o.id,jsonb_build_object('flow_id',flow.id,'amount_minor',amount_due,'currency',o.currency,'arrangement_changed',false,'access_changed',false)) on conflict do nothing;
  return jsonb_build_object('flow_id',flow.id,'customer_id',c.id,'customer_email',c.email,'membership_id',o.membership_id,'obligation_id',o.id,'stripe_customer_id',stripe_customer,'amount_minor',amount_due,'currency',o.currency,'description','Madhouse membership payment');
end; $$;
revoke all on function public.club_prepare_my_madhouse_obligation_checkout(uuid,uuid,text) from public,anon;
grant execute on function public.club_prepare_my_madhouse_obligation_checkout(uuid,uuid,text) to authenticated;
do $postflight$
begin
 if has_function_privilege('anon','public.club_prepare_my_madhouse_obligation_checkout(uuid,uuid,text)','EXECUTE')
  or not has_function_privilege('authenticated','public.club_prepare_my_madhouse_obligation_checkout(uuid,uuid,text)','EXECUTE')
  or position('club_membership_billing_retries' in pg_get_functiondef('public.club_prepare_my_madhouse_obligation_checkout(uuid,uuid,text)'::regprocedure))=0 then
  raise exception 'Member recovery checkout security postflight failed'; end if;
end;
$postflight$;
commit;
