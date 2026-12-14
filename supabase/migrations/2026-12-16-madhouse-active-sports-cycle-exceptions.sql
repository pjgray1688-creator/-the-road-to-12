-- Weekly Active Sports ordering timing and manually refreshed stock exceptions.
-- Does not fetch supplier data or contact customers.
begin;
update public.club_suppliers s set timezone='Europe/London',ordering_active=true,cutoff_weekday=2,cutoff_local_time='12:00',order_weekday=2,updated_at=now()
from public.club_organisations o where o.id=s.organisation_id and o.slug='madhouse-gym' and lower(s.name)='active sports';

create table if not exists public.club_active_sports_stock_actions (
 id uuid primary key default gen_random_uuid(), organisation_id uuid not null references public.club_organisations(id) on delete cascade,
 cycle_id uuid references public.club_supplier_order_cycles(id) on delete set null,
 demand_id uuid not null unique references public.club_supplier_demand(id) on delete restrict,
 order_id uuid not null references public.club_orders(id) on delete restrict,
 supplier_product_id uuid not null references public.club_supplier_products(id) on delete restrict,
 status text not null default 'open' check(status in ('open','resolved')),
 supplier_status text not null, availability_checked_at timestamptz, first_detected_at timestamptz not null default now(),
 last_checked_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid references auth.users(id) on delete set null,
 agreed_alternative text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists club_active_sports_stock_actions_open_idx on public.club_active_sports_stock_actions(organisation_id,status,first_detected_at) where status='open';
create table if not exists public.club_active_sports_stock_action_events (
 id bigint generated always as identity primary key, action_id uuid not null references public.club_active_sports_stock_actions(id) on delete cascade,
 actor_user_id uuid references auth.users(id) on delete set null, event_type text not null, note text, agreed_alternative text,
 details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), check(jsonb_typeof(details)='object')
);
alter table public.club_active_sports_stock_actions enable row level security;
alter table public.club_active_sports_stock_action_events enable row level security;
revoke all on public.club_active_sports_stock_actions,public.club_active_sports_stock_action_events from public,anon,authenticated;

create or replace function public.club_reconcile_active_sports_stock_exceptions(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare s public.club_suppliers%rowtype; d public.club_supplier_demand%rowtype; sp public.club_supplier_products%rowtype; c public.club_supplier_order_cycles%rowtype;
 local_now timestamp; local_day date; local_time time; days_until integer; next_cutoff timestamptz; window_start timestamptz; inserted integer:=0; action_id uuid;
begin
 if not (auth.role()='service_role' or (auth.uid() is not null and auth.uid() in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) and p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid)) then raise exception 'Active Sports exception review is restricted' using errcode='42501'; end if;
 select * into s from public.club_suppliers where organisation_id=p_organisation_id and lower(name)='active sports' and active limit 1;
 if not found then return jsonb_build_object('created',0,'message','Active Sports supplier is not configured'); end if;
 local_now:=now() at time zone 'Europe/London'; local_day:=local_now::date; local_time:=local_now::time; days_until:=(2-extract(isodow from local_day)::integer+7)%7;
 if days_until=0 and local_time>='12:00' then days_until:=7; end if;
 next_cutoff:=((local_day+days_until)::timestamp+time '12:00') at time zone 'Europe/London'; window_start:=next_cutoff-interval '7 days';
 select * into c from public.club_supplier_order_cycles where organisation_id=p_organisation_id and supplier_id=s.id and cutoff_at=next_cutoff limit 1;
 for d in select demand.* from public.club_supplier_demand demand join public.club_orders o on o.id=demand.order_id and o.status in ('paid','fulfilled') where demand.organisation_id=p_organisation_id and demand.supplier_id=s.id and demand.created_at>=window_start and demand.created_at<next_cutoff and demand.status in ('outstanding','ordered','awaiting_delivery') loop
  select * into sp from public.club_supplier_products where id=d.supplier_product_id and organisation_id=p_organisation_id;
  if found and (sp.discontinued or sp.availability_status in ('unavailable','out_of_stock')) then
   insert into public.club_active_sports_stock_actions(organisation_id,cycle_id,demand_id,order_id,supplier_product_id,supplier_status,availability_checked_at)
   values(p_organisation_id,c.id,d.id,d.order_id,sp.id,case when sp.discontinued then 'discontinued' else sp.availability_status end,sp.availability_checked_at)
   on conflict(demand_id) do update set cycle_id=coalesce(excluded.cycle_id,club_active_sports_stock_actions.cycle_id),supplier_status=excluded.supplier_status,availability_checked_at=excluded.availability_checked_at,last_checked_at=now(),updated_at=now()
   where club_active_sports_stock_actions.status='open'
   returning id into action_id;
   if action_id is not null then
    if not exists(select 1 from public.club_active_sports_stock_action_events where action_id=action_id and event_type='unavailable_detected') then
     insert into public.club_active_sports_stock_action_events(action_id,event_type,details) values(action_id,'unavailable_detected',jsonb_build_object('supplier_status',sp.availability_status,'availability_checked_at',sp.availability_checked_at,'cycle_id',c.id));
     inserted:=inserted+1;
    end if;
   end if;
   action_id:=null;
  end if;
 end loop;
 return jsonb_build_object('created',inserted,'window_start',window_start,'window_end',next_cutoff,'stock_source','latest manually imported supplier catalogue');
end $$;

