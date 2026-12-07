-- Allow self-service identity projection while keeping cross-member lookup
-- limited to authorised Club staff and preventing member-ID enumeration.
create or replace function public.club_resolve_member_identity(p_organisation_id uuid, p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null then
    raise exception 'Member identity is not permitted' using errcode='42501';
  end if;
  if auth.uid()<>p_user_id
    and not public.club_has_active_role(p_organisation_id,array['gym_staff','gym_admin','owner']) then
    raise exception 'Member identity is not permitted' using errcode='42501';
  end if;
  if not exists(
    select 1 from public.club_members
    where organisation_id=p_organisation_id and user_id=p_user_id and active
  ) then
    raise exception 'Club member not found' using errcode='P0002';
  end if;
  return coalesce((
    select jsonb_build_object('user_id',p_user_id,
      'display_name',nullif(btrim(p.display_name),''),
      'email',nullif(btrim(p.email),''))
    from public.profiles p where p.id=p_user_id
  ),'{}'::jsonb);
end; $$;

revoke all on function public.club_resolve_member_identity(uuid,uuid) from public,anon;
grant execute on function public.club_resolve_member_identity(uuid,uuid) to authenticated;
