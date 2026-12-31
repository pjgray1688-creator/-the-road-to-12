-- Make Member app broadcasts explicit: in-app delivery is durable and
-- independent from optional email; no link is a valid destination.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_madhouse_member_broadcasts') is null
     or to_regclass('public.club_madhouse_member_broadcast_email_outbox') is null
     or to_regprocedure('public.club_madhouse_broadcast_recipients(uuid,text,uuid,uuid[])') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='in_app_visible') then
    raise exception 'Madhouse communications schema changed; refusing channel update';
  end if;
end;
$preflight$;

alter table public.club_madhouse_member_broadcasts
  add column if not exists email_enabled boolean not null default true,
  alter column app_path drop not null;
alter table public.club_madhouse_member_broadcast_email_outbox alter column app_path drop not null;

create or replace function public.club_preview_madhouse_member_broadcast(
  p_organisation_id uuid,p_audience text,p_location_id uuid,p_customer_ids uuid[],p_include_email boolean
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare recipient_rows jsonb; total integer; in_app_count integer; email_only_count integer;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  if p_audience not in ('all','venue','selected') or (p_audience='venue' and p_location_id is null)
     or (p_audience<>'venue' and p_location_id is not null)
     or (p_audience='selected' and cardinality(coalesce(p_customer_ids,'{}'::uuid[]))=0) then
    raise exception 'Select a valid broadcast audience' using errcode='22023';
  end if;
  if p_audience='venue' and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;
  if p_audience='all' and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin']) then
    raise exception 'All-venue messaging is not permitted' using errcode='42501';
  end if;
  select count(*)::integer,count(*) filter(where r.user_id is not null)::integer,
    count(*) filter(where r.user_id is null)::integer,
    coalesce(jsonb_agg(jsonb_build_object('customer_id',r.customer_id,'name',r.display_name,
      'email',r.email,'home_location_id',r.home_location_id,
      'channel',case when r.user_id is null then 'email_only' else 'in_app' end) order by r.display_name),'[]'::jsonb)
    into total,in_app_count,email_only_count,recipient_rows
    from public.club_madhouse_broadcast_recipients(p_organisation_id,p_audience,p_location_id,p_customer_ids) r
    where p_include_email or r.user_id is not null;
  return jsonb_build_object('count',total,'member_app_count',in_app_count,'email_only_count',email_only_count,
    'include_email',coalesce(p_include_email,false),'recipients',recipient_rows);
end; $$;
revoke all on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[],boolean) from public,anon;
grant execute on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[],boolean) to authenticated;

-- Keep older call sites safe and backwards-compatible: explicit legacy calls
-- still request email, while the current UI passes its opt-in choice.
create or replace function public.club_preview_madhouse_member_broadcast(p_organisation_id uuid,p_audience text,p_location_id uuid default null,p_customer_ids uuid[] default '{}')
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select public.club_preview_madhouse_member_broadcast(p_organisation_id,p_audience,p_location_id,p_customer_ids,false);
$$;
revoke all on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) from public,anon;
grant execute on function public.club_preview_madhouse_member_broadcast(uuid,text,uuid,uuid[]) to authenticated;