create or replace function public.club_list_active_sports_stock_actions(p_organisation_id uuid,p_include_resolved boolean default false)
returns setof jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or not public.club_has_active_role(p_organisation_id,array['gym_admin','owner']) then raise exception 'Active Sports exception access is restricted' using errcode='42501'; end if;
 return query select jsonb_build_object('id',a.id,'status',a.status,'customer_name',coalesce(c.display_name,u.email,'Member'),'customer_email',coalesce(c.email,u.email),'customer_phone',c.phone,'order_id',o.id,'order_created_at',o.created_at,'order_status',o.status,'order_items',(select coalesce(jsonb_agg(jsonb_build_object('product_name',i.product_name,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'line_total_minor',i.line_total_minor) order by i.created_at),'[]'::jsonb) from public.club_order_items i where i.order_id=o.id),'product_name',sp.name,'variant',sp.variant,'size',sp.size,'quantity_affected',d.quantity_required,'supplier_status',a.supplier_status,'availability_checked_at',a.availability_checked_at,'detected_at',a.first_detected_at,'last_checked_at',a.last_checked_at,'agreed_alternative',a.agreed_alternative,'resolved_at',a.resolved_at,'audit_history',(select coalesce(jsonb_agg(jsonb_build_object('event_type',e.event_type,'staff_email',actor.email,'note',e.note,'agreed_alternative',e.agreed_alternative,'details',e.details,'created_at',e.created_at) order by e.created_at),'[]'::jsonb) from public.club_active_sports_stock_action_events e left join auth.users actor on actor.id=e.actor_user_id where e.action_id=a.id))
 from public.club_active_sports_stock_actions a join public.club_supplier_demand d on d.id=a.demand_id join public.club_orders o on o.id=a.order_id join public.club_supplier_products sp on sp.id=a.supplier_product_id left join public.club_customers c on c.user_id=d.user_id and c.organisation_id=a.organisation_id left join auth.users u on u.id=d.user_id
 where a.organisation_id=p_organisation_id and (p_include_resolved or (a.status='open' and o.status in ('paid','fulfilled'))) order by a.first_detected_at desc;
end $$;

create or replace function public.club_update_active_sports_stock_action(p_action_id uuid,p_note text,p_alternative text,p_resolve boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.club_active_sports_stock_actions%rowtype;
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) then raise exception 'Active Sports action updates are restricted' using errcode='42501'; end if;
 select * into a from public.club_active_sports_stock_actions where id=p_action_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and status='open' for update;
 if not found or not public.club_has_active_role(a.organisation_id,array['gym_admin','owner']) then raise exception 'Open action not found' using errcode='P0002'; end if;
 if length(coalesce(p_note,''))>2000 or length(coalesce(p_alternative,''))>500 then raise exception 'Action note is too long' using errcode='22023'; end if;
 update public.club_active_sports_stock_actions set agreed_alternative=coalesce(nullif(btrim(p_alternative),''),agreed_alternative),status=case when p_resolve then 'resolved' else 'open' end,resolved_at=case when p_resolve then now() else null end,resolved_by=case when p_resolve then auth.uid() else null end,updated_at=now() where id=a.id returning * into a;
 insert into public.club_active_sports_stock_action_events(action_id,actor_user_id,event_type,note,agreed_alternative) values(a.id,auth.uid(),case when p_resolve then 'resolved' else 'note_updated' end,nullif(btrim(p_note),''),nullif(btrim(p_alternative),''));
 return jsonb_build_object('id',a.id,'status',a.status,'resolved_at',a.resolved_at);
end $$;

-- Internal cron can open/close a cycle; supplier order batches are still prepared
-- by staff after checking the imported catalogue and are never submitted here.
create or replace function public.club_rollover_active_sports_cycle(p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare s public.club_suppliers%rowtype; c public.club_supplier_order_cycles%rowtype; local_now timestamp; d date; tm time; delta integer; target timestamptz; rows_closed integer:=0;
begin
 if auth.role()<>'service_role' then raise exception 'Internal cycle rollover is restricted' using errcode='42501'; end if;
 local_now:=p_at at time zone 'Europe/London'; d:=local_now::date; tm:=local_now::time;
 if extract(isodow from d)::integer<>2 or tm<time '12:00' or tm>=time '13:00' then return jsonb_build_object('skipped',true,'reason','outside Tuesday midday rollover'); end if;
 select * into s from public.club_suppliers where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and lower(name)='active sports' and active limit 1;
 if not found then return jsonb_build_object('skipped',true,'reason','Active Sports supplier not configured'); end if;
 update public.club_supplier_order_cycles set status='closed',updated_at=p_at where organisation_id=s.organisation_id and supplier_id=s.id and cutoff_at<=p_at and status in ('open','prepared','ordered'); get diagnostics rows_closed=row_count;
 target:=((d+7)::timestamp+time '12:00') at time zone 'Europe/London';
 insert into public.club_supplier_order_cycles(organisation_id,supplier_id,cycle_key,cutoff_at,order_date,status)
 values(s.organisation_id,s.id,(d+7)::text,target,d+7,'open') on conflict(organisation_id,supplier_id,cycle_key) do update set status='open',updated_at=p_at returning * into c;
 return jsonb_build_object('skipped',false,'closed',rows_closed,'cycle',to_jsonb(c),'automatic_supplier_fetch','unconfigured');
end $$;

revoke all on function public.club_reconcile_active_sports_stock_exceptions(uuid),public.club_list_active_sports_stock_actions(uuid,boolean),public.club_update_active_sports_stock_action(uuid,text,text,boolean),public.club_rollover_active_sports_cycle(timestamptz) from public,anon,authenticated;
grant execute on function public.club_reconcile_active_sports_stock_exceptions(uuid),public.club_list_active_sports_stock_actions(uuid,boolean),public.club_update_active_sports_stock_action(uuid,text,text,boolean) to authenticated;
grant execute on function public.club_reconcile_active_sports_stock_exceptions(uuid),public.club_rollover_active_sports_cycle(timestamptz) to service_role;
commit;
