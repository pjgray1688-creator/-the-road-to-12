-- Keep the reviewed operational dashboard RPC, but include members without a
-- home venue in All venues and persist an explicitly selected home preference.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text;
begin
  if to_regprocedure('public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)') is null
    or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null then
    raise exception 'Madhouse join-sales prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)'::regprocedure) into definition;
  if position('j.completed_at>=now()-interval ''7 days''' in definition)=0
    or position('m.acceptance_test is not true' in definition)=0
    or position('c.acceptance_test is not true' in definition)=0 then
    raise exception 'Membership sales RPC differs from the reviewed production definition';
  end if;
end;
$preflight$;

do $sales_rpc$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)'::regprocedure) into definition;
  needle:=$q$and ((coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id) is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id) is not null
          and public.club_location_authorized(p_organisation_id,coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id))))$q$;
  replacement:=$q$and (p_location_id is null or coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id)=p_location_id)
      and ((coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id) is null
          and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id) is not null
          and public.club_location_authorized(p_organisation_id,coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id))))$q$;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Membership sales venue filter changed'; end if;
    definition:=replace(definition,needle,replacement);
    execute definition;
  end if;
end;
$sales_rpc$;

do $home_preference$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure) into definition;
  needle:='v_location:=p_home_location_id;';
  replacement:='v_location:=p_home_location_id; if exists(select 1 from public.club_organisations where id=p_organisation_id and slug=''madhouse-gym'') then update public.club_customers set preferred_location_id=p_home_location_id,updated_at=now() where organisation_id=p_organisation_id and user_id=auth.uid(); end if;';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Join home-location assignment changed'; end if;
    definition:=replace(definition,needle,replacement);
  end if;
  needle:='update public.club_members set preferred_location_id=null where organisation_id=p_organisation_id and user_id=auth.uid();';
  replacement:=needle||' update public.club_customers set preferred_location_id=null,updated_at=now() where organisation_id=p_organisation_id and user_id=auth.uid();';
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Join no-preference handling changed'; end if;
    definition:=replace(definition,needle,replacement);
  end if;
  execute definition;
end;
$home_preference$;

do $postflight$
declare sales_definition text; join_definition text;
begin
  select pg_get_functiondef('public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)'::regprocedure) into sales_definition;
  select pg_get_functiondef('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure) into join_definition;
  if position('p_location_id is null or coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id)=p_location_id' in sales_definition)=0
    or position('club_has_active_role(p_organisation_id,array[''owner'',''gym_admin''])' in sales_definition)=0
    or position('club_location_authorized(p_organisation_id,coalesce(j.location_id,c.preferred_location_id,staff_scope.preferred_location_id))' in sales_definition)=0
    or position('preferred_location_id=p_home_location_id' in join_definition)=0
    or position('c.acceptance_test is not true' in sales_definition)=0
    or not has_function_privilege('authenticated','public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)','execute') then
    raise exception 'Madhouse all-venues sales or home preference postflight failed';
  end if;
end;
$postflight$;

commit;
