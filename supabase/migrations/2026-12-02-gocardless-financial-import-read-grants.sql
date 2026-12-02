-- Narrow read access required by the verified GoCardless financial import.
-- No write privileges or additional relations are granted.
begin;
grant select on public.club_member_import_rows to service_role;
grant select on public.club_member_import_identities to service_role;
grant select on public.club_locations to service_role;
commit;
