-- Authenticated repeat Madhouse passes and card-funded stored-value top-ups.
-- Provider events remain signed and are credited/reversed only by service_role.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_payment_access_suspensions') is null
     or to_regclass('public.club_madhouse_health_screening_records') is null
     or to_regclass('public.club_balance_accounts') is null
     or to_regclass('public.club_balance_entries') is null
     or to_regclass('public.club_balance_holds') is null
     or to_regclass('public.club_payment_attempts') is null
     or to_regclass('public.club_commerce_products') is null
     or to_regclass('public.club_orders') is null
     or to_regclass('public.club_payments') is null
     or to_regclass('public.club_audit_events') is null
     or to_regclass('public.club_madhouse_join_agreement_snapshots') is null
     or to_regclass('public.club_member_notification_intents') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_prepare_stripe_membership_attempt(uuid,text)') is null
     or to_regprocedure('public.club_queue_madhouse_join_welcome()') is null
     or to_regprocedure('public.club_create_commerce_order(uuid,uuid,uuid,text,text,jsonb,text)') is null
     or to_regprocedure('public.club_reserve_order_stock(uuid)') is null
     or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
     or to_regprocedure('public.club_bind_stripe_commerce_account(uuid,text)') is null
     or to_regprocedure('public.club_store_stripe_commerce_session(uuid,text,text,text)') is null
     or to_regprocedure('public.club_abort_stripe_commerce_attempt(uuid,text)') is null
     or not exists(select 1 from public.club_organisations where lower(slug)='madhouse-gym' and active) then
    raise exception 'Madhouse repeat pass and Balance prerequisites are missing';
  end if;
end;
$preflight$;

alter table public.club_membership_join_requests
  add column if not exists madhouse_repeat_pass boolean not null default false;
alter table public.club_madhouse_health_screening_records
  add column if not exists circumstances_changed boolean not null default false;
do $stripe_gate$
declare fn text; old_guard text:='select * into o from public.club_organisations where id=r.organisation_id and active and member_joinable;';
    new_guard text:='select * into o from public.club_organisations where id=r.organisation_id and active and (member_joinable or r.madhouse_repeat_pass);';
begin
 fn:=pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure);
 if position(old_guard in fn)>0 then fn:=replace(fn,old_guard,new_guard);
 elsif position(new_guard in fn)=0 then raise exception 'Stripe join gate differs from the reviewed definition'; end if;
 execute fn;
end;
$stripe_gate$;
do $welcome_guard$
declare fn text; old_terms text; new_terms text; old_snapshot text; new_snapshot text;
begin
  if to_regprocedure('public.club_queue_madhouse_join_welcome()') is null then raise exception 'Madhouse welcome trigger function is missing'; end if;
  fn:=pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure);
  old_terms:='if new.terms_accepted_at is null or new.membership_terms_version is null then'||E'\n    raise exception ''Madhouse joining cannot complete without the recorded accepted agreement'' using errcode=''23514'';'||E'\n  end if;';
  new_terms:='if not new.madhouse_repeat_pass and (new.terms_accepted_at is null or new.membership_terms_version is null) then'||E'\n    raise exception ''Madhouse joining cannot complete without the recorded accepted agreement'' using errcode=''23514'';'||E'\n  end if;';
  old_snapshot:='if not found or v_agreement.agreement_version is distinct from new.membership_terms_version'||E'\n    or v_agreement.agreement_sha256 is distinct from new.membership_terms_sha256 then'||E'\n    raise exception ''Madhouse joining cannot complete without the matching immutable agreement snapshot'' using errcode=''23514'';'||E'\n  end if;';
  new_snapshot:='if not new.madhouse_repeat_pass and (not found or v_agreement.agreement_version is distinct from new.membership_terms_version'||E'\n    or v_agreement.agreement_sha256 is distinct from new.membership_terms_sha256) then'||E'\n    raise exception ''Madhouse joining cannot complete without the matching immutable agreement snapshot'' using errcode=''23514'';'||E'\n  end if;';
  if position(old_terms in fn)>0 then fn:=replace(fn,old_terms,new_terms);
  elsif position(new_terms in fn)=0 then raise exception 'Madhouse agreement guard differs from the reviewed definition'; end if;
  if position(old_snapshot in fn)>0 then fn:=replace(fn,old_snapshot,new_snapshot);
  elsif position(new_snapshot in fn)=0 then raise exception 'Madhouse immutable agreement guard differs from the reviewed definition'; end if;
  execute fn;
end;
$welcome_guard$;
do $welcome_payload$
declare fn text; old_fragment text:='''nextPaymentAt'',v_next_payment_at,''accessUrl'',''/member-hub/access'''; new_fragment text:='''nextPaymentAt'',v_next_payment_at,''repeatPass'',new.madhouse_repeat_pass,''accessUrl'',''/member-hub/access''';
begin
 fn:=pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure);
 if position(old_fragment in fn)>0 then fn:=replace(fn,old_fragment,new_fragment);
 elsif position(new_fragment in fn)=0 then raise exception 'Madhouse welcome payload differs from reviewed definition'; end if;
 execute fn;
