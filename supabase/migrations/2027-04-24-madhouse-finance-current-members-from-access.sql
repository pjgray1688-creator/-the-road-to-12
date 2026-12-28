-- Madhouse finance population uses current membership-backed access projection
-- (including verified grace), while all other organisations keep prior rules.
begin;
set local lock_timeout='5s';
do $preflight$
begin
  if to_regprocedure('public.club_finance_member_counts_secure(uuid)') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regclass('public.club_member_access_projection') is null then
    raise exception 'Finance member-count function or access projection is missing';
  end if;
  if exists(select 1 from (values
      ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','product_id'),('club_memberships','status'),('club_memberships','starts_at'),('club_memberships','acceptance_test'),
      ('club_membership_holders','organisation_id'),('club_membership_holders','membership_id'),('club_membership_holders','customer_id'),('club_membership_holders','user_id'),
      ('club_customers','id'),('club_customers','organisation_id'),('club_customers','user_id'),('club_customers','preferred_location_id'),('club_customers','acceptance_test'),
      ('club_products','id'),('club_products','organisation_id'),('club_products','kind'),
      ('club_members','organisation_id'),('club_members','user_id'),('club_members','preferred_location_id'),
      ('club_locations','id'),('club_locations','organisation_id'),('club_locations','name'),('club_locations','active'),
      ('club_member_access_projection','organisation_id'),('club_member_access_projection','customer_id'),('club_member_access_projection','membership_id'),('club_member_access_projection','access_allowed'),('club_member_access_projection','valid_from'),('club_member_access_projection','valid_until'),('club_member_access_projection','recalculated_at')
    ) required(table_name,column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
    raise exception 'Finance member or access projection columns changed; inspect live definitions';
  end if;
end;
$preflight$;

create or replace function public.club_finance_member_counts_secure(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
    raise exception 'Finance access is not permitted' using errcode='42501';
  end if;
  if p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
    with holders as (
      select distinct coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,
        coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id
      from public.club_memberships m
      join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id and product.kind='membership'
      join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
      join public.club_customers c on c.organisation_id=h.organisation_id
        and (c.id=h.customer_id or (h.customer_id is null and h.user_id is not null and c.user_id=h.user_id))
      join lateral (select p.access_allowed,p.valid_from,p.valid_until from public.club_member_access_projection p
        where p.organisation_id=m.organisation_id and p.customer_id=c.id and p.membership_id=m.id
        order by p.recalculated_at desc limit 1) access_projection
        on access_projection.access_allowed and (access_projection.valid_from is null or access_projection.valid_from<=now())
          and (access_projection.valid_until is null or access_projection.valid_until>now())
      left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
      where m.organisation_id=p_organisation_id and m.status='active' and m.starts_at<=now()
        and not m.acceptance_test and not coalesce(c.acceptance_test,false)
        and coalesce(product.duration_days,0) not between 1 and 7
        and coalesce(product.legacy_import_category,'') not in ('historical_pass','historical_classes_pass')
        and not (coalesce(product.fixed_term_unit,'')='day' and coalesce(product.fixed_term_value,0) between 1 and 7)
        and not (coalesce(product.fixed_term_unit,'')='week' and coalesce(product.fixed_term_value,0)=1)
        and coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) is not null
    ), people_raw as (
      select person_key,count(distinct home_location_id)::integer location_count,(array_agg(distinct home_location_id))[1] candidate_location_id
      from holders group by person_key
    ), people as (
      select r.person_key,
        case when r.location_count=1 and exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then r.candidate_location_id else null end home_location_id,
        case when r.location_count>1 then 'conflicting' when r.location_count=0 or not exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then 'unassigned' else 'assigned' end home_location_state
      from people_raw r
    ), counts as (
      select l.id,l.name,count(distinct p.person_key)::integer member_count from public.club_locations l left join people p on p.home_location_id=l.id
      where l.organisation_id=p_organisation_id and l.active group by l.id,l.name
    )
    select jsonb_build_object('as_of',now(),'active_members',(select count(*)::integer from people),
      'unassigned_members',(select count(*)::integer from people where home_location_state='unassigned'),
      'conflicting_home_locations',(select count(*)::integer from people where home_location_state='conflicting'),
      'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'active_members',member_count) order by name) from counts),'[]'::jsonb)) into result;
    return result;
  end if;
  -- Keep the deployed status/date contract for non-Madhouse organisations.
  with holders as (
    select coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) person_key,
      coalesce(member.preferred_location_id,c.preferred_location_id) home_location_id
    from public.club_memberships m
    join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
    join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
    left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
    left join public.club_members member on member.organisation_id=h.organisation_id and member.user_id=coalesce(h.user_id,c.user_id)
    where m.organisation_id=p_organisation_id and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
      and product.kind='membership' and not m.acceptance_test and not coalesce(c.acceptance_test,false)
      and coalesce(h.user_id::text,c.user_id::text,h.customer_id::text) is not null
  ), people_raw as (
    select person_key,count(distinct home_location_id)::integer location_count,(array_agg(distinct home_location_id))[1] candidate_location_id from holders group by person_key
  ), people as (
    select r.person_key,
      case when r.location_count=1 and exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then r.candidate_location_id else null end home_location_id,
      case when r.location_count>1 then 'conflicting' when r.location_count=0 or not exists(select 1 from public.club_locations l where l.id=r.candidate_location_id and l.organisation_id=p_organisation_id and l.active) then 'unassigned' else 'assigned' end home_location_state
    from people_raw r
  ), counts as (
    select l.id,l.name,count(distinct p.person_key)::integer member_count from public.club_locations l left join people p on p.home_location_id=l.id
    where l.organisation_id=p_organisation_id and l.active group by l.id,l.name
  )
  select jsonb_build_object('as_of',now(),'active_members',(select count(*)::integer from people),
    'unassigned_members',(select count(*)::integer from people where home_location_state='unassigned'),
    'conflicting_home_locations',(select count(*)::integer from people where home_location_state='conflicting'),
    'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'active_members',member_count) order by name) from counts),'[]'::jsonb)) into result;
  return result;
end;
$$;
revoke all on function public.club_finance_member_counts_secure(uuid) from public,anon,authenticated;
grant execute on function public.club_finance_member_counts_secure(uuid) to authenticated;
do $postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_finance_member_counts_secure(uuid)'::regprocedure) into definition;
  if position('club_member_access_projection' in definition)=0
    or position('club_capability_allowed(p_organisation_id,auth.uid(),''finance.view'')' in definition)=0
    or position('acceptance_test' in definition)=0
    or has_function_privilege('anon','public.club_finance_member_counts_secure(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.club_finance_member_counts_secure(uuid)','EXECUTE') then
    raise exception 'Finance count postflight failed: check access projection, test exclusion and grants';
  end if;
end;
$postflight$;
commit;
