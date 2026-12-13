-- Install the read-only contact projection independently of optional cash
-- settlement tables so the isolated Club member profile editor can load.
begin;

do $$ begin
  if to_regclass('public.club_customers') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or not exists(select 1 from public.club_organisations where id='59a3cef9-13ce-4ce3-b231-8011d3c678d4' and lower(slug)='madhouse-gym' and active)
    or exists(select 1 from (values
      ('club_customers','display_name'),('club_customers','email'),('club_customers','phone'),
      ('club_customers','address_line_1'),('club_customers','address_line_2'),('club_customers','town_city'),
      ('club_customers','postcode'),('club_customers','date_of_birth'),('club_customers','preferred_location_id'),('club_customers','user_id')
    ) required(table_name,column_name) where not exists(select 1 from information_schema.columns c
      where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)) then
    raise exception 'Customer profile projection prerequisites are missing; no changes applied';
  end if;
end $$;

create or replace function public.club_get_customer_profile_details(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare c public.club_customers%rowtype;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.create') then
    raise exception 'Member profile is not available' using errcode='42501';
  end if;
  select * into c from public.club_customers where id=p_customer_id and organisation_id=p_organisation_id;
  if not found then raise exception 'Member profile is not available' using errcode='P0002'; end if;
  return jsonb_build_object('id',c.id,'display_name',c.display_name,'email',c.email,'phone',c.phone,
    'address_line_1',c.address_line_1,'address_line_2',c.address_line_2,'town_city',c.town_city,
    'postcode',c.postcode,'date_of_birth',c.date_of_birth,'preferred_location_id',c.preferred_location_id,
    'user_id',c.user_id);
end $$;

revoke all on function public.club_get_customer_profile_details(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_customer_profile_details(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';

commit;
