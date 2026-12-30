begin;
set local lock_timeout='5s';

-- Individual staff messages reuse the durable Member notification inbox and
-- outbox. An unlinked customer is rejected; this RPC never substitutes email.
do $preflight$
begin
  if to_regclass('public.club_member_notification_intents') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.profiles') is null
     or to_regprocedure('public.club_madhouse_broadcast_recipients(uuid,text,uuid,uuid[])') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_holders' and column_name='customer_id')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='in_app_visible')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='seen_at') then
    raise exception 'Direct Madhouse messaging prerequisites changed';
  end if;
end;
$preflight$;

create or replace function public.club_send_madhouse_direct_member_message(
  p_organisation_id uuid,p_customer_id uuid,p_request_id uuid,p_title text,p_body text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  recipient public.club_customers%rowtype;
  target_user uuid;
  candidate_count integer;
  staff_role text;
  notification public.club_member_notification_intents%rowtype;
  inserted boolean:=false;
  sender_label text;
  message_title text:=btrim(coalesce(p_title,''));
  message_body text:=btrim(coalesce(p_body,''));
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  if p_request_id is null or length(message_title) not between 3 and 100 or length(message_body) not between 5 and 1500 then
    raise exception 'Message details are invalid' using errcode='22023';
  end if;
  select c.* into recipient from public.club_customers c
    join public.club_organisations o on o.id=c.organisation_id
    where c.id=p_customer_id and c.organisation_id=p_organisation_id and o.active and lower(o.slug)='madhouse-gym'
      and not coalesce(c.acceptance_test,false) for share of c;
  if not found then raise exception 'Member record is unavailable' using errcode='P0002'; end if;
  select count(distinct linked.user_id)::integer,min(linked.user_id::text)::uuid
    into candidate_count,target_user
    from (
      select c.user_id from public.club_customers c
       where c.id=p_customer_id and c.organisation_id=p_organisation_id and c.user_id is not null
      union
      select h.user_id from public.club_membership_holders h
       where h.organisation_id=p_organisation_id and h.customer_id=p_customer_id and h.user_id is not null
    ) linked;
  if candidate_count=0 then
    raise exception 'This member has no linked R12 account and cannot receive an in-app message' using errcode='P0001';
  elsif candidate_count<>1 then
    raise exception 'The member account link is ambiguous; resolve the identity before messaging' using errcode='23505';
  end if;
  if not exists(select 1 from public.club_members m where m.organisation_id=p_organisation_id and m.user_id=target_user and m.active and m.role='member') then
    raise exception 'The linked account is not an active member account' using errcode='42501';
  end if;
  select role into staff_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  select coalesce(nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),nullif(btrim(p.display_name),''),'Madhouse Gym staff')
    into sender_label from public.profiles p where p.id=auth.uid();
  sender_label:=coalesce(sender_label,'Madhouse Gym staff');
  insert into public.club_member_notification_intents(
    organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,
    payload,related_type,related_id,in_app_visible
  ) values(
    p_organisation_id,target_user,null,'member_service','gym_announcement','pending',
    'madhouse-direct:'||auth.uid()::text||':'||p_customer_id::text||':'||p_request_id::text,now(),'members',
    jsonb_build_object('title',message_title,'body',message_body,'href','/member-hub?org='||p_organisation_id::text,
      'messageType','direct','customerId',p_customer_id,'senderUserId',auth.uid(),'senderLabel',sender_label),
    'customer',p_customer_id,true
  ) on conflict(organisation_id,idempotency_key) do nothing returning * into notification;
  inserted:=notification.id is not null;
  if not inserted then
    select * into notification from public.club_member_notification_intents
      where organisation_id=p_organisation_id and idempotency_key='madhouse-direct:'||auth.uid()::text||':'||p_customer_id::text||':'||p_request_id::text;
  end if;
  if inserted then insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),staff_role,'madhouse.member_message.queued','customer',p_customer_id,
      jsonb_build_object('notification_id',notification.id,'request_id',p_request_id,'channel','in_app','email_substitution',false))
    on conflict do nothing; end if;
  return jsonb_build_object('id',notification.id,'state',notification.state,'channel','in_app');
