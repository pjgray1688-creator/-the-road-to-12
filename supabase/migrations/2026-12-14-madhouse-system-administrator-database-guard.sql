-- Restrict Madhouse technical membership imports and supplier catalogue
-- administration to the two verified named system administrators.
-- Existing capability behaviour remains the authority for every other
-- organisation and every other operation.
begin;

create or replace function public.club_madhouse_system_administrator_allowed(
  p_organisation_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select auth.uid() = p_user_id
    and p_organisation_id = 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and auth.uid() in (
      'db8c0932-ec65-40c7-b054-05b820078e5c'::uuid, -- Peter Gray
      '97e7b69f-ce77-4256-8f4c-5ed77b4a7e84'::uuid  -- Keenan Freer
    )
    and exists (
      select 1 from public.club_members m
      where m.organisation_id = p_organisation_id
        and m.user_id = p_user_id
        and m.active
        and m.role in ('owner', 'gym_admin', 'gym_staff', 'trainer')
    );
$$;
revoke all on function public.club_madhouse_system_administrator_allowed(uuid,uuid) from public, anon;
grant execute on function public.club_madhouse_system_administrator_allowed(uuid,uuid) to authenticated;

do $$
begin
  if to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'club_capability_allowed(uuid,uuid,text) prerequisite is missing';
  end if;
end;
$$;

create or replace function public.club_capability_allowed(
  p_organisation_id uuid,
  p_user_id uuid,
  p_capability text
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select case
    when auth.uid() is null or p_user_id is distinct from auth.uid() then false
    when p_organisation_id = 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and p_capability in ('members.import','supplier.catalogue_manage')
      then public.club_madhouse_system_administrator_allowed(p_organisation_id,p_user_id)
    else exists (
      select 1
      from public.club_members m
      where m.organisation_id = p_organisation_id
        and m.user_id = p_user_id
        and m.active
        and m.role in ('owner','gym_admin','gym_staff','trainer')
        and not exists (
          select 1 from public.club_staff_permission_overrides o
          where o.organisation_id = p_organisation_id and o.user_id = p_user_id
            and o.capability = p_capability and o.decision = 'deny'
        )
        and (
          p_capability = any(public.club_capabilities_for_role(m.role))
          or (
            p_capability <> 'staff.permissions_manage'
            and exists (
              select 1 from public.club_staff_permission_overrides o
              where o.organisation_id = p_organisation_id and o.user_id = p_user_id
                and o.capability = p_capability and o.decision = 'allow'
            )
          )
        )
    )
  end;
$$;

-- Protect technical configuration RPCs when called directly through
-- PostgREST, in addition to the Club page and Server Action checks.
do $$ begin
  if to_regprocedure('public.club_register_shared_station(uuid,uuid,text,bytea)') is null then
    raise exception 'club_register_shared_station prerequisite is missing';
  end if;
  if to_regprocedure('public.club_set_commerce_stripe_route(uuid,uuid,text,text,text)') is null then
    raise exception 'club_set_commerce_stripe_route prerequisite is missing';
  end if;
  if to_regprocedure('public.club_get_my_stripe_live_test_run(text)') is null then
    raise exception 'club_get_my_stripe_live_test_run prerequisite is missing';
  end if;
end $$;

alter function public.club_register_shared_station(uuid,uuid,text,bytea)
  rename to club_register_shared_station_before_madhouse_system_admin;
create or replace function public.club_register_shared_station(
  p_organisation_id uuid, p_location_id uuid, p_station_name text, p_token_hash bytea
) returns uuid language plpgsql security definer set search_path=pg_catalog,public,auth as $$
begin
  if p_organisation_id = 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and not public.club_madhouse_system_administrator_allowed(p_organisation_id,auth.uid()) then
    raise exception 'System administration access is required' using errcode='42501';
  end if;
  return public.club_register_shared_station_before_madhouse_system_admin(
    p_organisation_id,p_location_id,p_station_name,p_token_hash
  );
end; $$;
revoke all on function public.club_register_shared_station_before_madhouse_system_admin(uuid,uuid,text,bytea) from public,anon,authenticated;
revoke all on function public.club_register_shared_station(uuid,uuid,text,bytea) from public,anon;
grant execute on function public.club_register_shared_station(uuid,uuid,text,bytea) to authenticated;

alter function public.club_set_commerce_stripe_route(uuid,uuid,text,text,text)
  rename to club_set_commerce_stripe_route_before_madhouse_system_admin;
create or replace function public.club_set_commerce_stripe_route(
  p_organisation_id uuid,p_product_id uuid,p_merchant_entity text,p_stripe_product_id text,p_stripe_price_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,auth as $$
begin
  if p_organisation_id = 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
     and not public.club_madhouse_system_administrator_allowed(p_organisation_id,auth.uid()) then
    raise exception 'System administration access is required' using errcode='42501';
  end if;
  return public.club_set_commerce_stripe_route_before_madhouse_system_admin(
    p_organisation_id,p_product_id,p_merchant_entity,p_stripe_product_id,p_stripe_price_id
  );
end; $$;
revoke all on function public.club_set_commerce_stripe_route_before_madhouse_system_admin(uuid,uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.club_set_commerce_stripe_route(uuid,uuid,text,text,text) from public,anon;
grant execute on function public.club_set_commerce_stripe_route(uuid,uuid,text,text,text) to authenticated;

alter function public.club_get_my_stripe_live_test_run(text)
  rename to club_get_my_stripe_live_test_run_before_madhouse_system_admin;
create or replace function public.club_get_my_stripe_live_test_run(p_merchant_entity text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,auth as $$
begin
  if not public.club_madhouse_system_administrator_allowed(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,auth.uid()
  ) then raise exception 'System administration access is required' using errcode='42501'; end if;
  return public.club_get_my_stripe_live_test_run_before_madhouse_system_admin(p_merchant_entity);
end; $$;
revoke all on function public.club_get_my_stripe_live_test_run_before_madhouse_system_admin(text) from public,anon,authenticated;
revoke all on function public.club_get_my_stripe_live_test_run(text) from public,anon;
grant execute on function public.club_get_my_stripe_live_test_run(text) to authenticated;

revoke all on function public.club_capability_allowed(uuid,uuid,text) from public, anon;
grant execute on function public.club_capability_allowed(uuid,uuid,text) to authenticated;

do $$
begin
  if not has_function_privilege('authenticated', 'public.club_capability_allowed(uuid,uuid,text)', 'EXECUTE') then
    raise exception 'authenticated execution grant missing for canonical capability function';
  end if;
  if has_function_privilege('authenticated', 'public.club_register_shared_station_before_madhouse_system_admin(uuid,uuid,text,bytea)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.club_set_commerce_stripe_route_before_madhouse_system_admin(uuid,uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.club_get_my_stripe_live_test_run_before_madhouse_system_admin(text)', 'EXECUTE') then
    raise exception 'legacy technical RPCs must not be directly callable';
  end if;
end;
$$;

commit;
