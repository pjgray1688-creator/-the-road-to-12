-- Independent read-only verification of the three explicitly approved grants.
begin read only;
do $verify$
begin
  if not has_table_privilege('service_role','public.club_member_import_rows','select')
    or not has_table_privilege('service_role','public.club_member_import_identities','select')
    or not has_table_privilege('service_role','public.club_locations','select') then
    raise exception 'GoCardless service-role read grant verification failed';
  end if;
end;
$verify$;
select 'public.club_member_import_rows' as relation,
  has_table_privilege('service_role','public.club_member_import_rows','select') as service_role_select
union all select 'public.club_member_import_identities',
  has_table_privilege('service_role','public.club_member_import_identities','select')
union all select 'public.club_locations',
  has_table_privilege('service_role','public.club_locations','select');
commit;
