-- Run only after applying the linked forward migration and reviewing its
-- embedded postflight. This records the matching checksum only.
begin;
do $register_verified_personal_email$
declare
  v_name constant text:='supabase/migrations/2027-03-30-madhouse-verified-personal-email-household-override.sql';
  v_checksum constant text:='7e64b3bd720250de82c253778e082421bfbd18b5afaa1dd4fe6d1488ce8f04f1';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_member_activation_email_verifications_unique_email') is not null
     or position('pg_advisory_xact_lock(hashtextextended(p_organisation_id::text,0))'
       in pg_get_functiondef('public.club_verify_member_personal_email(uuid,uuid,text,text,text)'::regprocedure))=0
     or position('club_member_activation_email_verifications'
       in pg_get_functiondef('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)'::regprocedure))=0
     or position('staff_verified_emails'
       in pg_get_functiondef('public.club_preview_madhouse_member_activation_invitations(uuid)'::regprocedure))=0
     or not has_function_privilege('authenticated','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute')
     or has_function_privilege('anon','public.club_verify_member_personal_email(uuid,uuid,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_preview_madhouse_member_activation_invitations(uuid)','execute')
     or has_function_privilege('anon','public.club_preview_madhouse_member_activation_invitations(uuid)','execute') then
    raise exception 'Verified personal-email migration postflight failed; no marker was registered';
  end if;
  select checksum into v_existing
  from public.r12_schema_migrations
  where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Verified personal-email migration checksum mismatch';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
    values(v_name,v_checksum,'manual-forward-release',
      'Staff-verified personal email supersedes historical household import ambiguity; current duplicate and linked-account guards remain enforced')
    on conflict(migration_name) do nothing;
end;
$register_verified_personal_email$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2027-03-30-madhouse-verified-personal-email-household-override.sql';