end;
$welcome_payload$;
create unique index if not exists club_madhouse_repeat_pass_active_idempotency_uq
  on public.club_membership_join_requests(organisation_id,user_id,idempotency_key)
  where madhouse_repeat_pass;

create or replace function public.club_get_my_madhouse_health_screening_status(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_last timestamptz;
begin
 if v_user is null or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym')
   or not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user)))
   or not exists(select 1 from public.club_customers where organisation_id=p_organisation_id and user_id=v_user) then
   return jsonb_build_object('eligible',false,'due',false);
 end if;
 select max(completed_at) into v_last from public.club_madhouse_health_screening_records
  where organisation_id=p_organisation_id and user_id=v_user and consent_withdrawn_at is null;
 return jsonb_build_object('eligible',true,'last_completed_at',v_last,'due',v_last is null or v_last<now()-interval '365 days');
end; $$;

create or replace function public.club_list_my_madhouse_repeat_pass_options(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_customer uuid; v_eligible boolean:=false; v_reason text;
begin
  if v_user is null or not exists(select 1 from auth.users where id=v_user and email_confirmed_at is not null)
    or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then
    return jsonb_build_object('eligible',false,'reason','account');
  end if;
  select c.id into v_customer from public.club_customers c where c.organisation_id=p_organisation_id and c.user_id=v_user;
  if v_customer is null or not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and (h.user_id=v_user or h.customer_id=v_customer))
    then return jsonb_build_object('eligible',false,'reason','history'); end if;
  if exists(select 1 from public.club_customers c where c.id=v_customer and c.organisation_id=p_organisation_id
      and coalesce((to_jsonb(c)->>'acceptance_test')::boolean,false)) then
    return jsonb_build_object('eligible',false,'reason','synthetic_acceptance_test');
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user)) and m.status='active'
        and (m.ends_at is null or m.ends_at>now()) and (p.billing='recurring' or p.duration_days is null or p.duration_days>7)) then
    return jsonb_build_object('eligible',false,'reason','active_full_membership');
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user)) and m.status='active' and m.ends_at>now()
        and exists(select 1 from public.club_products p where p.id=m.product_id and p.organisation_id=m.organisation_id and p.duration_days in (1,7))) then
    return jsonb_build_object('eligible',false,'reason','pass_already_active');
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      join public.club_membership_payment_access_suspensions s on s.membership_id=m.id and s.organisation_id=m.organisation_id and s.active
      where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user))) then
    return jsonb_build_object('eligible',false,'reason','restricted');
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user)) and m.status in ('suspended','banned'))
    or exists(select 1 from public.club_members where organisation_id=p_organisation_id and user_id=v_user and active=false) then
    return jsonb_build_object('eligible',false,'reason','restricted');
  end if;
  select exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      where h.organisation_id=p_organisation_id and (h.user_id=v_user or exists(select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=v_user))
        and ((p.duration_days in (1,7)) or ((p.billing='recurring' or p.duration_days is null or p.duration_days>7) and m.ends_at is not null and m.ends_at<=now())))
    into v_eligible;
  if not v_eligible then return jsonb_build_object('eligible',false,'reason','history'); end if;
  if exists(select 1 from public.club_membership_join_requests j where j.organisation_id=p_organisation_id and j.user_id=v_user
      and j.status not in ('completed','cancelled','active') and j.upfront_payment_state not in ('failed','cancelled','refunded')) then
    return jsonb_build_object('eligible',false,'reason','pending_purchase');
  end if;
  return jsonb_build_object('eligible',true,'customer_id',v_customer,
    'products',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'price_minor',p.price_minor,'duration_days',p.duration_days) order by p.duration_days),'[]'::jsonb)
      from public.club_products p where p.organisation_id=p_organisation_id and p.kind='membership' and p.sellable and p.archived_at is null
        and p.billing<>'recurring' and p.duration_days in (1,7) and p.price_minor=case when p.duration_days=1 then 500 else 1200 end
        and not exists(select 1 from public.club_membership_initial_charges f where f.organisation_id=p.organisation_id and f.product_id=p.id and f.charge_type='joining_fee' and f.active and f.required and f.amount_minor>0)
        and exists(select 1 from public.club_product_entitlements e where e.product_id=p.id and e.organisation_id=p_organisation_id and e.entitlement_key='gym_access'
          and (e.scope in ('organisation','future_locations') or (e.scope='locations' and cardinality(coalesce(e.location_ids,'{}'::uuid[]))=(select count(*) from public.club_locations l where l.organisation_id=p_organisation_id and l.active) and not exists(select 1 from public.club_locations l where l.organisation_id=p_organisation_id and l.active and not (l.id=any(coalesce(e.location_ids,'{}'::uuid[])))))))));
end; $$;

