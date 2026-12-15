-- Close the new-join route immediately after the test completes or is abandoned.
-- Confirmed Stripe webhooks may still settle the single persisted request; the
-- database activation guard requires the signed payment state for that path.
begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('r12-madhouse-day-pass-acceptance-v1',0));
do $preflight$
begin
  if to_regclass('public.club_madhouse_day_pass_acceptance_window') is null then
    raise exception 'Day Pass acceptance control is not installed';
  end if;
  if not exists(select 1 from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Expected single Madhouse Day Pass control row is missing';
  end if;
end;
$preflight$;
update public.club_madhouse_day_pass_acceptance_window
set enabled=false,expires_at=now(),changed_at=now(),changed_by='db8c0932-ec65-40c7-b054-05b820078e5c'
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and recipient_email='testing3@r12.live';
do $postflight$
begin
  if (select enabled or expires_at>now() from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Day Pass acceptance window remains open';
  end if;
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb')
    or (select enabled or campaign_enabled from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'General joining or member invitations were changed unexpectedly';
  end if;
end;
$postflight$;
select organisation_id,recipient_email,enabled,expires_at,changed_by from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
commit;
