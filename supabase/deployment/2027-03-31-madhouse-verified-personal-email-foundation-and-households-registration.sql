-- Run only after applying the matching forward migration and reviewing its
-- embedded preflight and postflight. This records the checksum only.
begin;
do $register_verified_personal_email_foundation$
declare
  v_name constant text:='supabase/migrations/2027-03-31-madhouse-verified-personal-email-foundation-and-households.sql';
  v_checksum constant text:='ae1e327af5bb4f0b065317237f54aff28f4205a20dfa9527dc6efbea940cd82b';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_member_activation_email_verifications') is null
     or to_regclass('public.club_member_activation_email_verifications_unique_email') is not null
     or not (select relrowsecurity from pg_class where oid='public.club_member_activation_email_verifications'::regclass)
     or has_table_privilege('authenticated','public.club_member_activation_email_verifications','select')
     or position('pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0))'
       in pg_get_functiondef('public.club_verify_member_personal_email(uuid,uuid,text,text,text)'::regprocedure))=0
     or position('club_member_activation_email_verifications'
       in pg_get_functiondef('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)'::regprocedure))=0
     or position('staff_verified_emails'
       in pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations(uuid)'::regprocedure))=0
     or not has_function_privilege('authenticated','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute')
     or has_function_privilege('anon','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute') then
    raise exception 'Verified personal-email foundation postflight failed; no marker was registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Verified personal-email foundation checksum mismatch';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
    values(v_name,v_checksum,'manual-forward-release',
      'Installs private staff personal-email verification and audited RPC, then allows exact verified customer email to override historical household import ambiguity while preserving current duplicate and linked-account guards')
    on conflict(migration_name) do nothing;
end;
$register_verified_personal_email_foundation$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-03-31-madhouse-verified-personal-email-foundation-and-households.sql';