create or replace function public.club_prepare_madhouse_repeat_pass(p_organisation_id uuid,p_product_id uuid,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_customer public.club_customers%rowtype; v_product public.club_products%rowtype; v_request public.club_membership_join_requests%rowtype; v_check jsonb; v_email text;
begin
  if v_user is null or nullif(btrim(p_idempotency_key),'') is null or length(p_idempotency_key)>160 then raise exception 'Pass purchase is unavailable' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organisation_id::text||':'||v_user::text,0));
  select * into v_request from public.club_membership_join_requests
    where organisation_id=p_organisation_id and user_id=v_user and idempotency_key=btrim(p_idempotency_key) for update;
  if found then
    if not v_request.madhouse_repeat_pass or v_request.product_id is distinct from p_product_id then
      raise exception 'Pass retry key does not match the purchase' using errcode='23505';
    end if;
    select * into v_customer from public.club_customers
      where id=v_request.customer_id and organisation_id=p_organisation_id and user_id=v_user;
    select * into v_product from public.club_products
      where id=v_request.product_id and organisation_id=p_organisation_id;
    if v_customer.id is null or v_product.id is null then
      raise exception 'Saved pass purchase is incomplete' using errcode='23514';
    end if;
    return jsonb_build_object('request',to_jsonb(v_request),'product',to_jsonb(v_product),'customer',to_jsonb(v_customer));
  end if;
  select * into v_request from public.club_membership_join_requests
    where organisation_id=p_organisation_id and user_id=v_user and madhouse_repeat_pass
      and idempotency_key<>btrim(p_idempotency_key)
      and status not in ('completed','cancelled','active')
      and upfront_payment_state not in ('failed','cancelled','refunded')
    order by created_at desc limit 1 for update;
  if found then
    if v_request.product_id is distinct from p_product_id then
      raise exception 'Finish the existing Madhouse pass checkout before choosing another pass' using errcode='40001';
    end if;
    select * into v_customer from public.club_customers
      where id=v_request.customer_id and organisation_id=p_organisation_id and user_id=v_user;
    select * into v_product from public.club_products
      where id=v_request.product_id and organisation_id=p_organisation_id;
    if v_customer.id is null or v_product.id is null then
      raise exception 'Saved pass purchase is incomplete' using errcode='23514';
    end if;
    return jsonb_build_object('request',to_jsonb(v_request),'product',to_jsonb(v_product),'customer',to_jsonb(v_customer));
  end if;
  v_check:=public.club_list_my_madhouse_repeat_pass_options(p_organisation_id);
  if v_check->>'eligible'<>'true' or v_check->>'customer_id' is null then raise exception 'This account is not eligible to buy a Madhouse pass' using errcode='42501'; end if;
  select * into v_customer from public.club_customers where id=(v_check->>'customer_id')::uuid and organisation_id=p_organisation_id and user_id=v_user for update;
  if coalesce((to_jsonb(v_customer)->>'acceptance_test')::boolean,false) then
    raise exception 'Synthetic acceptance accounts cannot start paid purchases' using errcode='42501';
  end if;
  select * into v_product from public.club_products p where p.id=p_product_id and p.organisation_id=p_organisation_id and p.kind='membership'
    and p.sellable and p.archived_at is null and p.billing<>'recurring' and p.duration_days in (1,7)
    and p.price_minor=case when p.duration_days=1 then 500 else 1200 end
    and exists(select 1 from public.club_product_entitlements e where e.product_id=p.id and e.organisation_id=p_organisation_id and e.entitlement_key='gym_access'
      and (e.scope in ('organisation','future_locations') or (e.scope='locations' and cardinality(coalesce(e.location_ids,'{}'::uuid[]))=(select count(*) from public.club_locations l where l.organisation_id=p_organisation_id and l.active) and not exists(select 1 from public.club_locations l where l.organisation_id=p_organisation_id and l.active and not (l.id=any(coalesce(e.location_ids,'{}'::uuid[])))))))
    and not exists(select 1 from public.club_membership_initial_charges f where f.organisation_id=p_organisation_id and f.product_id=p.id and f.charge_type='joining_fee' and f.active and f.required and f.amount_minor>0)
    for share;
  if not found then raise exception 'The selected Madhouse pass is not currently available at its approved price' using errcode='22023'; end if;
  if not exists(select 1 from public.club_madhouse_health_screening_records r where r.organisation_id=p_organisation_id and r.user_id=v_user and r.completed_at>=now()-interval '365 days' and r.consent_withdrawn_at is null) then
    raise exception 'Complete the current exercise readiness screening before purchasing another pass' using errcode='42501'; end if;
  select email into v_email from auth.users where id=v_user and email_confirmed_at is not null;
  if v_email is null then raise exception 'Confirm your account email before buying a pass' using errcode='42501'; end if;
  insert into public.club_membership_join_requests(organisation_id,user_id,customer_id,product_id,status,idempotency_key,
    payment_method,payment_state,payment_provider,checkout_kind,joining_fee_minor,first_period_minor,upfront_amount_minor,
    upfront_provider,upfront_payment_state,recurring_authority_state,madhouse_repeat_pass,last_activity_at,reminder_eligible_at)
  values(p_organisation_id,v_user,v_customer.id,v_product.id,'payment_required',btrim(p_idempotency_key),'card','unavailable','stripe',
    case when v_product.duration_days=1 then 'day_pass' else 'week_pass' end,0,v_product.price_minor,v_product.price_minor,'stripe','unavailable','not_required',true,now(),now()+interval '24 hours') returning * into v_request;
  update public.club_membership_join_requests set membership_terms_version=null,membership_terms_url=null,membership_terms_sha256=null,
    terms_accepted_at=null,privacy_notice_url=null where id=v_request.id returning * into v_request;
  return jsonb_build_object('request',to_jsonb(v_request),'product',to_jsonb(v_product),'customer',to_jsonb(v_customer));
