-- Keep membership eligibility separate from each venue's electronic-door state.
create or replace function public.club_get_my_venue_access_status(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists(
    select 1 from public.club_members m
    where m.organisation_id=p_organisation_id and m.user_id=auth.uid() and m.active
  ) then
    raise exception 'Venue access status is not permitted' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'locationName',l.name,
    'membershipEligible',coalesce((public.club_check_member_location_access(
      p_organisation_id,auth.uid(),l.id,now())->>'allowed')::boolean,false),
    'doorAccessMode',l.access_mode,
    'doorAccessState',case
      when l.access_mode='DISABLED' then 'disabled'
      when l.access_mode='CHECKIN_ONLY' then 'checkin_only'
      when exists(select 1 from public.club_access_devices d
        where d.organisation_id=l.organisation_id and d.location_id=l.id and d.status='active') then 'device_registered'
      else 'device_not_registered'
    end
  ) order by l.name),'[]'::jsonb)
  into result
  from public.club_locations l
  where l.organisation_id=p_organisation_id and l.active;

  return result;
end; $$;

revoke all on function public.club_get_my_venue_access_status(uuid) from public,anon,authenticated;
grant execute on function public.club_get_my_venue_access_status(uuid) to authenticated;
