-- Run after applying supabase/migrations/2027-03-30-production-madhouse-acceptance-access-guard.sql.
-- The migration file SHA-256 is checked here before its ledger row is written.
begin;
do $register$
declare
  v_name constant text:='supabase/migrations/2027-03-30-production-madhouse-acceptance-access-guard.sql';
  v_checksum constant text:='200cd6e0c8f0b0bc36362fa8ef7a7bfde76883885b98dc875f38268a386bb5ad';
  v_existing text; v_holder text; v_context text; v_invite text; v_membership text; v_grant text; v_pass text;
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is unavailable'; end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then raise exception 'Acceptance access guard checksum mismatch'; end if;
  select pg_get_functiondef(to_regprocedure('public.club_refresh_holder_access_projection()')) into v_holder;
  select pg_get_functiondef(to_regprocedure('public.club_get_madhouse_member_activation_delivery_context(uuid)')) into v_context;
  select pg_get_functiondef(to_regprocedure('public.club_guard_madhouse_acceptance_invitation()')) into v_invite;
  select pg_get_functiondef(to_regprocedure('public.club_guard_madhouse_acceptance_membership()')) into v_membership;
  select pg_get_functiondef(to_regprocedure('public.club_refresh_grant_access_projection()')) into v_grant;
  select pg_get_functiondef(to_regprocedure('public.club_get_my_access_pass(uuid)')) into v_pass;
  if v_holder is null or position('acceptance_test' in v_holder)=0
     or position('club_ensure_person_access_credentials' in v_holder)=0
     or v_context is null or position('testing@r12.live' in v_context)=0
     or position('testing2@r12.live' in v_context)=0 or position('acceptance_test' in v_context)=0
     or v_invite is null or position('acceptance_test' in v_invite)=0
     or v_membership is null or position('club_capability_allowed' in v_membership)=0
     or v_grant is null or position('acceptance_test' in v_grant)=0
     or v_pass is null or position('acceptance_test_no_physical_access' in v_pass)=0
     or not exists(select 1 from pg_trigger where tgrelid='public.club_access_credentials'::regclass
       and tgname='club_reject_synthetic_permanent_access_credential' and not tgisinternal and tgenabled<>'D')
     or (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active)<>2
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing@r12.live' and active)
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing2@r12.live' and active)
     or exists(select 1 from public.club_access_credentials ac join public.club_customers c
       on c.id=ac.customer_id and c.organisation_id=ac.organisation_id
       where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and c.acceptance_test
         and ac.permanent and ac.credential_type in ('pin','qr')) then
    raise exception 'Acceptance access guard postflight failed; migration not registered';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-release','Prevent permanent access credentials for synthetic acceptance members; enforce the exact acceptance invitation recipient boundary')
  on conflict(migration_name) do nothing;
end;
$register$;
commit;
