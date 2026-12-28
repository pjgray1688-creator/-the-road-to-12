-- Member notification centre and authorised member payment-method projection.
begin;
set local lock_timeout='5s';
do $preflight$
begin
  if to_regclass('public.club_member_notification_intents') is null or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_billing_arrangements') is null or to_regclass('public.club_customers') is null
     or to_regclass('public.club_membership_billing_obligations') is null or to_regclass('public.club_membership_billing_retries') is null
     or to_regclass('public.club_provider_financial_transactions') is null or to_regclass('public.club_membership_shared_contracts') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_madhouse_imported_recurring_terms(uuid,uuid,uuid)') is null
     or to_regprocedure('public.club_madhouse_stripe_connect_application_verified(text,text,text)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='in_app_visible')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='seen_at') then
    raise exception 'Member notification or directory prerequisites changed';
  end if;
end;
$preflight$;
create table if not exists public.club_member_notification_preferences (
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check(category in ('orders','billing','classes','coaching','announcements')),
  email_enabled boolean not null default true,
  push_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key(organisation_id,user_id,category)
);
alter table public.club_member_notification_preferences enable row level security;
revoke all on public.club_member_notification_preferences from public,anon,authenticated;

create table if not exists public.club_membership_expected_payment_methods(
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  membership_id uuid not null,
  customer_id uuid not null,
  expected_method text not null check(expected_method in ('cash')),
  reason text not null check(length(btrim(reason)) between 8 and 500),
  confirmed_by uuid not null references auth.users(id) on delete restrict,
  confirmed_at timestamptz not null default now(),
  primary key(organisation_id,membership_id,customer_id),
  foreign key(membership_id,organisation_id) references public.club_memberships(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
alter table public.club_membership_expected_payment_methods enable row level security;
revoke all on public.club_membership_expected_payment_methods from public,anon,authenticated;
create or replace function public.club_confirm_madhouse_cash_payer(p_organisation_id uuid,p_membership_id uuid,p_customer_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; payer uuid;
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.record_cash') or length(btrim(coalesce(p_reason,''))) not between 8 and 500 then raise exception 'Cash payment method confirmation is not permitted' using errcode='42501'; end if;
 if not exists(select 1 from public.club_organisations where id=p_organisation_id and active and lower(slug)='madhouse-gym') then raise exception 'Madhouse membership is unavailable' using errcode='42501'; end if;
 select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
 if m.id is null or not exists(select 1 from public.club_membership_holders h where h.organisation_id=p_organisation_id and h.membership_id=m.id and h.customer_id=p_customer_id) then raise exception 'Customer is not an individual holder of this membership' using errcode='22023'; end if;
 select responsible_payer_customer_id into payer from public.club_membership_shared_contracts where organisation_id=p_organisation_id and membership_id=m.id;
 if payer is not null and payer<>p_customer_id then raise exception 'Only the designated household payer can confirm its expected payment method' using errcode='22023'; end if;
 if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=p_organisation_id and a.membership_id=m.id and a.provider_type in ('stripe','gocardless') and (a.state='active' or coalesce(a.provider_authority_state,'unknown') not in ('cancelled','expired','failed','replaced'))) then
  raise exception 'A live Stripe or GoCardless arrangement requires explicit provider review before changing expected payment method' using errcode='55000'; end if;
 insert into public.club_membership_expected_payment_methods(organisation_id,membership_id,customer_id,expected_method,reason,confirmed_by)
 values(p_organisation_id,m.id,p_customer_id,'cash',btrim(p_reason),auth.uid())
 on conflict(organisation_id,membership_id,customer_id) do update set expected_method='cash',reason=excluded.reason,confirmed_by=excluded.confirmed_by,confirmed_at=now();
 insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,reason,metadata)
 values(p_organisation_id,auth.uid(),'membership_cash_payer_confirmed','club_membership',m.id,btrim(p_reason),jsonb_build_object('customer_id',p_customer_id,'historical_provider_records_preserved',true,'external_arrangement_changed',false)) on conflict do nothing;
 return jsonb_build_object('confirmed',true,'expected_method','cash','membership_id',m.id,'customer_id',p_customer_id);
end; $$;
revoke all on function public.club_confirm_madhouse_cash_payer(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.club_confirm_madhouse_cash_payer(uuid,uuid,uuid,text) to authenticated;

-- A manually confirmed cash payer is never auto-matched to later provider
-- receipts. Provider identity and historical ledger rows remain untouched.
create or replace function public.club_is_verified_imported_stripe_membership_payment(p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid,p_stripe_account_id text,p_connect_application_id text)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select not exists(select 1 from public.club_membership_expected_payment_methods e where e.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and e.membership_id=p_membership_id and e.customer_id=p_customer_id and e.expected_method='cash')
  and exists(select 1 from public.club_provider_financial_transactions tx where tx.id=p_provider_transaction_id and tx.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and tx.provider_type='stripe' and tx.provider_account_key in ('madhouse_franchise','madhouse_products_services') and public.club_madhouse_stripe_connect_application_verified(tx.provider_account_key,p_stripe_account_id,p_connect_application_id) and exists(select 1 from public.club_madhouse_imported_recurring_terms(tx.id,p_membership_id,p_customer_id)))
$$;
alter function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) owner to postgres;
revoke all on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.club_is_verified_imported_stripe_membership_payment(uuid,uuid,uuid,text,text) to service_role;
create or replace function public.club_madhouse_imported_payment_evidence(p_provider_transaction_id uuid,p_membership_id uuid,p_customer_id uuid,p_provider_evidence jsonb)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select not exists(select 1 from public.club_membership_expected_payment_methods e where e.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and e.membership_id=p_membership_id and e.customer_id=p_customer_id and e.expected_method='cash')
  and (exists(select 1 from public.club_madhouse_imported_recurring_terms(p_provider_transaction_id,p_membership_id,p_customer_id)) and exists(select 1 from public.club_provider_financial_transactions tx where tx.id=p_provider_transaction_id and tx.provider_type='gocardless' and tx.provider_account_key in ('carlton','rotherham') and tx.provider_mandate_reference is not null and tx.provider_mandate_reference=p_provider_evidence->>'mandate_reference' and tx.provider_customer_reference=p_provider_evidence->>'provider_customer_reference' and p_provider_evidence->>'amount_minor'=tx.amount_minor::text and upper(p_provider_evidence->>'currency')='GBP') or exists(select 1 from public.club_is_verified_imported_stripe_membership_payment(p_provider_transaction_id,p_membership_id,p_customer_id,p_provider_evidence->>'stripe_account_id',p_provider_evidence->>'connect_application_id')))
$$;
alter function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) owner to postgres;
revoke all on function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.club_madhouse_imported_payment_evidence(uuid,uuid,uuid,jsonb) to service_role;

create or replace function public.club_list_membership_billing_attention(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take') then raise exception 'Billing access is not permitted' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'membership_id',o.membership_id,'user_id',o.user_id,'customer_id',o.customer_id,
    'amount_minor',o.amount_minor,'currency',o.currency,'next_due_at',o.next_due_at,'state',o.state,'failure_reason',o.failure_reason,
    'payment_method_family',o.payment_method_family,'grace_started_at',o.grace_started_at,'grace_expires_at',greatest(o.grace_expires_at,
      coalesce((select max(r.scheduled_at+interval '2 days') from public.club_membership_billing_retries r where r.organisation_id=o.organisation_id and r.obligation_id=o.id and r.strategy='provider_managed' and r.result='pending' and r.scheduled_at is not null),o.grace_expires_at)),
    'recovery_exhausted_at',o.recovery_exhausted_at) order by o.next_due_at),'[]'::jsonb) into result
  from public.club_membership_billing_obligations o where o.organisation_id=p_organisation_id and o.state in ('due','failed','grace','retry_scheduled','overdue');
  return result;