end; $$;
revoke all on function public.club_send_madhouse_direct_member_message(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.club_send_madhouse_direct_member_message(uuid,uuid,uuid,text,text) to authenticated;

create or replace function public.club_list_madhouse_direct_member_messages(p_organisation_id uuid,p_customer_id uuid)
returns table(id uuid,title text,body text,created_at timestamptz,state text,sent_at timestamptz,seen_at timestamptz,attempts integer,failure_code text,sent_by_me boolean,email_delivery text,sender_label text)
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id and not coalesce(c.acceptance_test,false)) then
    raise exception 'Member record is unavailable' using errcode='P0002';
  end if;
  return query select n.id,n.payload->>'title',n.payload->>'body',n.created_at,n.state,n.sent_at,n.seen_at,n.attempts,n.failure_code,
    n.payload->>'senderUserId'=auth.uid()::text,
    'not_sent_in_app_only',coalesce(n.payload->>'senderLabel','Madhouse Gym staff')
    from public.club_member_notification_intents n
    where n.organisation_id=p_organisation_id and n.related_type='customer' and n.related_id=p_customer_id
      and n.template_key='gym_announcement' and n.payload->>'messageType'='direct' and n.in_app_visible
    order by n.created_at desc limit 200;
end; $$;
revoke all on function public.club_list_madhouse_direct_member_messages(uuid,uuid) from public,anon;
grant execute on function public.club_list_madhouse_direct_member_messages(uuid,uuid) to authenticated;

-- Give broadcast senders the exact channel breakdown before confirmation.
create or replace function public.club_preview_madhouse_member_broadcast(p_organisation_id uuid,p_audience text,p_location_id uuid default null,p_customer_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare recipient_rows jsonb; total integer; in_app_count integer; email_only_count integer;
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
  select count(*)::integer,count(*) filter(where r.user_id is not null)::integer,count(*) filter(where r.user_id is null)::integer,
    coalesce(jsonb_agg(jsonb_build_object('customer_id',r.customer_id,'name',r.display_name,'email',r.email,'home_location_id',r.home_location_id,
      'channel',case when r.user_id is null then 'email_only' else 'member_app_and_email' end) order by r.display_name),'[]'::jsonb)
   into total,in_app_count,email_only_count,recipient_rows
   from public.club_madhouse_broadcast_recipients(p_organisation_id,p_audience,p_location_id,p_customer_ids) r;
  return jsonb_build_object('count',total,'member_app_and_email_count',in_app_count,'email_only_count',email_only_count,'recipients',recipient_rows);
end; $$;
revoke all on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) from public,anon;
grant execute on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) to authenticated;

create or replace function public.club_list_madhouse_member_broadcasts(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',b.id,'title',b.title,'body',b.body,'audience',b.audience,'location_id',b.location_id,'app_path',b.app_path,
    'recipient_count',b.recipient_count,'created_at',b.created_at,'created_by',b.created_by,
    'created_by_name',(select coalesce(nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),nullif(btrim(p.display_name),''),'Authorised staff') from public.profiles p where p.id=b.created_by),
    'linked_email_sent',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.state='sent'),
    'linked_email_pending',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.target_email is not null and n.state in ('pending','scheduled','processing')),
    'linked_email_not_queued',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.target_email is null),
    'linked_email_failed',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.state='failed'),
    'email_only_sent',(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state='sent'),
    'email_only_pending',(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state in ('queued','sending')),
    'email_only_failed',(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state='failed'),
    'email_only_suppressed',(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state='suppressed')
  ) order by b.created_at desc) from public.club_madhouse_member_broadcasts b where b.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_member_broadcasts(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_broadcasts(uuid) to authenticated;

commit;
