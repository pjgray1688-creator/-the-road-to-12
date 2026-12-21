-- Replace only the recently-expired dashboard payload. Keep the installed live
-- definition, including its 30-day window and all unrelated manual corrections.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $migration$
declare
  v_def text;
  v_first_ended_predicate integer;
  v_start integer;
  v_finish integer;
  v_old text;
  v_new text := $replacement$    'expired_memberships',coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',x.membership_id,'customer_id',x.customer_id,
        'display_name',x.display_name,'email',x.email,'product_name',x.product_name,'ends_at',x.ends_at)
        order by x.ends_at,x.display_name)
      from (
        select distinct on (c.id) m.id as membership_id,c.id as customer_id,c.display_name,c.email,p.name as product_name,m.ends_at
        from public.club_customers c
        join public.club_membership_holders h on h.organisation_id=c.organisation_id
          and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
        where c.organisation_id=p_organisation_id and p.kind='membership'
          and lower(coalesce(p.billing,''))='recurring'
          and coalesce(p.duration_days,0) not in (1,7)
          and m.status in ('active','expired','lapsed') and m.ended_at is null
          and m.ends_at is not null and m.ends_at<=now() and m.ends_at>=now()-interval '30 days'
          and not exists (
            select 1 from public.club_membership_holders vh
            join public.club_memberships vm on vm.id=vh.membership_id and vm.organisation_id=vh.organisation_id
            join public.club_products vp on vp.id=vm.product_id and vp.organisation_id=vm.organisation_id
            where vh.organisation_id=c.organisation_id
              and ((vh.customer_id is not null and vh.customer_id=c.id) or (vh.user_id is not null and vh.user_id=c.user_id))
              and vp.kind='membership'
              and vm.status='active' and vm.ended_at is null and vm.starts_at<=now()
              and (vp.is_lifetime or vm.ends_at is null or vm.ends_at>now())
              and coalesce(vp.duration_days,0) not in (1,7)
          )
          and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
            or exists(select 1 from public.club_locations permitted_location
              where permitted_location.organisation_id=p_organisation_id and permitted_location.id=c.preferred_location_id
                and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
        order by c.id,m.ends_at desc,m.id
      ) x
    ),'[]'::jsonb),
    'expired_passes',coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',x.membership_id,'customer_id',x.customer_id,
        'display_name',x.display_name,'email',x.email,'product_name',x.product_name,'ends_at',x.ends_at)
        order by x.ends_at,x.display_name)
      from (
        select distinct on (c.id) m.id as membership_id,c.id as customer_id,c.display_name,c.email,p.name as product_name,m.ends_at
        from public.club_customers c
        join public.club_membership_holders h on h.organisation_id=c.organisation_id
          and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
        where c.organisation_id=p_organisation_id and p.kind='membership'
          and m.status in ('active','expired','lapsed') and m.ended_at is null
          and m.ends_at is not null and m.ends_at<=now() and m.ends_at>=now()-interval '30 days'
          and (p.duration_days in (1,7) or lower(coalesce(p.billing,'')) in ('day_pass','week_pass'))
          and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
            or exists(select 1 from public.club_locations permitted_location
              where permitted_location.organisation_id=p_organisation_id and permitted_location.id=c.preferred_location_id
                and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
        order by c.id,m.ends_at desc,m.id
      ) x
    ),'[]'::jsonb),
$replacement$;
begin
  if to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)') is null then
    raise exception 'Installed operations dashboard is missing';
  end if;
  v_def:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  if position('o.next_due_at>=now()-interval ''7 days'' and o.next_due_at<=now()' in v_def)=0
     or position('m.ends_at>=now()-interval ''30 days''' in v_def)=0
     or position('club_location_authorized(p_organisation_id,permitted_location.id)' in v_def)=0 then
    raise exception 'Installed dashboard does not match the reviewed live baseline; no change made';
  end if;
  v_start:=strpos(v_def,'''expired_memberships'',coalesce((');
  v_finish:=strpos(v_def,'''new_customers'',coalesce((');
  if v_start=0 or v_finish<=v_start or strpos(substr(v_def,v_start,v_finish-v_start),'''expired_passes''')>0 then
    raise exception 'Dashboard expiry section is missing, already changed, or ambiguous';
  end if;
  v_old:=substr(v_def,v_start,v_finish-v_start);
  v_def:=overlay(v_def placing v_new from v_start for length(v_old));
  execute v_def;
  v_def:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  v_first_ended_predicate:=strpos(v_def,'m.ended_at is null');
  if position('expired_passes' in v_def)=0
     or position('vp.kind=''membership''' in v_def)=0
     or position('vp.is_lifetime or vm.ends_at is null or vm.ends_at>now()' in v_def)=0
     or v_first_ended_predicate=0
     or strpos(substr(v_def,v_first_ended_predicate+1),'m.ended_at is null')=0
     or not has_function_privilege('authenticated','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or has_function_privilege('anon','public.club_get_madhouse_operations_dashboard(uuid)','execute') then
    raise exception 'Expiry function postflight failed';
  end if;
end;
$migration$;
commit;