end; $$;

create table if not exists public.club_balance_card_topup_attempts (
  id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  account_id uuid not null, customer_id uuid not null, user_id uuid not null references auth.users(id) on delete restrict,
  amount_minor integer not null check(amount_minor between 500 and 50000), currency text not null default 'GBP' check(currency='GBP'),
  stripe_account_id text, checkout_session_id text, payment_intent_id text, status text not null default 'pending' check(status in ('pending','paid','failed','expired','refunded','disputed','reversal_due')),
  reversal_due_minor integer not null default 0 check(reversal_due_minor>=0), reversed_minor integer not null default 0 check(reversed_minor>=0), idempotency_key text not null, created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(organisation_id,idempotency_key), unique(stripe_account_id,checkout_session_id),
  foreign key(account_id,organisation_id) references public.club_balance_accounts(id,organisation_id),
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id)
);
create table if not exists public.club_balance_card_topup_events (
  id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  attempt_id uuid not null references public.club_balance_card_topup_attempts(id) on delete restrict,
  provider_event_key text not null, event_type text not null check(event_type in ('pending','paid','failed','expired','refunded','dispute_opened','dispute_won','dispute_lost')),
  stripe_account_id text not null, amount_minor integer not null check(amount_minor>=0), currency text not null, created_at timestamptz not null default now(), unique(stripe_account_id,provider_event_key)
);
alter table public.club_balance_accounts add column if not exists stripe_dispute_suspension_attempt_ids uuid[] not null default '{}'::uuid[];
alter table public.club_balance_card_topup_attempts enable row level security;
alter table public.club_balance_card_topup_events enable row level security;
revoke all on public.club_balance_card_topup_attempts,public.club_balance_card_topup_events from public,anon,authenticated;
grant select on public.club_balance_card_topup_attempts to authenticated;
do $policy$ begin
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='club_balance_card_topup_attempts' and policyname='club_balance_card_topup_self_select') then
  create policy club_balance_card_topup_self_select on public.club_balance_card_topup_attempts for select to authenticated using(user_id=auth.uid());
 end if;
end $policy$;
grant all on public.club_balance_card_topup_attempts,public.club_balance_card_topup_events to service_role;

create or replace function public.club_begin_madhouse_balance_card_topup(p_organisation_id uuid,p_customer_id uuid,p_amount_minor integer,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_customer public.club_customers%rowtype; v_account public.club_balance_accounts%rowtype; v_attempt public.club_balance_card_topup_attempts%rowtype; v_staff boolean;
begin
  if v_user is null or p_amount_minor not in (500,1000,2000,5000,10000) or nullif(btrim(p_idempotency_key),'') is null or length(p_idempotency_key)>160
    or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Balance top-up is unavailable' using errcode='22023'; end if;
  v_staff:=coalesce(public.club_capability_allowed(p_organisation_id,v_user,'payments.record_cash'),false);
  select * into v_customer from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id for update;
  if not found or v_customer.user_id is null
    or (not v_staff and v_customer.user_id is distinct from v_user)
    or coalesce((to_jsonb(v_customer)->>'acceptance_test')::boolean,false)
    or not exists(select 1 from auth.users where id=v_customer.user_id and email_confirmed_at is not null) then
    raise exception 'Balance owner could not be verified' using errcode='42501';
  end if;
  select * into v_account from public.club_balance_accounts where organisation_id=p_organisation_id and customer_id=p_customer_id for update;
  if not found then insert into public.club_balance_accounts(organisation_id,customer_id,user_id,currency) values(p_organisation_id,p_customer_id,v_customer.user_id,'GBP') returning * into v_account; end if;
  if v_account.status<>'active' or v_account.currency<>'GBP' then raise exception 'Balance account is not available' using errcode='42501'; end if;
  select * into v_attempt from public.club_balance_card_topup_attempts where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key) for update;
  if found then if v_attempt.customer_id<>p_customer_id or v_attempt.amount_minor<>p_amount_minor then raise exception 'Top-up retry does not match the saved request' using errcode='23505'; end if; return to_jsonb(v_attempt); end if;
 select * into v_attempt from public.club_balance_card_topup_attempts
   where account_id=v_account.id and status='pending' order by created_at desc limit 1 for update;
 if found then
   if v_attempt.amount_minor is distinct from p_amount_minor then
     raise exception 'Finish or cancel the pending card top-up before changing its amount' using errcode='40001';
   end if;
   return to_jsonb(v_attempt);
 end if;
  insert into public.club_balance_card_topup_attempts(organisation_id,account_id,customer_id,user_id,amount_minor,idempotency_key,created_by)
    values(p_organisation_id,v_account.id,p_customer_id,v_customer.user_id,p_amount_minor,btrim(p_idempotency_key),v_user) returning * into v_attempt;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata) values(p_organisation_id,v_user,case when v_staff then 'staff' else 'member' end,'balance.card_topup_started','balance_card_topup',v_attempt.id,jsonb_build_object('amount_minor',p_amount_minor,'customer_id',p_customer_id,'staff_started',v_staff));
  return to_jsonb(v_attempt);
