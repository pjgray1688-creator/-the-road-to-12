-- Restore the narrowly scoped self-identity path required by Member Hub.
-- Cross-member identity lookups remain available only to active Club staff.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_resolve_member_identity(uuid,uuid)') is null
     or to_regprocedure('public.club_has_active_role(uuid,text[])') is null
     or to_regclass('public.club_members') is null
     or to_regclass('public.profiles') is null then
    raise exception 'Member self-identity prerequisites are missing; no changes applied';
  end if;
end;
$preflight$;

create or replace function public.club_resolve_member_identity(p_organisation_id uuid,p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null then
    raise exception 'Member identity is not permitted' using errcode='42501';
  end if;
  if auth.uid() is distinct from p_user_id
     and not public.club_has_active_role(p_organisation_id,array['gym_staff','gym_admin','owner']) then
    raise exception 'Member identity is not permitted' using errcode='42501';
  end if;
  if not exists(
    select 1 from public.club_members m
    where m.organisation_id=p_organisation_id and m.user_id=p_user_id and m.active
  ) then
    raise exception 'Club member not found' using errcode='P0002';
  end if;
  return coalesce((
    select jsonb_build_object('user_id',p_user_id,
      'display_name',nullif(btrim(p.display_name),''),
      'email',nullif(btrim(p.email),''))
    from public.profiles p where p.id=p_user_id
  ),'{}'::jsonb);
end;
$$;

alter function public.club_resolve_member_identity(uuid,uuid) owner to postgres;
revoke all on function public.club_resolve_member_identity(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_resolve_member_identity(uuid,uuid) to authenticated;

do $postflight$
declare definition text:=pg_get_functiondef('public.club_resolve_member_identity(uuid,uuid)'::regprocedure);
begin
  if not has_function_privilege('authenticated','public.club_resolve_member_identity(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_resolve_member_identity(uuid,uuid)','execute')
     or position('auth.uid() is distinct from p_user_id' in definition)=0
     or position('club_has_active_role' in definition)=0
     or position('where m.organisation_id=p_organisation_id and m.user_id=p_user_id and m.active' in definition)=0 then
    raise exception 'Member self-identity postflight failed; transaction rolled back';
  end if;
end;
$postflight$;

commit;
