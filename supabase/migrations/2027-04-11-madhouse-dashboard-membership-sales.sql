begin;
set local lock_timeout='5s';

do $$
begin
  if to_regclass('public.club_memberships') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_products') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null then
    raise exception 'Membership sales dashboard prerequisites are missing';
  end if;
end $$;

create or replace function public.club_list_madhouse_recent_membership_sales(
  p_organisation_id uuid,
  p_location_id uuid default null,
  p_limit integer default 100
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Membership sales view is not permitted' using errcode='42501';
  end if;
  if p_location_id is not null and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym') then
    raise exception 'This dashboard is limited to Madhouse Gym' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc),'[]'::jsonb) into result
  from (
    select m.id as membership_id,c.id as customer_id,c.display_name,p.name as product_name,
      m.status,m.starts_at,m.ends_at,m.created_at,coalesce(c.preferred_location_id,staff_scope.preferred_location_id) as location_id
    from public.club_memberships m
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
    join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
    join public.club_customers c on c.organisation_id=m.organisation_id
      and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
    left join public.club_members staff_scope on staff_scope.organisation_id=m.organisation_id and staff_scope.user_id=h.user_id
    where m.organisation_id=p_organisation_id and m.status='active'
      and m.created_at>=now()-interval '7 days' and m.created_at<=now()
      and (p_location_id is null or coalesce(c.preferred_location_id,staff_scope.preferred_location_id)=p_location_id)
      and ((coalesce(c.preferred_location_id,staff_scope.preferred_location_id) is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (coalesce(c.preferred_location_id,staff_scope.preferred_location_id) is not null
          and public.club_location_authorized(p_organisation_id,coalesce(c.preferred_location_id,staff_scope.preferred_location_id))))
    order by m.created_at desc
    limit greatest(1,least(coalesce(p_limit,100),250))
  ) s;
  return result;
end $$;

revoke all on function public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer) from public,anon;
grant execute on function public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer) to authenticated;
commit;
