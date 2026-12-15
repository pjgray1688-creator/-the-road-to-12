-- Close only after both invitation emails have status sent (or redeemed) and no
-- pending delivery intent remains. Sent links remain valid until their normal
-- seven-day expiry; redemption is not gated by this delivery window.
begin;
select pg_advisory_xact_lock(hashtextextended('madhouse-controlled-acceptance-window-v1',0));
do $preflight$
begin
  if exists(
    select 1 from public.club_madhouse_member_activation_invitations i
    join public.club_customers c on c.id=i.customer_id and c.organisation_id=i.organisation_id
    where i.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and c.acceptance_test
      and c.email in ('testing@r12.live','testing2@r12.live') and i.status='queued'
  ) or exists(
    select 1 from public.club_member_notification_intents n
    where n.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
      and n.template_key='madhouse_member_invitation'
      and n.target_email in ('testing@r12.live','testing2@r12.live')
      and n.state in ('pending','queued','sending')
  ) then raise exception 'Do not close while an approved invitation is still awaiting delivery'; end if;
  if (select count(*) from public.club_madhouse_member_activation_invitations i
      join public.club_customers c on c.id=i.customer_id and c.organisation_id=i.organisation_id
      where i.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and c.acceptance_test
        and c.email in ('testing@r12.live','testing2@r12.live') and i.status in ('sent','redeemed'))<>2 then
    raise exception 'Both approved invitation emails must be confirmed sent before closure';
  end if;
end;
$preflight$;
update public.club_madhouse_acceptance_control
set enabled=false,campaign_enabled=false,changed_at=now()
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
update public.club_madhouse_acceptance_recipients
set active=false
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
  and email in ('testing@r12.live','testing2@r12.live');
do $postflight$
begin
  if exists(select 1 from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and (enabled or campaign_enabled))
    or exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and active) then
    raise exception 'Acceptance closure postflight failed';
  end if;
end;
$postflight$;
commit;
