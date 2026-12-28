-- Daily durable snapshots provide honest month-on-month population reporting.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regprocedure('public.club_finance_member_counts_secure(uuid)') is null
  or to_regclass('public.club_member_access_projection') is null then raise exception 'Member count snapshot prerequisites are missing'; end if;
end;
$preflight$;
create table if not exists public.club_member_population_snapshots(
 organisation_id uuid not null references public.club_organisations(id) on delete cascade,
 snapshot_date date not null,
 captured_at timestamptz not null default now(),
 active_members integer not null check(active_members>=0),
 unassigned_members integer not null check(unassigned_members>=0),
 conflicting_home_locations integer not null check(conflicting_home_locations>=0),
 locations jsonb not null default '[]'::jsonb,
 primary key(organisation_id,snapshot_date)
);
create index if not exists club_member_population_snapshots_date_idx on public.club_member_population_snapshots(organisation_id,snapshot_date desc);
alter table public.club_member_population_snapshots enable row level security;
revoke all on public.club_member_population_snapshots from public,anon,authenticated;
create or replace function public.club_capture_madhouse_member_population_snapshot(p_snapshot_date date)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_org uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'; people jsonb; locations_json jsonb; total integer; unassigned integer; conflicts integer;
begin
 if auth.role()<>'service_role' or p_snapshot_date is null or p_snapshot_date>(now() at time zone 'Europe/London')::date then raise exception 'Snapshot capture is not permitted' using errcode='42501'; end if;
 with holders as (
  select distinct coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,
    coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id
  from public.club_memberships m join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id and product.kind='membership'
  join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
  join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  join lateral(select p.access_allowed,p.valid_from,p.valid_until from public.club_member_access_projection p where p.organisation_id=m.organisation_id and p.customer_id=c.id and p.membership_id=m.id order by p.recalculated_at desc limit 1) access_projection
    on access_projection.access_allowed and (access_projection.valid_from is null or access_projection.valid_from<=now()) and (access_projection.valid_until is null or access_projection.valid_until>now())
  left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
  where m.organisation_id=v_org and m.status='active' and m.starts_at<=now() and not m.acceptance_test and not coalesce(c.acceptance_test,false)
   and coalesce(product.duration_days,0) not between 1 and 7 and coalesce(product.legacy_import_category,'') not in('historical_pass','historical_classes_pass')
   and not(coalesce(product.fixed_term_unit,'')='day' and coalesce(product.fixed_term_value,0) between 1 and 7)
   and not(coalesce(product.fixed_term_unit,'')='week' and coalesce(product.fixed_term_value,0)=1)
   and coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) is not null
 ), raw as(select person_key,count(distinct home_location_id)::integer location_count,(array_agg(distinct home_location_id))[1] candidate_location_id from holders group by person_key), people as(
  select r.person_key,case when r.location_count=1 and exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=v_org and l.active) then r.candidate_location_id else null end home_location_id,
   case when r.location_count>1 then 'conflicting' when r.location_count=0 or not exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=v_org and l.active) then 'unassigned' else 'assigned' end home_state from raw r
 ) select count(*)::integer,count(*) filter(where home_state='unassigned')::integer,count(*) filter(where home_state='conflicting')::integer into total,unassigned,conflicts from people;
 with holders as (
  select distinct coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id
  from public.club_memberships m join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id and product.kind='membership'
  join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
  join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or(h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
  join lateral(select p.access_allowed,p.valid_from,p.valid_until from public.club_member_access_projection p where p.organisation_id=m.organisation_id and p.customer_id=c.id and p.membership_id=m.id order by p.recalculated_at desc limit 1) ap
   on ap.access_allowed and (ap.valid_from is null or ap.valid_from<=now()) and(ap.valid_until is null or ap.valid_until>now())
  left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
  where m.organisation_id=v_org and m.status='active' and m.starts_at<=now() and not m.acceptance_test and not coalesce(c.acceptance_test,false)
   and coalesce(product.duration_days,0) not between 1 and 7 and coalesce(product.legacy_import_category,'') not in('historical_pass','historical_classes_pass')
   and not(coalesce(product.fixed_term_unit,'')='day' and coalesce(product.fixed_term_value,0) between 1 and 7) and not(coalesce(product.fixed_term_unit,'')='week' and coalesce(product.fixed_term_value,0)=1)
 ), raw as(select person_key,count(distinct home_location_id)::integer location_count,(array_agg(distinct home_location_id))[1] loc from holders group by person_key), people as(
  select person_key,case when location_count=1 and exists(select 1 from public.club_locations l where l.id=loc and l.organisation_id=v_org and l.active) then loc else null end loc from raw)
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'active_members',(select count(distinct p.person_key) from people p where p.loc=l.id)) order by l.name),'[]'::jsonb) into locations_json from public.club_locations l where l.organisation_id=v_org and l.active;
 insert into public.club_member_population_snapshots(organisation_id,snapshot_date,active_members,unassigned_members,conflicting_home_locations,locations)
 values(v_org,p_snapshot_date,total,coalesce(unassigned,0),coalesce(conflicts,0),coalesce(locations_json,'[]'::jsonb))
 on conflict(organisation_id,snapshot_date) do update set captured_at=now(),active_members=excluded.active_members,unassigned_members=excluded.unassigned_members,conflicting_home_locations=excluded.conflicting_home_locations,locations=excluded.locations;
 return jsonb_build_object('snapshot_date',p_snapshot_date,'active_members',total,'unassigned_members',unassigned,'conflicting_home_locations',conflicts);
