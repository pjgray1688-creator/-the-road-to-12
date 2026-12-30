begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_existing_member_payment_flows') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_provider_customer_identity_links') is null
    or to_regclass('public.club_audit_events') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Existing-member payment setup prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='collection_control')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='stripe_merchant_entity')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_arrangements' and column_name='stripe_account_id')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_existing_member_payment_flows' and column_name='stripe_payment_method_last4') then
    raise exception 'Existing-member payment setup columns differ from the reviewed migration chain';
  end if;
  if exists(select 1 from public.club_existing_member_payment_flows
    where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and action_kind='card_setup' and state in ('pending','method_authorized','subscription_pending')
    group by organisation_id,membership_id having count(*)>1) then
    raise exception 'Duplicate open recurring card setup flows require reconciliation before enabling self-service';
  end if;
end;
$preflight$;

-- A member may have one pending checkout or one pending subscription activation
-- per contract. The SetupIntent itself never charges a member.
create unique index if not exists club_existing_member_open_card_setup_uq
  on public.club_existing_member_payment_flows(organisation_id,membership_id)
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and action_kind='card_setup' and state in ('pending','method_authorized','subscription_pending');

create or replace function public.club_list_my_madhouse_recurring_payment_methods(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_customer_id uuid;
begin
  if auth.uid() is null or not exists(select 1 from public.club_organisations o where o.id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym') then
    raise exception 'Madhouse recurring payment details are unavailable' using errcode='42501';
  end if;
  select c.id into v_customer_id from public.club_customers c
    where c.organisation_id=p_organisation_id and c.user_id=auth.uid() and c.status='member';
  if v_customer_id is null then raise exception 'A linked Madhouse member account is required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'membership_id',m.id,'amount_minor',a.amount_minor,'currency',a.currency,'frequency',a.frequency,'next_due_at',a.next_due_at,
    'provider_type',a.provider_type,'payment_method_family',a.payment_method_family,'provider_authority_state',a.provider_authority_state,
    'collection_status',a.collection_status,'collection_control',a.collection_control,
    'can_setup',case
      when a.collection_control='external' then false
      when a.provider_type='gocardless' and coalesce(a.provider_authority_state,'unknown') in ('active','pending') then false
      when a.provider_type='stripe' and a.stripe_merchant_entity='madhouse_franchise' and a.collection_control='r12'
        and a.provider_authority_state='active' and a.collection_status in ('ready','action_required') and a.provider_subscription_reference is not null then true
      when a.provider_type is null and a.collection_control='r12' and a.provider_customer_reference is null and a.provider_subscription_reference is null
        and coalesce(a.provider_authority_state,'unknown') not in ('active','pending') then true
      when a.provider_type in ('cash','bank_transfer','external_card') and a.collection_control='r12' and a.provider_customer_reference is null and a.provider_subscription_reference is null
        and coalesce(a.provider_authority_state,'unknown') not in ('active','pending') then true
      else false end,
    'can_replace',a.provider_type='stripe' and a.stripe_merchant_entity='madhouse_franchise' and a.collection_control='r12'
      and a.provider_authority_state='active' and a.collection_status in ('ready','action_required') and a.provider_subscription_reference is not null,
    'can_start_recurring',(a.provider_type is null or a.provider_type in ('cash','bank_transfer','external_card')) and a.collection_control='r12'
      and a.provider_customer_reference is null and a.provider_subscription_reference is null
      and a.provider_authority_state is distinct from 'active' and a.provider_authority_state is distinct from 'pending'
      and a.next_due_at>now()+interval '48 hours'
      and not exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=a.organisation_id and o.membership_id=a.membership_id
        and o.state in ('due','payment_pending','failed','grace','retry_scheduled','overdue'))
  ) order by a.next_due_at,m.id) from public.club_membership_billing_arrangements a
    join public.club_memberships m on m.id=a.membership_id and m.organisation_id=a.organisation_id and m.status='active'
    where a.organisation_id=p_organisation_id and a.customer_id=v_customer_id and (a.user_id is null or a.user_id=auth.uid()) and a.state='active'
      and a.frequency in ('weekly','monthly','quarterly','annual') and a.amount_minor>0),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_my_madhouse_recurring_payment_methods(uuid) from public,anon;
