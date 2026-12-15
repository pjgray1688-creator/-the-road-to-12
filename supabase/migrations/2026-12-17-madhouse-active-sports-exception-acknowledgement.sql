-- Add an explicit, auditable acknowledgement without closing a supplier
-- exception. No customer contact, substitution, refund, or purchase is made.
begin;

alter table public.club_active_sports_stock_actions
  add column if not exists acknowledged_at timestamptz,
  add column if not exists acknowledged_by uuid references auth.users(id) on delete set null;

create unique index if not exists club_active_sports_stock_action_ack_event_uq
  on public.club_active_sports_stock_action_events(action_id)
  where event_type='acknowledged';

create or replace function public.club_acknowledge_active_sports_stock_action(p_action_id uuid,p_note text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare a public.club_active_sports_stock_actions%rowtype; first_ack boolean;
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) then raise exception 'Active Sports action updates are restricted' using errcode='42501'; end if;
 select * into a from public.club_active_sports_stock_actions
 where id=p_action_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and status='open' for update;
 if not found or not public.club_has_active_role(a.organisation_id,array['gym_admin','owner']) then raise exception 'Open action not found' using errcode='P0002'; end if;
 if length(coalesce(p_note,''))>2000 then raise exception 'Action note is too long' using errcode='22023'; end if;
 first_ack:=a.acknowledged_at is null;
 if first_ack then
   update public.club_active_sports_stock_actions set acknowledged_at=now(),acknowledged_by=auth.uid(),updated_at=now() where id=a.id returning * into a;
   insert into public.club_active_sports_stock_action_events(action_id,actor_user_id,event_type,note)
   values(a.id,auth.uid(),'acknowledged',nullif(btrim(p_note),''));
 elsif nullif(btrim(p_note),'') is not null then
   insert into public.club_active_sports_stock_action_events(action_id,actor_user_id,event_type,note)
   values(a.id,auth.uid(),'acknowledgement_note',nullif(btrim(p_note),''));
 end if;
 return jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'acknowledged',true);
end $$;

create or replace function public.club_list_active_sports_stock_actions(p_organisation_id uuid,p_include_resolved boolean default false)
returns setof jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or auth.uid() not in ('db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,'97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid) or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid or not public.club_has_active_role(p_organisation_id,array['gym_admin','owner']) then raise exception 'Active Sports exception access is restricted' using errcode='42501'; end if;
 return query select jsonb_build_object('id',a.id,'status',a.status,'customer_name',coalesce(c.display_name,u.email,'Member'),'customer_email',coalesce(c.email,u.email),'customer_phone',c.phone,'order_id',o.id,'order_created_at',o.created_at,'order_status',o.status,'order_items',(select coalesce(jsonb_agg(jsonb_build_object('product_name',i.product_name,'quantity',i.quantity,'unit_price_minor',i.unit_price_minor,'line_total_minor',i.line_total_minor) order by i.created_at),'[]'::jsonb) from public.club_order_items i where i.order_id=o.id),'product_name',sp.name,'variant',sp.variant,'size',sp.size,'quantity_affected',d.quantity_required,'supplier_status',a.supplier_status,'availability_checked_at',a.availability_checked_at,'detected_at',a.first_detected_at,'last_checked_at',a.last_checked_at,'agreed_alternative',a.agreed_alternative,'acknowledged_at',a.acknowledged_at,'acknowledged_by_email',(select actor.email from auth.users actor where actor.id=a.acknowledged_by),'resolved_at',a.resolved_at,'audit_history',(select coalesce(jsonb_agg(jsonb_build_object('event_type',e.event_type,'staff_email',actor.email,'note',e.note,'agreed_alternative',e.agreed_alternative,'details',e.details,'created_at',e.created_at) order by e.created_at),'[]'::jsonb) from public.club_active_sports_stock_action_events e left join auth.users actor on actor.id=e.actor_user_id where e.action_id=a.id))
 from public.club_active_sports_stock_actions a join public.club_supplier_demand d on d.id=a.demand_id join public.club_orders o on o.id=a.order_id join public.club_supplier_products sp on sp.id=a.supplier_product_id left join public.club_customers c on c.user_id=d.user_id and c.organisation_id=a.organisation_id left join auth.users u on u.id=d.user_id
 where a.organisation_id=p_organisation_id and (p_include_resolved or (a.status='open' and o.status in ('paid','fulfilled'))) order by a.first_detected_at desc;
end $$;

revoke all on function public.club_acknowledge_active_sports_stock_action(uuid,text) from public,anon,authenticated;
grant execute on function public.club_acknowledge_active_sports_stock_action(uuid,text) to authenticated;
revoke all on function public.club_list_active_sports_stock_actions(uuid,boolean) from public,anon,authenticated;
grant execute on function public.club_list_active_sports_stock_actions(uuid,boolean) to authenticated;

commit;
