-- Staff-only Madhouse broadcasts delivered through the durable notification queue.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regclass('public.club_member_notification_intents') is null or to_regclass('public.club_member_access_projection') is null
  or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
  raise exception 'Madhouse broadcast prerequisites changed';
 end if;
end;
$preflight$;

create table if not exists public.club_madhouse_member_broadcasts(
 id uuid primary key default gen_random_uuid(),organisation_id uuid not null references public.club_organisations(id) on delete restrict,
 created_by uuid not null references auth.users(id) on delete restrict,title text not null check(length(btrim(title)) between 3 and 100),
 body text not null check(length(btrim(body)) between 5 and 1500),audience text not null check(audience in ('all','venue','selected')),
 location_id uuid,app_path text not null check(app_path like '/member-hub/%' and app_path not like '//%'),
 recipient_count integer not null check(recipient_count>=0),recipient_snapshot jsonb not null check(jsonb_typeof(recipient_snapshot)='array'),
 sent_at timestamptz not null default now(),created_at timestamptz not null default now(),
 foreign key(location_id,organisation_id) references public.club_locations(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_member_broadcasts enable row level security;
revoke all on public.club_madhouse_member_broadcasts from public,anon,authenticated;

-- The core notification intent requires an auth user. This delivery outbox
-- covers active, verified-email members who have not linked an R12 login yet.
create table if not exists public.club_madhouse_member_broadcast_email_outbox(
 id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.club_organisations(id) on delete restrict,
 broadcast_id uuid not null,
 customer_id uuid not null, target_email text not null, title text not null, body text not null, app_path text not null,
 state text not null default 'queued' check(state in ('queued','sending','sent','failed','suppressed')),
 attempts integer not null default 0 check(attempts>=0), next_attempt_at timestamptz, error_code text, provider_reference text,
 created_at timestamptz not null default now(), sent_at timestamptz,
 unique(broadcast_id,customer_id), foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_member_broadcast_email_outbox enable row level security;
revoke all on public.club_madhouse_member_broadcast_email_outbox from public,anon,authenticated;
create index if not exists club_madhouse_broadcast_email_retry_idx on public.club_madhouse_member_broadcast_email_outbox(next_attempt_at,created_at) where state in ('queued','failed','sending');

create or replace function public.club_madhouse_broadcast_recipients(p_organisation_id uuid,p_audience text,p_location_id uuid,p_customer_ids uuid[])
returns table(customer_id uuid,user_id uuid,display_name text,email text,home_location_id uuid)
language sql stable security definer set search_path=pg_catalog,public as $$
 with linked as (
  select distinct on (coalesce(h.user_id,c.user_id,c.id)) c.id customer_id,coalesce(h.user_id,c.user_id) user_id,
   c.display_name,coalesce(nullif(btrim(c.email),''),u.email) email,
   coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id,
   coalesce(h.user_id::text,c.user_id::text,c.id::text) identity_key
  from public.club_membership_holders h
  join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id and m.status='active' and m.starts_at<=now()
  join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id and product.kind='membership'
  join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  join public.club_member_access_projection projection on projection.organisation_id=m.organisation_id and projection.customer_id=c.id and projection.membership_id=m.id
   and projection.access_allowed and (projection.valid_from is null or projection.valid_from<=now()) and (projection.valid_until is null or projection.valid_until>now())
  left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
  left join auth.users u on u.id=coalesce(h.user_id,c.user_id)
  where m.organisation_id=p_organisation_id and not m.acceptance_test and not coalesce(c.acceptance_test,false)
    and coalesce(product.duration_days,0) not between 1 and 7
    and coalesce(product.legacy_import_category,'') not in ('historical_pass','historical_classes_pass')
    and not(coalesce(product.fixed_term_unit,'')='day' and coalesce(product.fixed_term_value,0) between 1 and 7)
    and not(coalesce(product.fixed_term_unit,'')='week' and coalesce(product.fixed_term_value,0)=1)
    and ((p_audience='all') or (p_audience='venue' and coalesce(member.preferred_location_id,c.preferred_location_id)=p_location_id)
      or (p_audience='selected' and c.id=any(coalesce(p_customer_ids,'{}'::uuid[]))))
  order by coalesce(h.user_id,c.user_id,c.id),c.id
 )
 select customer_id,user_id,display_name,email,home_location_id from linked where email is not null
$$;
alter function public.club_madhouse_broadcast_recipients(uuid,text,uuid,uuid[]) owner to postgres;
revoke all on function public.club_madhouse_broadcast_recipients(uuid,text,uuid,uuid[]) from public,anon,authenticated;

create or replace function public.club_preview_madhouse_member_broadcast(p_organisation_id uuid,p_audience text,p_location_id uuid default null,p_customer_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare rows jsonb; total integer;
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
  raise exception 'Member messaging is not permitted' using errcode='42501';
 end if;
 if p_audience not in ('all','venue','selected') or (p_audience='venue' and p_location_id is null)
   or (p_audience<>'venue' and p_location_id is not null) or (p_audience='selected' and cardinality(coalesce(p_customer_ids,'{}'::uuid[]))=0) then
  raise exception 'Select a valid broadcast audience' using errcode='22023';
 end if;
 if p_audience='venue' and not public.club_location_authorized(p_organisation_id,p_location_id) then raise exception 'Venue access is not permitted' using errcode='42501'; end if;
 if p_audience='all' and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin']) then raise exception 'All-venue messaging is not permitted' using errcode='42501'; end if;
 select count(*)::integer,coalesce(jsonb_agg(jsonb_build_object('customer_id',r.customer_id,'name',r.display_name,'email',r.email,'home_location_id',r.home_location_id) order by r.display_name),'[]'::jsonb)
  into total,rows from public.club_madhouse_broadcast_recipients(p_organisation_id,p_audience,p_location_id,p_customer_ids) r;
 return jsonb_build_object('count',total,'recipients',rows);
end; $$;
revoke all on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) from public,anon;
grant execute on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) to authenticated;

create or replace function public.club_send_madhouse_member_broadcast(p_organisation_id uuid,p_audience text,p_location_id uuid,p_customer_ids uuid[],p_title text,p_body text,p_app_path text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; broadcast_id uuid:=gen_random_uuid(); count_sent integer:=0; snapshot jsonb:='[]'::jsonb;
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
   or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then raise exception 'Member messaging is not permitted' using errcode='42501'; end if;
 if length(btrim(coalesce(p_title,''))) not between 3 and 100 or length(btrim(coalesce(p_body,''))) not between 5 and 1500
   or p_app_path not like '/member-hub/%' or p_app_path like '//%' then raise exception 'Broadcast content or Member app link is invalid' using errcode='22023'; end if;
 if p_audience not in ('all','venue','selected') or (p_audience='venue' and p_location_id is null) or (p_audience<>'venue' and p_location_id is not null) or (p_audience='selected' and cardinality(coalesce(p_customer_ids,'{}'::uuid[]))=0) then raise exception 'Select a valid broadcast audience' using errcode='22023'; end if;
 if p_audience='all' and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin']) then raise exception 'All-venue messaging is not permitted' using errcode='42501'; end if;
 if p_audience='venue' and not public.club_location_authorized(p_organisation_id,p_location_id) then raise exception 'Venue access is not permitted' using errcode='42501'; end if;
 for r in select * from public.club_madhouse_broadcast_recipients(p_organisation_id,p_audience,p_location_id,p_customer_ids) loop
  if r.user_id is not null then
   insert into public.club_member_notification_intents(organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,payload,related_type,related_id)
    values(p_organisation_id,r.user_id,lower(btrim(r.email)),'member_service','gym_announcement','pending',
     'madhouse-broadcast:'||broadcast_id::text||':'||r.customer_id::text,now(),'members',
     jsonb_build_object('title',btrim(p_title),'body',btrim(p_body),'href',p_app_path,'broadcastId',broadcast_id,'customerId',r.customer_id),'customer',r.customer_id)
    on conflict(organisation_id,idempotency_key) do nothing;
  else
   insert into public.club_madhouse_member_broadcast_email_outbox(organisation_id,broadcast_id,customer_id,target_email,title,body,app_path)
    values(p_organisation_id,broadcast_id,r.customer_id,lower(btrim(r.email)),btrim(p_title),btrim(p_body),p_app_path)
    on conflict(broadcast_id,customer_id) do nothing;
  end if;
  count_sent:=count_sent+1;
  snapshot:=snapshot||jsonb_build_array(jsonb_build_object('customer_id',r.customer_id,'name',r.display_name,'home_location_id',r.home_location_id));
 end loop;
 insert into public.club_madhouse_member_broadcasts(id,organisation_id,created_by,title,body,audience,location_id,app_path,recipient_count,recipient_snapshot)
  values(broadcast_id,p_organisation_id,auth.uid(),btrim(p_title),btrim(p_body),p_audience,p_location_id,p_app_path,count_sent,snapshot);
 insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
  values(p_organisation_id,auth.uid(),'madhouse.member_broadcast.sent','member_broadcast',broadcast_id,jsonb_build_object('recipient_count',count_sent,'audience',p_audience,'app_path',p_app_path));
 return jsonb_build_object('id',broadcast_id,'recipient_count',count_sent,'sent_at',now());
end; $$;
revoke all on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text) from public,anon;
grant execute on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text) to authenticated;

create or replace function public.club_list_madhouse_member_broadcasts(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then raise exception 'Member messaging is not permitted' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'body',body,'audience',audience,'location_id',location_id,
  'app_path',app_path,'recipient_count',recipient_count,'created_at',created_at,'created_by',created_by) order by created_at desc)
  from public.club_madhouse_member_broadcasts where organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_member_broadcasts(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_broadcasts(uuid) to authenticated;

-- Permit only owners/admins by default; other staff need an explicit allow.
do $capability$
declare d text; needle text:='''members.view'',''members.create'''; replacement text:='''members.view'',''members.communicate'',''members.create''';
begin
 d:=pg_get_functiondef('public.club_capabilities_for_role(text)'::regprocedure);
 if position(needle in d)=0 then raise exception 'Staff capability defaults changed'; end if;
 d:=overlay(d placing replacement from position(needle in d) for length(needle));
 execute d;
 if exists(select 1 from pg_constraint where conrelid='public.club_staff_permission_overrides'::regclass and conname='club_staff_permission_overrides_capability_check') then
  alter table public.club_staff_permission_overrides drop constraint club_staff_permission_overrides_capability_check;
  alter table public.club_staff_permission_overrides add constraint club_staff_permission_overrides_capability_check check(capability in (
   'members.view','members.communicate','members.create','members.link_account','memberships.assign','memberships.end_immediately',
   'payments.take','payments.record_cash','refunds.issue','refunds.approve','cash.reconcile','inventory.adjust','commerce.stock_remove',
   'members.import','staff.permissions_manage','induction.manage_policy','induction.perform','classes.manage','services.manage',
   'supplier.catalogue_manage','supplier.orders_manage','supplier.receive','commerce.pricing_manage','commerce.collections_manage',
   'finance.view','finance.manage','staff.work_submit','staff.work_review','finance.export','payments.extend_grace',
   'memberships.pricing_sensitive','memberships.manage','membership_payments.verify'));
 end if;
end; $capability$;

-- Announcements use their validated in-app path rather than a generic inbox link.
do $patch$
declare d text; old text;
begin
 d:=pg_get_functiondef('public.club_list_my_notification_centre(integer)'::regprocedure);
 old:='else ''/member-hub/notifications'' end href';
 if position(old in d)=0 then raise exception 'Notification centre link definition changed; refusing announcement-link patch'; end if;
 d:=replace(d,old,'when n.template_key=''gym_announcement'' then case when n.payload->>''href'' like ''/member-hub/%'' and n.payload->>''href'' not like ''//%'' then n.payload->>''href'' else ''/member-hub/notifications'' end else ''/member-hub/notifications'' end href');
 execute d;
end; $patch$;
commit;
