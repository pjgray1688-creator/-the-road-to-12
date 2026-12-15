-- Run after the 2027-03-30 forward migration is installed/registered, and only
-- when Peter authorises sending these two already-approved test invitations.
-- This does not queue or send mail and does not enable public joining/campaigns.
begin;
select pg_advisory_xact_lock(hashtextextended('madhouse-controlled-acceptance-window-v1',0));
do $preflight$
begin
  if to_regclass('public.r12_schema_migrations') is null
     or not exists(select 1 from public.r12_schema_migrations where migration_name='supabase/migrations/2027-03-30-production-madhouse-acceptance-access-guard.sql') then
    raise exception 'Forward access-guard migration is not registered';
  end if;
  if (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
      and active and email in ('testing@r12.live','testing2@r12.live'))<>2 then
    raise exception 'The two authorised test recipients are not present';
  end if;
end;
$preflight$;
update public.club_madhouse_acceptance_recipients
set active=(email in ('testing@r12.live','testing2@r12.live'))
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
update public.club_madhouse_acceptance_control
set enabled=true,campaign_enabled=false,changed_at=now()
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
do $postflight$
begin
  if not exists(select 1 from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and enabled and not campaign_enabled)
     or (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active)<>2
     or exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and email='testing3@r12.live' and active) then
    raise exception 'Bounded acceptance window postflight failed';
  end if;
end;
$postflight$;
commit;
select organisation_id,enabled,campaign_enabled,changed_at from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