end; $$;
revoke all on function public.club_list_membership_billing_attention(uuid) from public,anon,authenticated;
grant execute on function public.club_list_membership_billing_attention(uuid) to authenticated;

create or replace function public.club_list_member_directory_payment_methods(p_organisation_id uuid)
returns table(customer_id uuid,payment_method text) language sql stable security definer set search_path=pg_catalog,public as $$
  select c.id,coalesce(expected.expected_method,case when a.payment_method_family='cash' then 'cash'
    when a.provider_type='stripe' or a.payment_method_family='recurring_card' then 'stripe'
    when a.provider_type='gocardless' or a.payment_method_family='direct_debit' then 'gocardless'
    when a.provider_type in ('bank_transfer','bank') then 'bank_transfer' else null end,'unconfirmed')
  from public.club_customers c
  left join lateral (select arr.provider_type,arr.payment_method_family from public.club_membership_holders h
    join public.club_membership_billing_arrangements arr on arr.organisation_id=h.organisation_id and arr.membership_id=h.membership_id
    where h.organisation_id=c.organisation_id and h.customer_id=c.id
    order by (arr.state='active') desc,arr.updated_at desc limit 1) a on true
  left join lateral(select e.expected_method from public.club_membership_holders h join public.club_membership_expected_payment_methods e on e.organisation_id=h.organisation_id and e.membership_id=h.membership_id and e.customer_id=c.id where h.organisation_id=c.organisation_id and h.customer_id=c.id order by e.confirmed_at desc limit 1) expected on true
  where c.organisation_id=p_organisation_id and auth.uid() is not null
    and public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
    and exists(select 1 from public.club_membership_holders h where h.organisation_id=c.organisation_id and h.customer_id=c.id)