grant execute on function public.club_list_my_madhouse_recurring_payment_methods(uuid) to authenticated;

create or replace function public.club_prepare_my_madhouse_stripe_card_setup(
  p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; c public.club_customers%rowtype; a public.club_membership_billing_arrangements%rowtype;
  flow public.club_existing_member_payment_flows%rowtype; stripe_customer text;
begin
  if auth.uid() is null or length(btrim(coalesce(p_idempotency_key,''))) not between 8 and 160
    or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    raise exception 'Member payment setup request is invalid' using errcode='42501';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id and user_id=auth.uid() and status='member' for share;
  select membership.* into m from public.club_memberships as membership
    where membership.id=p_membership_id and membership.organisation_id=p_organisation_id and membership.status='active'
      and (membership.customer_id=p_customer_id or exists(select 1 from public.club_membership_holders h
        where h.organisation_id=p_organisation_id and h.membership_id=membership.id
          and (h.customer_id=p_customer_id or (h.customer_id is null and h.user_id=auth.uid())))) for share;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=p_membership_id
    and customer_id=p_customer_id and (user_id is null or user_id=auth.uid()) and state='active' for update;
  if c.id is null or m.id is null or a.id is null or a.amount_minor<=0 or a.frequency not in ('weekly','monthly','quarterly','annual') then
    raise exception 'An active recurring membership and its payer-owned billing terms are required' using errcode='42501';
  end if;
  if a.collection_control='external'
    or (a.provider_type='gocardless' and coalesce(a.provider_authority_state,'unknown') in ('active','pending'))
    or (a.provider_type='stripe' and not (a.stripe_merchant_entity='madhouse_franchise' and a.collection_control='r12'
      and a.provider_authority_state='active' and a.collection_status in ('ready','action_required') and a.provider_subscription_reference is not null))
    or (a.provider_type is null or a.provider_type in ('cash','bank_transfer','external_card'))
      and (a.collection_control<>'r12' or a.provider_customer_reference is not null or a.provider_subscription_reference is not null
        or coalesce(a.provider_authority_state,'unknown') in ('active','pending'))
    or (a.provider_type not in ('stripe','gocardless','cash','bank_transfer','external_card') and a.provider_type is not null) then
    raise exception 'An existing payment provider remains in control; staff must review it before another arrangement is created' using errcode='22023';
  end if;
  if a.user_id is null then
    update public.club_membership_billing_arrangements set user_id=auth.uid(),updated_at=now()
      where id=a.id and organisation_id=p_organisation_id and customer_id=p_customer_id and user_id is null;
    if not found then raise exception 'Payer account link changed during payment setup' using errcode='40001'; end if;
  end if;
  select provider_customer_reference into stripe_customer from public.club_provider_customer_identity_links
    where organisation_id=p_organisation_id and provider_type='stripe' and provider_account_key='madhouse_franchise' and customer_id=p_customer_id;
  if stripe_customer is null and a.provider_type='stripe' and a.stripe_merchant_entity='madhouse_franchise'
    and a.stripe_account_id is not null and a.provider_customer_reference ~ '^cus_[A-Za-z0-9]+$' then
    stripe_customer:=a.provider_customer_reference;
  end if;
  select * into flow from public.club_existing_member_payment_flows where organisation_id=p_organisation_id and membership_id=p_membership_id
    and action_kind='card_setup' and state in ('pending','method_authorized','subscription_pending') for update;
  if found then
    if flow.customer_id<>p_customer_id or flow.amount_minor<>a.amount_minor or flow.currency<>a.currency or flow.frequency<>a.frequency or flow.next_due_at<>a.next_due_at then
      raise exception 'An existing card setup no longer matches current billing terms' using errcode='40001';
    end if;
    return jsonb_build_object('flow_id',flow.id,'state',flow.state,'customer_id',c.id,'customer_name',c.display_name,'customer_email',c.email,
      'stripe_customer_id',flow.stripe_customer_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,
      'next_due_at',flow.next_due_at,'checkout_url',flow.checkout_url);
  end if;
  insert into public.club_existing_member_payment_flows(organisation_id,membership_id,customer_id,action_kind,idempotency_key,stripe_customer_id,
    amount_minor,currency,frequency,next_due_at,created_by)
  values(p_organisation_id,m.id,c.id,'card_setup',p_idempotency_key,stripe_customer,a.amount_minor,a.currency,a.frequency,a.next_due_at,auth.uid()) returning * into flow;
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'membership_stripe_card_setup_staged','club_membership',m.id,
      jsonb_build_object('flow_id',flow.id,'member_self_service',true,'membership_changed',false,'collection_started',false,'access_changed',false));
  return jsonb_build_object('flow_id',flow.id,'state',flow.state,'customer_id',c.id,'customer_name',c.display_name,'customer_email',c.email,
    'stripe_customer_id',flow.stripe_customer_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'next_due_at',flow.next_due_at);
