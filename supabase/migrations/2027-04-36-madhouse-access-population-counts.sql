-- Projection-backed Madhouse member/pass population, shared by Finance and Directory.
begin;
set local lock_timeout='5s';

do $preflight$
begin
 if to_regclass('public.club_member_access_projection') is null or to_regclass('public.club_membership_holders') is null
  or to_regclass('public.club_memberships') is null or to_regclass('public.club_customers') is null
  or to_regclass('public.club_products') is null or to_regclass('public.club_locations') is null
  or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
  or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
  or to_regprocedure('public.club_has_active_role(uuid,text[])') is null
  or to_regprocedure('public.club_list_madhouse_member_access_projections(uuid)') is null then
  raise exception 'Madhouse population prerequisites are missing';
 end if;
 if exists(select 1 from (values
  ('club_membership_holders','organisation_id'),('club_membership_holders','membership_id'),('club_membership_holders','customer_id'),('club_membership_holders','user_id'),
  ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','product_id'),('club_memberships','status'),('club_memberships','starts_at'),('club_memberships','ends_at'),('club_memberships','acceptance_test'),
  ('club_customers','id'),('club_customers','organisation_id'),('club_customers','user_id'),('club_customers','acceptance_test'),('club_customers','preferred_location_id'),
  ('club_products','id'),('club_products','organisation_id'),('club_products','name'),('club_products','kind'),('club_products','billing'),('club_products','duration_days'),('club_products','is_lifetime'),('club_products','legacy_import_category'),('club_products','fixed_term_unit'),('club_products','fixed_term_value'),
  ('club_member_access_projection','organisation_id'),('club_member_access_projection','membership_id'),('club_member_access_projection','customer_id'),('club_member_access_projection','access_allowed'),('club_member_access_projection','valid_from'),('club_member_access_projection','valid_until'),('club_member_access_projection','reason'),('club_member_access_projection','recalculated_at'),
  ('club_members','organisation_id'),('club_members','user_id'),('club_members','preferred_location_id'),('club_locations','id'),('club_locations','organisation_id'),('club_locations','name'),('club_locations','active')
 ) required(table_name,column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
  raise exception 'Madhouse population column definitions changed';
 end if;
end;
$preflight$;

create or replace function public.club_get_madhouse_access_population_counts(p_location_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb; venue jsonb; can_view_all boolean;
begin
 if auth.uid() is null or not (
   public.club_capability_allowed('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,auth.uid(),'members.view')
   or public.club_capability_allowed('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,auth.uid(),'finance.view')) then
  raise exception 'Madhouse population counts are not permitted' using errcode='42501';
 end if;
 if p_location_id is not null and not public.club_location_authorized('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,p_location_id) then
  raise exception 'Venue access is not permitted' using errcode='42501';
 end if;
 can_view_all:=public.club_has_active_role('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,array['owner','gym_admin']);
 with holders as (
  select distinct coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,
   coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id,
   p.kind product_kind,coalesce(p.duration_days,0) duration_days,coalesce(p.legacy_import_category,'') legacy_category,
   coalesce(p.fixed_term_unit,'') fixed_unit,coalesce(p.fixed_term_value,0) fixed_value
  from public.club_memberships m join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
  join public.club_customers c on c.organisation_id=h.organisation_id
   and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
  join lateral(select x.access_allowed,x.valid_from,x.valid_until from public.club_member_access_projection x
   where x.organisation_id=m.organisation_id and x.membership_id=m.id and x.customer_id=c.id order by x.recalculated_at desc limit 1) ap
   on ap.access_allowed and (ap.valid_from is null or ap.valid_from<=now()) and (ap.valid_until is null or ap.valid_until>now())
  where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and m.status='active'
   and m.starts_at<=now() and not m.acceptance_test and c.acceptance_test is not true
 ), classified as (
  select holders.*,
   (product_kind='membership' and duration_days not between 1 and 7 and legacy_category not in('historical_pass','historical_classes_pass')
     and not(fixed_unit='day' and fixed_value between 1 and 7) and not(fixed_unit='week' and fixed_value=1)) is_member,
   (product_kind='membership' and legacy_category not in('historical_pass','historical_classes_pass')
    and (duration_days=1 or(fixed_unit='day' and fixed_value=1))) is_day_pass,
   (product_kind='membership' and legacy_category not in('historical_pass','historical_classes_pass')
    and (duration_days=7 or(fixed_unit='week' and fixed_value=1))) is_week_pass
  from holders
 ), raw as (
  select person_key,bool_or(is_member) is_member,bool_or(is_day_pass) is_day_pass,bool_or(is_week_pass) is_week_pass,
   count(distinct home_location_id)::integer loc_count,
   (array_agg(distinct home_location_id) filter(where home_location_id is not null))[1] loc
  from classified group by person_key
 ), people as (
  select raw.*,
   case when loc_count=1 and exists(select 1 from public.club_locations l where l.id=raw.loc
     and l.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and l.active) then raw.loc else null end home_location_id,
   case when loc_count>1 then 'conflicting' when loc_count=0 or not exists(select 1 from public.club_locations l where l.id=raw.loc
     and l.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and l.active) then 'unassigned' else 'assigned' end home_state
  from raw
 ), visible_people as (
  select * from people where can_view_all or(home_location_id is not null
   and public.club_location_authorized('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,home_location_id))
 ), venues as (
  select l.id,l.name,count(distinct visible.person_key) filter(where visible.is_member)::integer active_members,
   count(distinct visible.person_key) filter(where visible.is_day_pass)::integer active_day_passes,
   count(distinct visible.person_key) filter(where visible.is_week_pass)::integer active_week_passes,
   count(distinct visible.person_key)::integer active_access_holders
  from public.club_locations l left join visible_people visible on visible.home_location_id=l.id
  where l.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and l.active
   and(can_view_all or public.club_location_authorized('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,l.id)) group by l.id,l.name
 )
 select jsonb_build_object('as_of',now(),'active_members',(select count(*)::integer from visible_people where is_member),
  'active_day_passes',(select count(*)::integer from visible_people where is_day_pass),
  'active_week_passes',(select count(*)::integer from visible_people where is_week_pass),
  'active_access_holders',(select count(*)::integer from visible_people),
  'unassigned_members',(select count(*)::integer from visible_people where is_member and home_state='unassigned'),
  'conflicting_home_locations',(select count(*)::integer from visible_people where is_member and home_state='conflicting'),
  'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'active_members',active_members,
   'active_day_passes',active_day_passes,'active_week_passes',active_week_passes,'active_access_holders',active_access_holders) order by name) from venues),'[]'::jsonb)) into result;
 if p_location_id is null then return result; end if;
 select item into venue from jsonb_array_elements(result->'locations') item where item->>'id'=p_location_id::text;
 return jsonb_build_object('as_of',result->'as_of','active_members',coalesce((venue->>'active_members')::integer,0),
  'active_day_passes',coalesce((venue->>'active_day_passes')::integer,0),'active_week_passes',coalesce((venue->>'active_week_passes')::integer,0),
  'active_access_holders',coalesce((venue->>'active_access_holders')::integer,0),'unassigned_members',0,'conflicting_home_locations',0,
  'locations',case when venue is null then '[]'::jsonb else jsonb_build_array(venue) end);
end $$;
alter function public.club_get_madhouse_access_population_counts(uuid) owner to postgres;
revoke all on function public.club_get_madhouse_access_population_counts(uuid) from public,anon;
grant execute on function public.club_get_madhouse_access_population_counts(uuid) to authenticated;

-- Keep the month comparison's current value on the same helper as Finance and
-- Directory; month-end snapshots remain evidence-backed and member-only.
do $population_comparison$
declare definition text; needle text:='public.club_finance_member_counts_secure(v_org)'; replacement text:='public.club_get_madhouse_access_population_counts(null)';
begin
 if to_regprocedure('public.club_get_madhouse_member_population_comparison(uuid)') is null then
  raise exception 'Madhouse population comparison RPC is missing';
 end if;
 select pg_get_functiondef('public.club_get_madhouse_member_population_comparison(uuid)'::regprocedure) into definition;
 if position(replacement in definition)=0 then
  if position(needle in definition)=0 then raise exception 'Madhouse population comparison source changed'; end if;
  execute replace(definition,needle,replacement);
 end if;
end;
$population_comparison$;

create or replace function public.club_list_madhouse_member_access_projections(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
  raise exception 'Member access projection is not permitted' using errcode='42501';
 end if;
 if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
  raise exception 'Member access projection is limited to Madhouse Gym' using errcode='42501';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('customer_id',row.customer_id,'membership_id',row.membership_id,
  'product_id',row.product_id,'product_name',row.product_name,'product_kind',row.product_kind,'billing',row.billing,
  'duration_days',row.duration_days,'is_lifetime',row.is_lifetime,'membership_status',row.membership_status,
  'membership_starts_at',row.starts_at,'membership_ends_at',row.ends_at,
  'membership_lifecycle_status',case when row.membership_status='cancelled' then 'cancelled'
   when row.access_allowed and row.is_lifetime then 'lifetime' when row.access_allowed then 'active'
   when row.membership_status in('ended','former','expired','active') then 'expired' else row.membership_status end,
  'access_allowed',row.access_allowed,'state',case when row.access_allowed then 'active'
   when row.membership_status='cancelled' then 'cancelled' when row.reason is not null then 'needs_attention' else 'unavailable' end,
  'reason',row.reason,'valid_from',row.valid_from,'valid_until',row.valid_until,'home_location_id',row.home_location_id,
  'recalculated_at',row.recalculated_at) order by row.customer_id),'[]'::jsonb) into result
 from (select distinct on(c.id) c.id customer_id,m.id membership_id,p.id product_id,p.name product_name,p.kind product_kind,p.billing,
   p.duration_days,coalesce(p.is_lifetime,false) is_lifetime,m.status membership_status,m.starts_at,m.ends_at,
   coalesce(ap.access_allowed,false) and (ap.valid_from is null or ap.valid_from<=now()) and (ap.valid_until is null or ap.valid_until>now()) access_allowed,
   ap.reason,ap.valid_from,ap.valid_until,coalesce(cm.preferred_location_id,c.preferred_location_id) home_location_id,ap.recalculated_at
  from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_customers c on c.organisation_id=h.organisation_id
   and (c.id=h.customer_id or(h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  left join public.club_members cm on cm.organisation_id=h.organisation_id and cm.user_id=coalesce(h.user_id,c.user_id)
  left join public.club_member_access_projection ap on ap.organisation_id=h.organisation_id and ap.customer_id=c.id and ap.membership_id=m.id
  where h.organisation_id=p_organisation_id and m.acceptance_test is not true and c.acceptance_test is not true
   and (public.club_has_active_role(p_organisation_id,array['owner','gym_admin'])
    or(coalesce(cm.preferred_location_id,c.preferred_location_id) is not null
     and public.club_location_authorized(p_organisation_id,coalesce(cm.preferred_location_id,c.preferred_location_id))))
  order by c.id,(coalesce(ap.access_allowed,false) and(ap.valid_from is null or ap.valid_from<=now()) and(ap.valid_until is null or ap.valid_until>now())) desc,
   (p.kind='membership' and coalesce(p.duration_days,0) not between 1 and 7
    and not(coalesce(p.fixed_term_unit,'')='day' and coalesce(p.fixed_term_value,0) between 1 and 7)
    and not(coalesce(p.fixed_term_unit,'')='week' and coalesce(p.fixed_term_value,0)=1)
    and coalesce(p.legacy_import_category,'') not in('historical_pass','historical_classes_pass')) desc,
   ap.recalculated_at desc nulls last,m.id) row;
 return result;
end $$;
alter function public.club_list_madhouse_member_access_projections(uuid) owner to postgres;
revoke all on function public.club_list_madhouse_member_access_projections(uuid) from public,anon;
grant execute on function public.club_list_madhouse_member_access_projections(uuid) to authenticated;

create or replace function public.club_get_my_madhouse_member_access_projection(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare uid uuid:=auth.uid(); result jsonb;
begin
 if uid is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
  raise exception 'Member access projection is not permitted' using errcode='42501';
 end if;
 select jsonb_build_object('customer_id',row.customer_id,'membership_id',row.membership_id,
  'product_id',row.product_id,'product_name',row.product_name,'billing',row.billing,'duration_days',row.duration_days,
  'is_lifetime',row.is_lifetime,'membership_lifecycle_status',case when row.membership_status='cancelled' then 'cancelled'
   when row.access_allowed and row.is_lifetime then 'lifetime' when row.access_allowed then 'active'
   when row.membership_status in('ended','former','expired','active') then 'expired' else row.membership_status end,
  'access_allowed',row.access_allowed,'state',case when row.access_allowed then 'active'
   when row.membership_status='cancelled' then 'cancelled' when row.reason is not null then 'needs_attention' else 'unavailable' end,
  'reason',row.reason,'valid_from',row.valid_from,'valid_until',row.valid_until) into result
 from (select c.id customer_id,m.id membership_id,p.id product_id,p.name product_name,p.billing,p.duration_days,
   coalesce(p.is_lifetime,false) is_lifetime,m.status membership_status,
   coalesce(ap.access_allowed,false) and(ap.valid_from is null or ap.valid_from<=now()) and(ap.valid_until is null or ap.valid_until>now()) access_allowed,
   ap.reason,ap.valid_from,ap.valid_until,ap.recalculated_at
  from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_customers c on c.organisation_id=h.organisation_id
   and(c.id=h.customer_id or(h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  left join public.club_member_access_projection ap on ap.organisation_id=h.organisation_id and ap.customer_id=c.id and ap.membership_id=m.id
  where h.organisation_id=p_organisation_id and c.id=p_customer_id and c.user_id=uid
  order by(coalesce(ap.access_allowed,false) and(ap.valid_from is null or ap.valid_from<=now()) and(ap.valid_until is null or ap.valid_until>now())) desc,
   (p.kind='membership' and coalesce(p.duration_days,0) not between 1 and 7
    and not(coalesce(p.fixed_term_unit,'')='day' and coalesce(p.fixed_term_value,0) between 1 and 7)
    and not(coalesce(p.fixed_term_unit,'')='week' and coalesce(p.fixed_term_value,0)=1)) desc,
   ap.recalculated_at desc nulls last,m.id limit 1) row;
 return coalesce(result,'{}'::jsonb);
end $$;
alter function public.club_get_my_madhouse_member_access_projection(uuid,uuid) owner to postgres;
revoke all on function public.club_get_my_madhouse_member_access_projection(uuid,uuid) from public,anon;
grant execute on function public.club_get_my_madhouse_member_access_projection(uuid,uuid) to authenticated;

do $postflight$
declare definition text; self_definition text; comparison_definition text;
begin
 select pg_get_functiondef('public.club_list_madhouse_member_access_projections(uuid)'::regprocedure) into definition;
 select pg_get_functiondef('public.club_get_my_madhouse_member_access_projection(uuid,uuid)'::regprocedure) into self_definition;
 select pg_get_functiondef('public.club_get_madhouse_member_population_comparison(uuid)'::regprocedure) into comparison_definition;
 if position('membership_lifecycle_status' in definition)=0 or position('product_name' in definition)=0
  or position('club_location_authorized' in definition)=0
  or position('customer.user_id=uid' in self_definition)=0
  or position('membership_lifecycle_status' in self_definition)=0
  or position('club_get_madhouse_access_population_counts' in comparison_definition)=0
  or not has_function_privilege('authenticated','public.club_get_madhouse_access_population_counts(uuid)','EXECUTE')
  or has_function_privilege('anon','public.club_get_madhouse_access_population_counts(uuid)','EXECUTE') then
  raise exception 'Madhouse access population projection safeguards failed';
 end if;
end;
$postflight$;

commit;