$$;
revoke all on function public.club_list_member_directory_payment_methods(uuid) from public,anon;
grant execute on function public.club_list_member_directory_payment_methods(uuid) to authenticated;

create or replace function public.club_member_notification_category(p_template_key text)
returns text language sql immutable set search_path=pg_catalog as $$
select case when p_template_key in ('order_ready_for_collection','collection_reminder') then 'orders'
  when p_template_key like '%payment%' or p_template_key like '%renewal%' or p_template_key like '%grace%' or p_template_key='membership_access_suspended' then 'billing'
  when p_template_key in ('schedule_update','induction_reminder','class_booking_confirmation') then 'classes'
  when p_template_key='coaching_update' then 'coaching' when p_template_key='gym_announcement' then 'announcements' else null end
$$;
create or replace function public.club_prepare_member_notification_intent()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare category_name text; email_allowed boolean;
begin
  category_name:=public.club_member_notification_category(new.template_key);
  if new.user_id is null or category_name is null then return new; end if;
  new.in_app_visible:=true;
  select p.email_enabled into email_allowed from public.club_member_notification_preferences p
    where p.organisation_id=new.organisation_id and p.user_id=new.user_id and p.category=category_name;
  if found and not email_allowed then new.target_email:=null; end if;
  return new;
end; $$;
drop trigger if exists club_member_notification_prepare on public.club_member_notification_intents;
create trigger club_member_notification_prepare before insert on public.club_member_notification_intents for each row execute function public.club_prepare_member_notification_intent();