end; $$;
revoke all on function public.club_prepare_my_madhouse_stripe_card_setup(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.club_prepare_my_madhouse_stripe_card_setup(uuid,uuid,uuid,text) to authenticated;

create or replace function public.club_link_my_madhouse_stripe_customer(
  p_actor_user_id uuid,p_organisation_id uuid,p_customer_id uuid,p_flow_id uuid,p_provider_customer_reference text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; c public.club_customers%rowtype; actor_role text; existing_customer uuid;
begin
  if auth.role() is distinct from 'service_role' or p_actor_user_id is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or p_provider_customer_reference !~ '^cus_[A-Za-z0-9]+$' then raise exception 'Member Stripe identity link is invalid' using errcode='42501'; end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id and user_id=p_actor_user_id and status='member' for share;
  select * into flow from public.club_existing_member_payment_flows where id=p_flow_id and organisation_id=p_organisation_id and customer_id=p_customer_id
    and action_kind='card_setup' and state='pending' for update;
  if c.id is null or flow.id is null or not exists(select 1 from public.club_memberships m where m.id=flow.membership_id and m.organisation_id=p_organisation_id and m.status='active')
    or not exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=flow.membership_id and a.customer_id=p_customer_id and (a.user_id is null or a.user_id=p_actor_user_id) and a.state='active') then
    raise exception 'Member-owned recurring setup could not be verified' using errcode='42501';
  end if;
  update public.club_membership_billing_arrangements set user_id=p_actor_user_id,updated_at=now()
    where organisation_id=p_organisation_id and membership_id=flow.membership_id and customer_id=p_customer_id
      and (user_id is null or user_id=p_actor_user_id);
  if not found then raise exception 'Recurring arrangement payer link conflicts with this member account' using errcode='23505'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_organisation_id::text),pg_catalog.hashtext('madhouse_franchise:'||p_provider_customer_reference));
  select customer_id into existing_customer from public.club_provider_customer_identity_links where organisation_id=p_organisation_id and provider_type='stripe'
    and provider_account_key='madhouse_franchise' and provider_customer_reference=p_provider_customer_reference for update;
  if existing_customer is not null and existing_customer<>p_customer_id then raise exception 'Stripe customer already belongs to another member' using errcode='23505'; end if;
  if exists(select 1 from public.club_provider_financial_transactions where organisation_id=p_organisation_id and provider_type='stripe'
    and provider_account_key='madhouse_franchise' and provider_customer_reference=p_provider_customer_reference and customer_id is not null and customer_id<>p_customer_id) then
    raise exception 'Stripe financial history belongs to another member' using errcode='23505';
  end if;
  if existing_customer is null then
    insert into public.club_provider_customer_identity_links(organisation_id,provider_type,provider_account_key,provider_customer_reference,customer_id,match_basis,reason,verified_by)
      values(p_organisation_id,'stripe','madhouse_franchise',p_provider_customer_reference,p_customer_id,'corroborated_identity',
        'Stripe customer created during authenticated member-owned card setup; member, active membership and setup flow matched.',p_actor_user_id);
  end if;
  update public.club_existing_member_payment_flows set stripe_customer_id=p_provider_customer_reference,updated_at=now() where id=flow.id
    and (stripe_customer_id is null or stripe_customer_id=p_provider_customer_reference);
  if not found then raise exception 'Stripe customer changed during member setup' using errcode='40001'; end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=p_actor_user_id and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,p_actor_user_id,actor_role,'member.stripe_customer_identity_self_linked','club_customer',p_customer_id,
      jsonb_build_object('flow_id',flow.id,'account_key','madhouse_franchise','provider_customer_reference',p_provider_customer_reference,'collection_started',false));
  return jsonb_build_object('linked',true,'customer_id',p_customer_id);
