-- Run only after supabase/migrations/2026-12-21-01-club-membership-edit-and-family-setup.sql succeeds.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2026-12-21-01-club-membership-edit-and-family-setup.sql';
  v_checksum constant text:='38784449b5f4b71c04fe3e4dbe1895a6742b0df09cab6c5fc6cacf5f53074e1f';
  v_existing text;
  v_edit_definition text;
  v_expiry_definition text;
begin
  if to_regprocedure('public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)') is null
     or to_regprocedure('public.club_set_fixed_term_membership_boundary()') is null then
    raise exception 'Membership editing postflight is incomplete; migration registration was not written';
  end if;
  v_edit_definition:=pg_get_functiondef('public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)'::regprocedure);
  v_expiry_definition:=pg_get_functiondef('public.club_set_fixed_term_membership_boundary()'::regprocedure);
  if position('updated_at' in v_edit_definition)>0
     or position('billing_records_preserved' in v_edit_definition)=0
     or position('R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1' in v_expiry_definition)=0
     or not has_function_privilege('authenticated','public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)','execute')
     or has_function_privilege('anon','public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)','execute') then
    raise exception 'Membership edit function, trigger preservation, or permission postflight failed; migration registration was not written';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing is distinct from v_checksum then
    raise exception 'Membership editing migration ledger checksum differs from the committed source';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Replaces the membership edit RPC using installed columns, preserves provider and household arrangements, refreshes access projections, retains the reviewed legacy-expiry trigger exception, and exposes Family terms in authorised member-profile controls')
  on conflict(migration_name) do nothing;
  if not exists(select 1 from public.r12_schema_migrations where migration_name=v_name and checksum=v_checksum) then
    raise exception 'Membership editing migration ledger registration failed';
  end if;
end;
$register$;
commit;