create or replace function public.club_list_my_notification_centre(p_limit integer default 60)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare uid uuid:=auth.uid(); result jsonb;
begin
  if uid is null then raise exception 'Sign in required' using errcode='42501'; end if;
  select jsonb_build_object(
    'notifications',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'organisationId',q.organisation_id,'organisationName',q.organisation_name,'category',public.club_member_notification_category(q.template_key),'title',q.title,'body',q.body,'href',q.href,'createdAt',q.created_at,'readAt',q.seen_at) order by q.created_at desc)
      from (select n.id,n.organisation_id,o.name organisation_name,n.template_key,n.created_at,n.seen_at,
        case n.template_key when 'order_ready_for_collection' then 'Order ready for collection' when 'collection_reminder' then 'Collection reminder' when 'monthly_payment_failed' then 'Membership payment needs attention' when 'membership_grace_warning' then 'Payment grace period' when 'membership_access_suspended' then 'Membership access suspended' when 'schedule_update' then coalesce(nullif(n.payload->>'title',''),'Schedule update') when 'induction_reminder' then 'Induction reminder' when 'class_booking_confirmation' then 'Class booking update' when 'coaching_update' then 'Coaching update' when 'gym_announcement' then coalesce(nullif(n.payload->>'title',''),'Gym announcement') else 'Member update' end title,
        case n.template_key when 'order_ready_for_collection' then 'Your order is ready to collect.' when 'collection_reminder' then 'Your order is waiting for collection.' when 'monthly_payment_failed' then 'Review the outstanding membership payment.' when 'membership_grace_warning' then 'A membership payment is outstanding. Review the due date and grace period.' when 'membership_access_suspended' then 'Access is suspended while the membership payment remains outstanding.' when 'schedule_update' then coalesce(nullif(n.payload->>'body',''),'Your class or appointment has changed.') when 'induction_reminder' then 'Review your upcoming induction.' when 'class_booking_confirmation' then 'Review your class booking.' when 'coaching_update' then 'A coaching update is available.' when 'gym_announcement' then coalesce(nullif(n.payload->>'body',''),'There is an important update from your gym.') else 'Open the Member Area for details.' end body,
        case when n.template_key in ('order_ready_for_collection','collection_reminder') then '/member-hub/orders' when n.template_key in ('monthly_payment_failed','membership_grace_warning','membership_access_suspended') then '/member-hub/profile?section=payments' when n.template_key in ('schedule_update','induction_reminder','class_booking_confirmation') then '/member-hub/classes' when n.template_key='coaching_update' then '/member-hub' else '/member-hub/notifications' end href
        from public.club_member_notification_intents n join public.club_organisations o on o.id=n.organisation_id where n.user_id=uid and n.in_app_visible order by n.created_at desc limit greatest(1,least(coalesce(p_limit,60),100))) q),'[]'::jsonb),
    'unreadCount',(select count(*)::integer from public.club_member_notification_intents n where n.user_id=uid and n.in_app_visible and n.seen_at is null),
    'organisations',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name) order by o.name) from public.club_organisations o where exists(select 1 from public.club_membership_holders h join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id where h.organisation_id=o.id and (h.user_id=uid or c.user_id=uid))),'[]'::jsonb),
    'preferences',coalesce((select jsonb_agg(jsonb_build_object('organisationId',p.organisation_id,'organisationName',o.name,'category',p.category,'emailEnabled',p.email_enabled,'pushEnabled',false) order by o.name,p.category) from public.club_member_notification_preferences p join public.club_organisations o on o.id=p.organisation_id where p.user_id=uid),'[]'::jsonb)
  ) into result;
  return result;