end; $$;
revoke all on function public.club_link_my_madhouse_stripe_customer(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.club_link_my_madhouse_stripe_customer(uuid,uuid,uuid,uuid,text) to service_role;

create or replace function public.club_prepare_my_madhouse_stripe_payment_method_replacement(p_organisation_id uuid,p_flow_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then raise exception 'Member payment replacement is unavailable' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows f where f.id=p_flow_id and f.organisation_id=p_organisation_id and f.action_kind='card_setup'
    and f.state='method_authorized' and exists(select 1 from public.club_customers c where c.id=f.customer_id and c.organisation_id=f.organisation_id and c.user_id=auth.uid() and c.status='member') for share;
  if not found or flow.stripe_payment_method_id is null then raise exception 'A card authorised by this member is required' using errcode='42501'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id
    and customer_id=flow.customer_id and user_id=auth.uid() for share;
  if not found or a.provider_type<>'stripe' or a.stripe_merchant_entity<>'madhouse_franchise' or a.stripe_account_id is distinct from flow.stripe_account_id
    or a.provider_authority_state<>'active' or a.collection_status not in ('ready','action_required') or a.collection_control<>'r12'
    or a.provider_subscription_reference is null or a.provider_customer_reference is distinct from flow.stripe_customer_id then
    raise exception 'Only your active R12 Madhouse Stripe arrangement can be changed here' using errcode='22023';
  end if;
  return jsonb_build_object('flow_id',flow.id,'stripe_subscription_id',a.provider_subscription_reference,'stripe_customer_id',flow.stripe_customer_id,
    'stripe_payment_method_id',flow.stripe_payment_method_id);
end; $$;
revoke all on function public.club_prepare_my_madhouse_stripe_payment_method_replacement(uuid,uuid) from public,anon;
grant execute on function public.club_prepare_my_madhouse_stripe_payment_method_replacement(uuid,uuid) to authenticated;

create or replace function public.club_confirm_my_madhouse_stripe_payment_method_replacement(p_organisation_id uuid,p_flow_id uuid,p_stripe_subscription_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype; actor_role text;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then raise exception 'Member payment replacement is unavailable' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows f where f.id=p_flow_id and f.organisation_id=p_organisation_id and f.action_kind='card_setup'
    and f.state='method_authorized' and exists(select 1 from public.club_customers c where c.id=f.customer_id and c.organisation_id=f.organisation_id and c.user_id=auth.uid() and c.status='member') for update;
  if not found or flow.stripe_payment_method_id is null then raise exception 'A card authorised by this member is required' using errcode='42501'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id
    and customer_id=flow.customer_id and user_id=auth.uid() for update;
  if not found or a.provider_type<>'stripe' or a.stripe_merchant_entity<>'madhouse_franchise' or a.provider_subscription_reference is distinct from p_stripe_subscription_id
    or a.stripe_account_id is distinct from flow.stripe_account_id or a.provider_customer_reference is distinct from flow.stripe_customer_id
    or a.provider_authority_state<>'active' or a.collection_status not in ('ready','action_required') or a.collection_control<>'r12' then
    raise exception 'Current Stripe arrangement changed; saved card was not recorded' using errcode='40001';
  end if;
  update public.club_membership_billing_arrangements set provider_payment_method_reference=flow.stripe_payment_method_id,updated_at=now() where id=a.id and organisation_id=a.organisation_id;
  update public.club_existing_member_payment_flows set state='replaced',updated_at=now() where organisation_id=flow.organisation_id and membership_id=flow.membership_id
    and action_kind='card_setup' and state='active' and id<>flow.id;
  update public.club_existing_member_payment_flows set state='active',stripe_subscription_id=p_stripe_subscription_id,updated_at=now() where id=flow.id returning * into flow;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership_stripe_payment_method_replaced','club_membership',flow.membership_id,
      jsonb_build_object('flow_id',flow.id,'card_brand',flow.stripe_payment_method_brand,'card_last4',flow.stripe_payment_method_last4,'subscription_updated',true,'collection_started',false));
  return jsonb_build_object('updated',true,'flow_id',flow.id,'state',flow.state);
end; $$;
revoke all on function public.club_confirm_my_madhouse_stripe_payment_method_replacement(uuid,uuid,text) from public,anon;
grant execute on function public.club_confirm_my_madhouse_stripe_payment_method_replacement(uuid,uuid,text) to authenticated;

create or replace function public.club_prepare_my_madhouse_stripe_subscription_activation(p_organisation_id uuid,p_flow_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare flow public.club_existing_member_payment_flows%rowtype; a public.club_membership_billing_arrangements%rowtype; actor_role text;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then raise exception 'Member recurring setup is unavailable' using errcode='42501'; end if;
  select * into flow from public.club_existing_member_payment_flows f where f.id=p_flow_id and f.organisation_id=p_organisation_id and f.action_kind='card_setup'
    and f.state in ('method_authorized','subscription_pending') and f.stripe_payment_method_id is not null
    and exists(select 1 from public.club_customers c where c.id=f.customer_id and c.organisation_id=f.organisation_id and c.user_id=auth.uid() and c.status='member') for update;
  if not found then raise exception 'A member-authorised saved card is required' using errcode='42501'; end if;
  select * into a from public.club_membership_billing_arrangements where organisation_id=p_organisation_id and membership_id=flow.membership_id
    and customer_id=flow.customer_id and user_id=auth.uid() for update;
  if not found or a.state<>'active' or a.amount_minor<>flow.amount_minor or a.currency<>flow.currency or a.frequency<>flow.frequency or a.next_due_at<>flow.next_due_at
    or a.collection_control<>'r12' or a.provider_customer_reference is not null or a.provider_subscription_reference is not null
    or a.provider_type is not null and a.provider_type not in ('cash','bank_transfer','external_card')
    or coalesce(a.provider_authority_state,'unknown') in ('active','pending') then
    raise exception 'The existing manual arrangement is not eligible for a new Stripe schedule' using errcode='22023';
  end if;
  if a.next_due_at<=now()+interval '48 hours' then raise exception 'The verified next payment date is too close; contact Madhouse to avoid a same-day charge' using errcode='22023'; end if;
  if exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.membership_id=flow.membership_id
    and o.state in ('due','payment_pending','failed','grace','retry_scheduled','overdue')) then
    raise exception 'An unpaid or processing payment must be resolved before recurring Stripe payments start' using errcode='22023';
  end if;
  if exists(select 1 from public.club_existing_member_payment_flows f where f.organisation_id=p_organisation_id and f.membership_id=flow.membership_id
    and f.action_kind='card_setup' and f.id<>flow.id and f.state in ('subscription_pending','active')) then
    raise exception 'Another recurring payment setup is already active' using errcode='23505';
  end if;
  if flow.state='method_authorized' then
    update public.club_existing_member_payment_flows set state='subscription_pending',collection_stop_evidence='Member authorised R12 Stripe collection from the existing verified due date; current arrangement has no provider subscription.',updated_at=now()
      where id=flow.id returning * into flow;
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'member.stripe_recurring_payment_authorised','club_membership',flow.membership_id,
      jsonb_build_object('flow_id',flow.id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,'next_due_at',flow.next_due_at,'immediate_charge',false));
  return jsonb_build_object('flow_id',flow.id,'membership_id',flow.membership_id,'customer_id',flow.customer_id,'stripe_customer_id',flow.stripe_customer_id,
    'stripe_payment_method_id',flow.stripe_payment_method_id,'amount_minor',flow.amount_minor,'currency',flow.currency,'frequency',flow.frequency,
    'next_due_at',flow.next_due_at,'state',flow.state,'stripe_checkout_session_id',flow.stripe_checkout_session_id,'checkout_url',flow.checkout_url);
end; $$;
revoke all on function public.club_prepare_my_madhouse_stripe_subscription_activation(uuid,uuid) from public,anon;
grant execute on function public.club_prepare_my_madhouse_stripe_subscription_activation(uuid,uuid) to authenticated;

create or replace function public.club_list_my_madhouse_stripe_flows(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_customer_id uuid;
begin
  if auth.uid() is null or not exists(select 1 from public.club_organisations o where o.id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym') then
    raise exception 'Madhouse payment details are unavailable' using errcode='42501';
  end if;
  select c.id into v_customer_id from public.club_customers c where c.organisation_id=p_organisation_id and c.user_id=auth.uid() and c.status='member';
  if v_customer_id is null then raise exception 'A linked Madhouse member account is required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',f.id,'membership_id',f.membership_id,'state',f.state,'action_kind',f.action_kind,'checkout_url',case when f.state='pending' then f.checkout_url end,
    'payment_method_type',f.stripe_payment_method_type,'card_brand',f.stripe_payment_method_brand,'card_last4',f.stripe_payment_method_last4,
    'card_exp_month',f.stripe_card_exp_month,'card_exp_year',f.stripe_card_exp_year,'created_at',f.created_at,'updated_at',f.updated_at)
    order by f.created_at desc) from public.club_existing_member_payment_flows f
    where f.organisation_id=p_organisation_id and f.customer_id=v_customer_id and f.action_kind='card_setup'
      and f.state in ('pending','method_authorized','subscription_pending','active','replaced','expired','failed','cancelled')),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_my_madhouse_stripe_flows(uuid) from public,anon;
grant execute on function public.club_list_my_madhouse_stripe_flows(uuid) to authenticated;

do $postflight$
begin
  if not has_function_privilege('authenticated','public.club_prepare_my_madhouse_stripe_card_setup(uuid,uuid,uuid,text)','execute')
    or not has_function_privilege('authenticated','public.club_prepare_my_madhouse_stripe_subscription_activation(uuid,uuid)','execute')
    or not has_function_privilege('service_role','public.club_link_my_madhouse_stripe_customer(uuid,uuid,uuid,uuid,text)','execute')
    or has_function_privilege('anon','public.club_prepare_my_madhouse_stripe_card_setup(uuid,uuid,uuid,text)','execute')
    or has_function_privilege('anon','public.club_prepare_my_madhouse_stripe_subscription_activation(uuid,uuid)','execute') then
    raise exception 'Madhouse member payment setup privileges are invalid';
  end if;
end;
$postflight$;

commit;
