-- Peter runs this only after the consolidated application is deployed and the
-- forward migration is verified/registered. Opens a two-hour, single-user
-- joining window; it does not set the general public-joining or invitation gate.
begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('r12-madhouse-day-pass-acceptance-v1',0));
do $preflight$
declare v_user uuid; v_count integer;
begin
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'General joining must remain closed';
  end if;
  if coalesce((select enabled and expires_at>now() from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'),false)
     or coalesce((select campaign_enabled from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'),false) then
    raise exception 'Existing-member invitation acceptance/campaign window must remain closed during Day Pass checkout';
  end if;
  select id into v_user from auth.users where lower(btrim(email))='testing3@r12.live' and email_confirmed_at is not null;
  if v_user is null then raise exception 'testing3@r12.live must be an existing verified R12 account'; end if;
  if exists(select 1 from public.club_customers where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and lower(btrim(email))='testing3@r12.live' and user_id is distinct from v_user) then
    raise exception 'A conflicting Madhouse customer identity exists for the approved test email';
  end if;
  if exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
    left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
    where h.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and (h.user_id=v_user or c.user_id=v_user)
      and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())) then
    raise exception 'The approved test user already has a current membership; no second Day Pass will be sold';
  end if;
  if exists(select 1 from public.club_customers c where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
    and c.user_id=v_user and (exists(select 1 from public.club_access_credentials a where a.organisation_id=c.organisation_id and a.customer_id=c.id and a.status='active')
      or exists(select 1 from public.club_entitlement_grants g where g.organisation_id=c.organisation_id and g.user_id=v_user and g.entitlement_key='gym_access' and (g.ends_at is null or g.ends_at>now())))) then
    raise exception 'The approved test account already has Madhouse access and cannot be reclassified as synthetic';
  end if;
  select count(*) into v_count from public.club_products p
    where p.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and p.kind='membership' and p.sellable and p.archived_at is null
      and p.price_minor=500 and p.currency='GBP' and p.duration_days=1 and p.billing<>'recurring';
  if v_count<>1 then raise exception 'Catalogue must contain exactly one sellable £5 GBP one-day product'; end if;
  if not exists(select 1 from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and not enabled) then
    raise exception 'Day Pass acceptance window is missing or already open';
  end if;
end;
$preflight$;
update public.club_madhouse_day_pass_acceptance_window
set enabled=true,expires_at=now()+interval '2 hours',changed_at=now(),changed_by='db8c0932-ec65-40c7-b054-05b820078e5c'
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and recipient_email='testing3@r12.live' and not enabled;
do $postflight$
begin
  if not (select enabled and expires_at>now() and recipient_email='testing3@r12.live' from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Day Pass acceptance window did not open for its exact recipient';
  end if;
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb')
    or (select enabled or campaign_enabled from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'A broad joining or invitation gate changed unexpectedly';
  end if;
end;
$postflight$;
select organisation_id,recipient_email,enabled,expires_at,changed_by from public.club_madhouse_day_pass_acceptance_window where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
commit;
