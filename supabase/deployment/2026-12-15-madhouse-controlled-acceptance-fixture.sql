-- Run only after the forward access-guard migration is applied and the bounded
-- acceptance window is open. Creates two synthetic £27/month Standard fixtures;
-- no joining fee is charged, no billing arrangement/obligation is created, and
-- the forward guard prevents permanent PIN/QR generation.
begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('madhouse-controlled-acceptance-fixtures-v1',0));

do $fixtures$
declare
  org constant uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  r record; auth_count integer; confirmed_count integer; customer_count integer;
  c_id uuid; p_id uuid; fee_count integer; m_id uuid; memberships_count integer;
  holder_count integer; has_access_entitlement boolean;
begin
  if not exists(select 1 from public.club_madhouse_acceptance_control where organisation_id=org and enabled and not campaign_enabled) then
    raise exception 'Restricted acceptance window is not open';
  end if;
  if (select count(*) from public.club_madhouse_acceptance_recipients where organisation_id=org and active)<>2
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id=org and email='testing@r12.live' and active)
     or not exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id=org and email='testing2@r12.live' and active)
     or exists(select 1 from public.club_madhouse_acceptance_recipients where organisation_id=org and email='testing3@r12.live' and active) then
    raise exception 'Recipient table is not restricted to testing@ and testing2@';
  end if;
  if not exists(select 1 from public.club_locations where organisation_id=org and active)
     or exists(select 1 from public.club_access_devices where organisation_id=org and status='active') then
    raise exception 'Madhouse location/access hardware preflight failed; do not create fixtures';
  end if;
  select count(*),count(*) filter(where email_confirmed_at is not null) into auth_count,confirmed_count
  from auth.users where lower(btrim(email))='testing@r12.live';
  if auth_count<>1 or confirmed_count<>1 then raise exception 'testing@r12.live must be one existing verified R12 Auth account'; end if;
  if exists(select 1 from public.club_customers where organisation_id=org and user_id=(select id from auth.users where lower(email)='testing@r12.live')) then
    raise exception 'testing@r12.live is already linked to a Madhouse customer; preserve it and reconcile instead';
  end if;
  select count(*) into auth_count from auth.users where lower(btrim(email))='testing2@r12.live';
  if auth_count<>0 then raise exception 'testing2@r12.live already has an Auth account; preserve it and do not claim the new-account scenario'; end if;
  if exists(select 1 from public.club_customers where organisation_id=org and user_id is not null and lower(btrim(coalesce(email,''))) in ('testing@r12.live','testing2@r12.live')) then
    raise exception 'An approved test address is already linked; preserve it and reconcile instead';
  end if;

  select count(*),(array_agg(p.id))[1] into memberships_count,p_id from public.club_products p
  where p.organisation_id=org and p.kind='membership' and p.billing='recurring' and p.currency='GBP'
    and p.price_minor=2700 and p.sellable and p.archived_at is null
    and lower(p.name) in ('standard','standard membership');
  if memberships_count<>1 then raise exception 'Expected exactly one sellable Standard £27/month recurring catalogue product'; end if;
  select count(*) into fee_count from public.club_membership_initial_charges f
  where f.organisation_id=org and f.product_id=p_id and f.charge_type='joining_fee'
    and f.amount_minor=2200 and f.currency='GBP' and f.required and f.active;
  if fee_count<>1 then raise exception 'Standard product joining fee is not the approved £22; no fixture created'; end if;
  select exists(select 1 from public.club_product_entitlements e where e.organisation_id=org and e.product_id=p_id
    and e.entitlement_key='gym_access' and (e.scope='future_locations' or e.scope='organisation'
      or (e.scope='locations' and (select count(distinct l.id) from public.club_locations l
        where l.organisation_id=org and l.active and l.id=any(e.location_ids))>=2))) into has_access_entitlement;
  if not has_access_entitlement then raise exception 'Standard membership lacks expected Madhouse venue access entitlement'; end if;

  for r in select * from (values
    ('testing@r12.live'::text,'TEST - Existing verified R12 account'::text,'existing-account'::text),
    ('testing2@r12.live'::text,'TEST - New R12 account'::text,'new-account'::text)
  ) f(email,display_name,key_suffix) loop
    select count(*),(array_agg(c.id))[1] into customer_count,c_id from public.club_customers c
      where c.organisation_id=org and lower(btrim(coalesce(c.email,'')))=r.email;
    if customer_count=0 then
      insert into public.club_customers(organisation_id,display_name,email,status,first_name,last_name,acceptance_test)
      values(org,r.display_name,r.email,'member','TEST',case when r.key_suffix='existing-account' then 'Existing Account' else 'New Account' end,true)
      returning id into c_id;
    elsif customer_count=1 then
      if not exists(select 1 from public.club_customers c where c.id=c_id and c.acceptance_test
          and c.user_id is null and c.display_name=r.display_name) then
        raise exception 'Existing customer at % is not this exact unlinked synthetic fixture; do not modify it',r.email;
      end if;
    else raise exception 'Multiple Madhouse customer rows already use %; do not create duplicates',r.email;
    end if;

    select count(*),(array_agg(m.id))[1] into memberships_count,m_id
      from public.club_memberships m where m.organisation_id=org
        and m.assignment_idempotency_key='acceptance-2026-12-15:'||r.email;
    if memberships_count=0 then
      insert into public.club_memberships(organisation_id,product_id,status,starts_at,ends_at,source,assignment_idempotency_key,acceptance_test)
      values(org,p_id,'active',now(),null,'acceptance_test','acceptance-2026-12-15:'||r.email,true)
      returning id into m_id;
    elsif memberships_count=1 then
      if not exists(select 1 from public.club_memberships m where m.id=m_id and m.acceptance_test and m.product_id=p_id
          and m.status='active' and m.ends_at is null) then raise exception 'Existing membership fixture % differs; do not rewrite it',r.email; end if;
    else raise exception 'Duplicate idempotency memberships exist for %',r.email;
    end if;

    select count(*) into holder_count from public.club_membership_holders h
      where h.organisation_id=org and h.membership_id=m_id;
    if holder_count=0 then
      insert into public.club_membership_holders(membership_id,organisation_id,customer_id)
      values(m_id,org,c_id);
    elsif holder_count<>1 or not exists(select 1 from public.club_membership_holders h
      where h.organisation_id=org and h.membership_id=m_id and h.customer_id=c_id and h.user_id is null) then
      raise exception 'Membership holder conflict for %; do not alter existing records',r.email;
    end if;

    if exists(select 1 from public.club_membership_billing_arrangements a where a.organisation_id=org and a.membership_id=m_id)
       or exists(select 1 from public.club_membership_billing_obligations o where o.organisation_id=org and o.membership_id=m_id) then
      raise exception 'Synthetic membership unexpectedly has a collection arrangement/obligation';
    end if;
    if exists(select 1 from public.club_access_credentials ac where ac.organisation_id=org and ac.customer_id=c_id
      and ac.permanent and ac.credential_type in ('pin','qr')) then
      raise exception 'Synthetic fixture has a permanent access credential; transaction rolled back';
    end if;
  end loop;
end;
$fixtures$;
commit;

-- Result check: both rows must remain synthetic and have no permanent credentials,
-- collection arrangement or obligation. IDs are shown for use in the staff UI.
select c.id customer_id,c.email,c.acceptance_test,m.id membership_id,m.status,
  p.name product_name,p.price_minor,p.billing,p.currency,
  (select count(*) from public.club_access_credentials ac where ac.organisation_id=c.organisation_id
    and ac.customer_id=c.id and ac.permanent and ac.credential_type in ('pin','qr')) permanent_pin_qr_count,
  (select count(*) from public.club_membership_billing_arrangements a where a.organisation_id=c.organisation_id and a.membership_id=m.id) arrangement_count,
  (select count(*) from public.club_membership_billing_obligations o where o.organisation_id=c.organisation_id and o.membership_id=m.id) obligation_count
from public.club_customers c
join public.club_membership_holders h on h.organisation_id=c.organisation_id and h.customer_id=c.id
join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
  and c.acceptance_test and lower(c.email) in ('testing@r12.live','testing2@r12.live')
  and m.assignment_idempotency_key='acceptance-2026-12-15:'||c.email
order by c.email;