end; $$;
create or replace function public.club_mark_my_notification_read(p_notification_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  update public.club_member_notification_intents set seen_at=coalesce(seen_at,now()),updated_at=now() where id=p_notification_id and user_id=auth.uid() and in_app_visible;
end; $$;
create or replace function public.club_mark_all_my_notifications_read()
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare changed integer;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  update public.club_member_notification_intents set seen_at=now(),updated_at=now() where user_id=auth.uid() and in_app_visible and seen_at is null;
  get diagnostics changed=row_count; return changed;
end; $$;
create or replace function public.club_save_my_notification_preference(p_organisation_id uuid,p_category text,p_email_enabled boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result public.club_member_notification_preferences%rowtype;
begin
  if auth.uid() is null or p_category not in ('orders','billing','classes','coaching','announcements') then raise exception 'Notification preference is invalid' using errcode='42501'; end if;
  if not exists(select 1 from public.club_membership_holders h join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id where h.organisation_id=p_organisation_id and (h.user_id=auth.uid() or c.user_id=auth.uid()))
    and not exists(select 1 from public.club_member_notification_intents n where n.organisation_id=p_organisation_id and n.user_id=auth.uid()) then raise exception 'Notification organisation is not linked to this account' using errcode='42501'; end if;
  insert into public.club_member_notification_preferences(organisation_id,user_id,category,email_enabled,push_enabled) values(p_organisation_id,auth.uid(),p_category,p_email_enabled,false)
  on conflict(organisation_id,user_id,category) do update set email_enabled=excluded.email_enabled,push_enabled=false,updated_at=now() returning * into result;
  return jsonb_build_object('category',result.category,'emailEnabled',result.email_enabled,'pushEnabled',false);
end; $$;

-- Convert only confirmed physical-ready/reminder events to the existing
-- durable email outbox; its unique idempotency key makes retries harmless.
create or replace function public.club_queue_member_order_notification()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare template text; email text;
begin
  if new.event_type='order_ready_for_collection' then template:='order_ready_for_collection';
  elsif new.event_type='collection_shelf_reminder' then template:='collection_reminder';
  else return new; end if;
  select u.email into email from auth.users u where u.id=new.user_id;
  insert into public.club_member_notification_intents(organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,payload,related_type,related_id,in_app_visible)
  values(new.organisation_id,new.user_id,email,'member_service',template,'pending','notification-event:'||new.id,coalesce(new.scheduled_at,now()),'members',new.payload,'notification_event',new.id,true)
  on conflict(organisation_id,idempotency_key) do nothing;
  return new;
end; $$;
drop trigger if exists club_member_order_notification on public.club_notification_events;
create trigger club_member_order_notification after insert on public.club_notification_events for each row execute function public.club_queue_member_order_notification();

create or replace function public.club_queue_member_billing_state_notification()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare template text; title_text text; body_text text; email text; changed boolean:=true;
begin
  if tg_op='UPDATE' then changed:=new.state is distinct from old.state; end if;
  if not changed then return new; end if;
  if new.state in ('failed','grace','retry_scheduled') then
    template:='membership_grace_warning'; title_text:='Membership payment needs attention'; body_text:='A membership payment is outstanding. Review the due date and current grace period.';
  elsif new.state='overdue' then
    template:='membership_access_suspended'; title_text:='Membership access suspended'; body_text:='The membership payment remains outstanding after the grace period.';
  else return new; end if;
  select u.email into email from auth.users u where u.id=new.user_id;
  insert into public.club_member_notification_intents(organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,payload,related_type,related_id,in_app_visible)
  values(new.organisation_id,new.user_id,email,'billing',template,'pending','billing-state:'||new.id||':'||new.state,now(),'billing',jsonb_build_object('title',title_text,'body',body_text,'obligationId',new.id),'billing_obligation',new.id,true)
  on conflict(organisation_id,idempotency_key) do nothing;
  return new;
end; $$;
drop trigger if exists club_member_billing_state_notification on public.club_membership_billing_obligations;
drop trigger if exists club_member_billing_state_notification on public.club_membership_billing_obligations;
drop trigger if exists club_member_billing_state_notification_insert on public.club_membership_billing_obligations;
create trigger club_member_billing_state_notification_insert after insert on public.club_membership_billing_obligations for each row execute function public.club_queue_member_billing_state_notification();
drop trigger if exists club_member_billing_state_notification_update on public.club_membership_billing_obligations;
create trigger club_member_billing_state_notification_update after update of state on public.club_membership_billing_obligations for each row execute function public.club_queue_member_billing_state_notification();
revoke all on function public.club_list_my_notification_centre(integer),public.club_mark_my_notification_read(uuid),public.club_mark_all_my_notifications_read(),public.club_save_my_notification_preference(uuid,text,boolean),public.club_prepare_member_notification_intent(),public.club_member_notification_category(text),public.club_queue_member_order_notification(),public.club_queue_member_billing_state_notification() from public,anon;
grant execute on function public.club_list_my_notification_centre(integer),public.club_mark_my_notification_read(uuid),public.club_mark_all_my_notifications_read(),public.club_save_my_notification_preference(uuid,text,boolean) to authenticated;
commit;
