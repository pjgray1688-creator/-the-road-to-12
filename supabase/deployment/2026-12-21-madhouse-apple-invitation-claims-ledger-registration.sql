-- Run only after 2026-12-21-madhouse-apple-invitation-claims.sql completed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $preflight$
declare n constant text:='supabase/migrations/2026-12-21-madhouse-apple-invitation-claims.sql';
  h constant text:='3cb0eec0a121c4335568531834eec5266ef14bdd60e416094271753aaf2a43a2';
begin
  if to_regclass('public.r12_schema_migrations') is null then raise exception 'R12 migration ledger is missing'; end if;
  if exists(select 1 from public.r12_schema_migrations where migration_name in (n,regexp_replace(n,'^supabase/migrations/','')) and checksum is distinct from h) then raise exception 'Apple invitation migration checksum conflict'; end if;
  if to_regclass('public.club_madhouse_invitation_claim_proofs') is null
    or position('verified_invitation_and_name' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
    or position('i.token_hash is distinct from lower(p_token_hash)' in pg_get_functiondef('public.club_redeem_madhouse_member_activation_invitation(uuid,text)'::regprocedure))=0
    or position('e record' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))>0
    or position('club_product_entitlements entitlement' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
    or has_table_privilege('authenticated','public.club_madhouse_invitation_claim_proofs','select') then raise exception 'Apple invitation claim postflight is not installed'; end if;
end; $preflight$;
insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values('supabase/migrations/2026-12-21-madhouse-apple-invitation-claims.sql','3cb0eec0a121c4335568531834eec5266ef14bdd60e416094271753aaf2a43a2','manual-supabase-sql-editor','Validated invitation email and verified account/name proof for Apple relay activation')
on conflict(migration_name) do nothing;
do $postflight$ begin
  if not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2026-12-21-madhouse-apple-invitation-claims.sql' and checksum='3cb0eec0a121c4335568531834eec5266ef14bdd60e416094271753aaf2a43a2') then raise exception 'Apple invitation ledger registration failed'; end if;
end; $postflight$;
commit;