end; $$;

create or replace function public.club_store_madhouse_balance_card_topup_session(p_attempt_id uuid,p_account_id text,p_session_id text,p_payment_intent_id text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_balance_card_topup_attempts%rowtype;
begin
 if auth.role()<>'service_role' or p_account_id !~ '^acct_[A-Za-z0-9]+$' or p_session_id !~ '^cs_(live|test)_[A-Za-z0-9]+$' then raise exception 'Stripe top-up session invalid' using errcode='42501'; end if;
 select * into r from public.club_balance_card_topup_attempts where id=p_attempt_id for update;
 if not found or r.status<>'pending' then raise exception 'Top-up attempt unavailable' using errcode='P0002'; end if;
 if r.stripe_account_id is not null and r.stripe_account_id<>p_account_id then raise exception 'Top-up merchant changed' using errcode='42501'; end if;
 update public.club_balance_card_topup_attempts set stripe_account_id=p_account_id,checkout_session_id=p_session_id,payment_intent_id=coalesce(p_payment_intent_id,payment_intent_id),updated_at=now() where id=r.id returning * into r;
 return to_jsonb(r);
end; $$;

create or replace function public.club_record_madhouse_balance_card_topup_event(p_attempt_id uuid,p_event_id text,p_event_type text,p_account_id text,p_session_id text,p_payment_intent_id text,p_amount_minor integer,p_refunded_minor integer,p_currency text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_balance_card_topup_attempts%rowtype; a public.club_balance_accounts%rowtype; v_balance integer; v_customer_funded_available integer; v_recoverable integer; v_reversal integer:=0; v_credit integer:=0; v_credit_exists boolean:=false; v_entry public.club_balance_entries%rowtype;
begin
 if auth.role()<>'service_role' or p_event_id !~ '^evt_[A-Za-z0-9]+$' or p_account_id !~ '^acct_[A-Za-z0-9]+$'
  or p_event_type not in ('pending','paid','failed','expired','refunded','dispute_opened','dispute_won','dispute_lost') then raise exception 'Stripe top-up event invalid' using errcode='42501'; end if;
 select * into r from public.club_balance_card_topup_attempts where id=p_attempt_id for update;
 if not found or r.stripe_account_id is distinct from p_account_id or r.checkout_session_id is distinct from p_session_id
    or (r.payment_intent_id is not null and p_payment_intent_id is distinct from r.payment_intent_id)
    or p_currency is distinct from 'GBP' then raise exception 'Stripe top-up event does not match its payment attempt' using errcode='42501'; end if;
 if exists(select 1 from public.club_balance_card_topup_events where stripe_account_id=p_account_id and provider_event_key=p_event_id) then return jsonb_build_object('duplicate',true,'attempt_id',r.id); end if;
 if p_event_type in ('paid','failed','refunded','dispute_opened','dispute_won','dispute_lost') and p_amount_minor is distinct from r.amount_minor then raise exception 'Stripe top-up event amount does not match the saved attempt' using errcode='23514'; end if;
 if p_event_type='refunded' and (p_refunded_minor is null or p_refunded_minor<0 or p_refunded_minor>r.amount_minor) then raise exception 'Stripe top-up refunded amount is invalid' using errcode='23514'; end if;
 insert into public.club_balance_card_topup_events(organisation_id,attempt_id,provider_event_key,event_type,stripe_account_id,amount_minor,currency)
  values(r.organisation_id,r.id,p_event_id,p_event_type,p_account_id,coalesce(p_amount_minor,0),p_currency);
 update public.club_balance_card_topup_attempts set payment_intent_id=coalesce(payment_intent_id,p_payment_intent_id),updated_at=now() where id=r.id returning * into r;
 if p_event_type='paid' and not exists(select 1 from public.club_balance_entries where organisation_id=r.organisation_id and idempotency_key='stripe-balance-topup:'||r.id) then
   select * into a from public.club_balance_accounts where id=r.account_id for update;
   if not found then raise exception 'Top-up Balance account is unavailable' using errcode='55000'; end if;
   v_credit:=greatest(0,r.amount_minor-r.reversed_minor);
   v_balance:=coalesce((select sum(amount_delta_minor) from public.club_balance_entries where account_id=a.id),0);
   if v_credit>0 then
     insert into public.club_balance_entries(account_id,organisation_id,entry_type,amount_delta_minor,balance_after_minor,actor_user_id,reason,idempotency_key)
      values(a.id,r.organisation_id,'top_up',v_credit,v_balance+v_credit,r.created_by,'Stripe card-funded Madhouse Balance top-up','stripe-balance-topup:'||r.id);
   end if;
   update public.club_balance_card_topup_attempts set status=case when status in ('disputed','reversal_due','refunded') then status else 'paid' end,updated_at=now() where id=r.id;
 elsif p_event_type in ('failed','expired') and r.status='pending' then update public.club_balance_card_topup_attempts set status=p_event_type,updated_at=now() where id=r.id;
 elsif p_event_type in ('refunded','dispute_lost') then
   v_reversal:=case when p_event_type='dispute_lost' then greatest(0,r.amount_minor-r.reversed_minor) else greatest(0,least(r.amount_minor,coalesce(p_refunded_minor,p_amount_minor,0))-r.reversed_minor) end;
   select exists(select 1 from public.club_balance_entries where organisation_id=r.organisation_id and idempotency_key='stripe-balance-topup:'||r.id) into v_credit_exists;
   if v_reversal>0 and v_credit_exists then
     select * into a from public.club_balance_accounts where id=r.account_id for update;
     v_balance:=coalesce((select sum(amount_delta_minor) from public.club_balance_entries where account_id=a.id),0);
     select greatest(0,coalesce(sum(case
       when entry_type in ('top_up','refund') and amount_delta_minor>0 then amount_delta_minor
       when entry_type in ('purchase','manual_debit','adjustment','expiry') and amount_delta_minor<0 then amount_delta_minor
       else 0 end),0))::integer
       into v_customer_funded_available
       from public.club_balance_entries where account_id=a.id;
     v_recoverable:=least(v_reversal,v_balance,v_customer_funded_available);
     if v_recoverable>0 then
         insert into public.club_balance_entries(account_id,organisation_id,entry_type,amount_delta_minor,balance_after_minor,actor_user_id,reason,idempotency_key)
          values(a.id,r.organisation_id,'adjustment',-v_recoverable,v_balance-v_recoverable,r.created_by,'Stripe Balance top-up refund or chargeback','stripe-balance-reversal:'||p_event_id);
     end if;
     if v_recoverable<v_reversal then
       update public.club_balance_accounts set status='suspended',updated_at=now() where id=a.id;
       update public.club_balance_card_topup_attempts set reversal_due_minor=reversal_due_minor+(v_reversal-v_recoverable),reversed_minor=reversed_minor+v_reversal,status='reversal_due',updated_at=now() where id=r.id returning * into r;
     else
       update public.club_balance_card_topup_attempts set reversed_minor=reversed_minor+v_reversal where id=r.id returning * into r;
     end if;
   elsif v_reversal>0 then
     -- Reversal arrived before the paid event. Record the cumulative reversal,
     -- then a late paid event credits only the net amount (or zero).
     update public.club_balance_card_topup_attempts set reversed_minor=reversed_minor+v_reversal,
       status=case when p_event_type='dispute_lost' or reversed_minor+v_reversal>=amount_minor then 'refunded' else status end,
       updated_at=now() where id=r.id returning * into r;
   end if;
   if r.status='reversal_due' then
     update public.club_balance_card_topup_attempts set status='reversal_due',updated_at=now() where id=r.id;
   elsif p_event_type='refunded' and r.reversed_minor>=r.amount_minor then
     update public.club_balance_card_topup_attempts set status='refunded',updated_at=now() where id=r.id;
   elsif p_event_type='dispute_lost' and v_credit_exists then
     update public.club_balance_card_topup_attempts set status='disputed',updated_at=now() where id=r.id;
   end if;
 elsif p_event_type='dispute_opened' then
   update public.club_balance_accounts set status='suspended',stripe_dispute_suspension_attempt_ids=case when status='active' then array[r.id]::uuid[] when cardinality(stripe_dispute_suspension_attempt_ids)>0 and not (r.id=any(stripe_dispute_suspension_attempt_ids)) then array_append(stripe_dispute_suspension_attempt_ids,r.id) else stripe_dispute_suspension_attempt_ids end,updated_at=now() where id=r.account_id;
   update public.club_balance_card_topup_attempts set status='disputed',updated_at=now() where id=r.id;
 elsif p_event_type='dispute_won' then
   update public.club_balance_card_topup_attempts set status='paid',updated_at=now() where id=r.id and reversal_due_minor=0;
   update public.club_balance_accounts set stripe_dispute_suspension_attempt_ids=array_remove(stripe_dispute_suspension_attempt_ids,r.id),status=case when array_remove(stripe_dispute_suspension_attempt_ids,r.id)='{}'::uuid[] then 'active' else status end,updated_at=now() where id=r.account_id and r.id=any(stripe_dispute_suspension_attempt_ids);
 end if;
 insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata) values(r.organisation_id,r.created_by,'service_role','balance.card_topup_event_recorded','balance_card_topup',r.id,jsonb_build_object('event_id',p_event_id,'event_type',p_event_type,'reversal_minor',v_reversal));
 return jsonb_build_object('attempt_id',r.id,'status',(select status from public.club_balance_card_topup_attempts where id=r.id),'reversal_minor',v_reversal);
end; $$;

create or replace function public.club_begin_staff_stripe_commerce_split_attempt(
 p_organisation_id uuid,p_location_id uuid,p_customer_id uuid,p_items jsonb,p_balance_minor integer,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_order_json jsonb; v_order public.club_orders%rowtype; v_customer public.club_customers%rowtype; v_account public.club_balance_accounts%rowtype;
 v_attempt public.club_payment_attempts%rowtype; v_existing_attempt public.club_payment_attempts%rowtype;
 v_total integer:=0; v_available integer; v_line record;
begin
 if auth.uid() is null or nullif(btrim(p_idempotency_key),'') is null or length(p_idempotency_key)>160
  or p_balance_minor is null or p_balance_minor<0 or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>30
  or public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') is not true
  or not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym')
  or public.club_location_authorized(p_organisation_id,p_location_id) is not true then raise exception 'Staff card checkout is not permitted' using errcode='42501'; end if;
 select * into v_customer from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id and user_id is not null for update;
 if not found or coalesce((to_jsonb(v_customer)->>'acceptance_test')::boolean,false)
   or not exists(select 1 from auth.users where id=v_customer.user_id and email_confirmed_at is not null) then raise exception 'Choose a linked member with a confirmed account' using errcode='42501'; end if;
 for v_line in select (x->>'product_id')::uuid product_id,(x->>'quantity')::integer quantity from jsonb_array_elements(p_items) x loop
   if v_line.quantity is null or v_line.quantity not between 1 and 50 or not exists(select 1 from public.club_commerce_products p where p.id=v_line.product_id and p.organisation_id=p_organisation_id and p.active and p.stripe_merchant_entity='madhouse_products_services' and p.stripe_product_id is not null and p.stripe_price_id is not null and 'online'=any(p.sales_channels)) then
     raise exception 'Every staff checkout item must have an active Products and Services route' using errcode='22023'; end if;
   select v_total+(p.sell_price_minor*v_line.quantity) into v_total from public.club_commerce_products p where p.id=v_line.product_id and p.organisation_id=p_organisation_id;
 end loop;
 select * into v_existing_attempt from public.club_payment_attempts
  where organisation_id=p_organisation_id and idempotency_key=btrim(p_idempotency_key) for update;
 if found then
   select * into v_order from public.club_orders where id=v_existing_attempt.order_id and organisation_id=p_organisation_id for update;
   if v_order.id is null or v_order.customer_id is distinct from p_customer_id
      or v_order.total_minor is distinct from v_existing_attempt.total_minor
      or v_existing_attempt.balance_amount_minor is distinct from p_balance_minor
      or p_balance_minor>=v_order.total_minor
      or (select coalesce(jsonb_agg(jsonb_build_object('product_id',i.product_id,'quantity',i.quantity) order by i.product_id),'[]'::jsonb)
          from public.club_order_items i where i.order_id=v_order.id)
         is distinct from
         (select coalesce(jsonb_agg(jsonb_build_object('product_id',(x->>'product_id')::uuid,'quantity',(x->>'quantity')::integer) order by (x->>'product_id')::uuid),'[]'::jsonb)
          from jsonb_array_elements(p_items) x) then
     raise exception 'Staff card checkout idempotency key does not match its saved order' using errcode='23505';
   end if;
   return jsonb_build_object('order',to_jsonb(v_order),'attempt',to_jsonb(v_existing_attempt),
     'lines',(select coalesce(jsonb_agg(jsonb_build_object('product_id',p.id,'stripe_product_id',p.stripe_product_id,'stripe_price_id',p.stripe_price_id,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'currency',v_order.currency) order by i.id),'[]'::jsonb)
       from public.club_order_items i join public.club_commerce_products p on p.id=i.product_id and p.organisation_id=i.organisation_id where i.order_id=v_order.id));
 end if;
 v_order_json:=public.club_create_commerce_order(p_organisation_id,p_location_id,p_customer_id,'staff_checkout','GBP',p_items,p_idempotency_key);
 select * into v_order from public.club_orders where id=(v_order_json->'order'->>'id')::uuid for update;
 if v_order.id is null or v_order.customer_id<>p_customer_id or v_order.total_minor<>v_total or v_order.status<>'pending_payment' or p_balance_minor>=v_total then raise exception 'Staff card split differs from the authoritative order' using errcode='22023'; end if;
 if exists(select 1 from public.club_payment_attempts pa join public.club_orders old_order on old_order.id=pa.order_id and old_order.organisation_id=pa.organisation_id where pa.organisation_id=p_organisation_id and old_order.customer_id=p_customer_id and pa.status='pending') then raise exception 'A card payment is already pending for this member' using errcode='40001'; end if;
 if p_balance_minor>0 then
   select * into v_account from public.club_balance_accounts where organisation_id=p_organisation_id and customer_id=p_customer_id and status='active' for update;
   if not found then raise exception 'Member Balance is unavailable' using errcode='P0002'; end if;
   v_available:=coalesce((select sum(amount_delta_minor) from public.club_balance_entries where account_id=v_account.id),0)-coalesce((select sum(amount_minor) from public.club_balance_holds where account_id=v_account.id and status='held'),0);
   if v_available<p_balance_minor then raise exception 'Member Balance is insufficient' using errcode='22023'; end if;
 end if;
 insert into public.club_payment_attempts(organisation_id,order_id,user_id,status,external_method,total_minor,balance_amount_minor,external_amount_minor,idempotency_key,stripe_merchant_entity)
  values(p_organisation_id,v_order.id,v_customer.user_id,'pending','card',v_total,p_balance_minor,v_total-p_balance_minor,btrim(p_idempotency_key),'madhouse_products_services') returning * into v_attempt;
 if p_balance_minor>0 then insert into public.club_balance_holds(organisation_id,account_id,order_id,payment_attempt_id,amount_minor,idempotency_key)
  values(p_organisation_id,v_account.id,v_order.id,v_attempt.id,p_balance_minor,btrim(p_idempotency_key)||':balance'); end if;
 perform public.club_reserve_order_stock(v_order.id);
 return jsonb_build_object('order',to_jsonb(v_order),'attempt',to_jsonb(v_attempt),
   'lines',(select coalesce(jsonb_agg(jsonb_build_object('product_id',p.id,'stripe_product_id',p.stripe_product_id,'stripe_price_id',p.stripe_price_id,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'currency',v_order.currency) order by i.id),'[]'::jsonb) from public.club_order_items i join public.club_commerce_products p on p.id=i.product_id and p.organisation_id=i.organisation_id where i.order_id=v_order.id));
end; $$;

revoke all on function public.club_list_my_madhouse_repeat_pass_options(uuid) from public,anon;
revoke all on function public.club_get_my_madhouse_health_screening_status(uuid) from public,anon;
revoke all on function public.club_prepare_madhouse_repeat_pass(uuid,uuid,text) from public,anon;
revoke all on function public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text) from public,anon;
revoke all on function public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text) from public,anon;
revoke all on function public.club_store_madhouse_balance_card_topup_session(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text) from public,anon,authenticated;
grant execute on function public.club_list_my_madhouse_repeat_pass_options(uuid) to authenticated;
grant execute on function public.club_get_my_madhouse_health_screening_status(uuid) to authenticated;
grant execute on function public.club_prepare_madhouse_repeat_pass(uuid,uuid,text) to authenticated;
grant execute on function public.club_begin_madhouse_balance_card_topup(uuid,uuid,integer,text) to authenticated;
grant execute on function public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text) to authenticated;
grant execute on function public.club_store_madhouse_balance_card_topup_session(uuid,text,text,text) to service_role;
grant execute on function public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text) to service_role;