end; $$;
create or replace function public.club_get_madhouse_member_population_comparison(p_location_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_org uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb'; prior_date date:=(date_trunc('month',now() at time zone 'Europe/London')-interval '1 day')::date; baseline public.club_member_population_snapshots%rowtype; current_value integer; prior_value integer;
begin
 if auth.uid() is null or not public.club_capability_allowed(v_org,auth.uid(),'finance.view') then raise exception 'Finance access is not permitted' using errcode='42501'; end if;
 if p_location_id is not null and not public.club_location_authorized(v_org,p_location_id) then raise exception 'Venue access is not permitted' using errcode='42501'; end if;
 select * into baseline from public.club_member_population_snapshots where organisation_id=v_org and snapshot_date<=prior_date order by snapshot_date desc limit 1;
 select case when p_location_id is null then (x->>'active_members')::integer else (select (item->>'active_members')::integer from jsonb_array_elements(x->'locations') item where item->>'id'=p_location_id::text) end into current_value
 from (select public.club_finance_member_counts_secure(v_org) x) q;
 if baseline.organisation_id is not null then select case when p_location_id is null then baseline.active_members else (select (item->>'active_members')::integer from jsonb_array_elements(baseline.locations) item where item->>'id'=p_location_id::text) end into prior_value; end if;
 return jsonb_build_object('as_of',now(),'baseline_date',baseline.snapshot_date,'current_members',current_value,'previous_members',prior_value,'change_percent',case when prior_value>0 and current_value is not null then round((current_value-prior_value)*100.0/prior_value,1) else null end,'locations',case when p_location_id is null then null else (select item from jsonb_array_elements(coalesce((select x->'locations' from (select public.club_finance_member_counts_secure(v_org) x) q),'[]'::jsonb)) item where item->>'id'=p_location_id::text) end);
end; $$;
revoke all on function public.club_capture_madhouse_member_population_snapshot(date),public.club_get_madhouse_member_population_comparison(uuid) from public,anon,authenticated;
grant execute on function public.club_capture_madhouse_member_population_snapshot(date) to service_role;
grant execute on function public.club_get_madhouse_member_population_comparison(uuid) to authenticated;
do $postflight$
begin
 if has_table_privilege('authenticated','public.club_member_population_snapshots','SELECT')
  or has_table_privilege('anon','public.club_member_population_snapshots','SELECT')
  or has_function_privilege('authenticated','public.club_capture_madhouse_member_population_snapshot(date)','EXECUTE')
  or has_function_privilege('anon','public.club_get_madhouse_member_population_comparison(uuid)','EXECUTE')
  or not has_function_privilege('service_role','public.club_capture_madhouse_member_population_snapshot(date)','EXECUTE')
  or not has_function_privilege('authenticated','public.club_get_madhouse_member_population_comparison(uuid)','EXECUTE') then
  raise exception 'Member population snapshot grants failed'; end if;
end;
$postflight$;
commit;