create or replace function public.club_send_madhouse_member_broadcast(
  p_organisation_id uuid,p_audience text,p_location_id uuid,p_customer_ids uuid[],p_title text,p_body text,p_app_path text,p_send_email boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; broadcast_id uuid:=gen_random_uuid(); count_sent integer:=0; count_in_app integer:=0; count_email_only integer:=0; snapshot jsonb:='[]'::jsonb;
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_title,''))) not between 3 and 100 or length(btrim(coalesce(p_body,''))) not between 5 and 1500
     or (p_app_path is not null and (p_app_path not like '/member-hub/%' or p_app_path like '//%')) then
    raise exception 'Broadcast content or Member app link is invalid' using errcode='22023';
  end if;
  if p_audience not in ('all','venue','selected') or (p_audience='venue' and p_location_id is null)
     or (p_audience<>'venue' and p_location_id is not null)
     or (p_audience='selected' and cardinality(coalesce(p_customer_ids,'{}'::uuid[]))=0) then
    raise exception 'Select a valid broadcast audience' using errcode='22023';
  end if;
  if p_audience='all' and not public.club_has_active_role(p_organisation_id,array['owner','gym_admin']) then
    raise exception 'All-venue messaging is not permitted' using errcode='42501';
  end if;
  if p_audience='venue' and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;
  for r in
    select * from public.club_madhouse_broadcast_recipients(p_organisation_id,p_audience,p_location_id,p_customer_ids)
    where coalesce(p_send_email,false) or user_id is not null
  loop
    if r.user_id is not null then
      count_in_app:=count_in_app+1;
      insert into public.club_member_notification_intents(
        organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,
        payload,related_type,related_id,in_app_visible
      ) values(
        p_organisation_id,r.user_id,case when coalesce(p_send_email,false) then lower(btrim(r.email)) else null end,
        'member_service','gym_announcement','pending','madhouse-broadcast:'||broadcast_id::text||':'||r.customer_id::text,
        now(),'members',jsonb_build_object('title',btrim(p_title),'body',btrim(p_body),'href',p_app_path,
          'broadcastId',broadcast_id,'customerId',r.customer_id), 'customer',r.customer_id,true
      ) on conflict(organisation_id,idempotency_key) do nothing;
    elsif coalesce(p_send_email,false) then
      count_email_only:=count_email_only+1;
      insert into public.club_madhouse_member_broadcast_email_outbox(organisation_id,broadcast_id,customer_id,target_email,title,body,app_path)
        values(p_organisation_id,broadcast_id,r.customer_id,lower(btrim(r.email)),btrim(p_title),btrim(p_body),p_app_path)
        on conflict(broadcast_id,customer_id) do nothing;
    end if;
    count_sent:=count_sent+1;
    snapshot:=snapshot||jsonb_build_array(jsonb_build_object('customer_id',r.customer_id,'name',r.display_name,'home_location_id',r.home_location_id));
  end loop;
  insert into public.club_madhouse_member_broadcasts(id,organisation_id,created_by,title,body,audience,location_id,app_path,email_enabled,recipient_count,recipient_snapshot)
    values(broadcast_id,p_organisation_id,auth.uid(),btrim(p_title),btrim(p_body),p_audience,p_location_id,p_app_path,
      coalesce(p_send_email,false),count_sent,snapshot);
  insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),'madhouse.member_broadcast.sent','member_broadcast',broadcast_id,
      jsonb_build_object('recipient_count',count_sent,'audience',p_audience,'app_path',p_app_path,'email_enabled',coalesce(p_send_email,false)));
  return jsonb_build_object('id',broadcast_id,'recipient_count',count_sent,'member_app_count',count_in_app,
    'email_only_count',count_email_only,'sent_at',now(),'email_enabled',coalesce(p_send_email,false));
end; $$;
revoke all on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text,boolean) from public,anon;
grant execute on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text,boolean) to authenticated;

create or replace function public.club_send_madhouse_member_broadcast(p_organisation_id uuid,p_audience text,p_location_id uuid,p_customer_ids uuid[],p_title text,p_body text,p_app_path text)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select public.club_send_madhouse_member_broadcast(p_organisation_id,p_audience,p_location_id,p_customer_ids,p_title,p_body,p_app_path,true);
$$;
revoke all on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text) from public,anon;
grant execute on function public.club_send_madhouse_member_broadcast(uuid,text,uuid,uuid[],text,text,text) to authenticated;

create or replace function public.club_list_madhouse_member_broadcasts(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.communicate') then
    raise exception 'Member messaging is not permitted' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',b.id,'title',b.title,'body',b.body,'audience',b.audience,'location_id',b.location_id,'app_path',b.app_path,
    'email_enabled',b.email_enabled,'recipient_count',b.recipient_count,'created_at',b.created_at,'created_by',b.created_by,
    'created_by_name',(select coalesce(nullif(btrim(concat_ws(' ',p.first_name,p.last_name)),''),nullif(btrim(p.display_name),''),'Authorised staff') from public.profiles p where p.id=b.created_by),
    'in_app_available',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.in_app_visible),
    'in_app_read',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.in_app_visible and n.seen_at is not null),
    'email_sent',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.target_email is not null and n.state='sent')+(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state='sent'),
    'email_pending',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.target_email is not null and n.state in ('pending','scheduled','processing'))+(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state in ('queued','sending')),
    'email_failed',(select count(*) from public.club_member_notification_intents n where n.organisation_id=b.organisation_id and n.idempotency_key like 'madhouse-broadcast:'||b.id::text||':%' and n.target_email is not null and n.state='failed')+(select count(*) from public.club_madhouse_member_broadcast_email_outbox e where e.broadcast_id=b.id and e.state='failed')
  ) order by b.created_at desc) from public.club_madhouse_member_broadcasts b where b.organisation_id=p_organisation_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_member_broadcasts(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_broadcasts(uuid) to authenticated;

commit;