do $postflight$
begin
 if not has_function_privilege('authenticated','public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)','execute')
  or has_function_privilege('anon','public.club_prepare_madhouse_repeat_pass(uuid,uuid,text)','execute')
  or not has_function_privilege('authenticated','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute')
  or has_function_privilege('anon','public.club_begin_staff_stripe_commerce_split_attempt(uuid,uuid,uuid,jsonb,integer,text)','execute')
  or has_function_privilege('authenticated','public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)','execute')
  or not has_function_privilege('service_role','public.club_record_madhouse_balance_card_topup_event(uuid,text,text,text,text,text,integer,integer,text)','execute')
  or not exists(select 1 from pg_indexes where schemaname='public' and indexname='club_madhouse_repeat_pass_active_idempotency_uq')
  or position('r.madhouse_repeat_pass' in pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure))=0
  or position('new.madhouse_repeat_pass' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0
  or position('repeatPass' in pg_get_functiondef('public.club_queue_madhouse_join_welcome()'::regprocedure))=0
  or not (select relrowsecurity from pg_class where oid='public.club_balance_card_topup_attempts'::regclass)
  or not (select relrowsecurity from pg_class where oid='public.club_balance_card_topup_events'::regclass)
  or has_table_privilege('authenticated','public.club_balance_card_topup_events','select')
  or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','insert')
  or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','update')
  or has_table_privilege('authenticated','public.club_balance_card_topup_attempts','delete')
  or not has_function_privilege('service_role','public.club_store_madhouse_balance_card_topup_session(uuid,text,text,text)','execute') then
   raise exception 'Madhouse pass and card top-up security postflight failed';
 end if;
end;
$postflight$;
commit;
