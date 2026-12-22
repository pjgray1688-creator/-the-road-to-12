-- Register the approved campaign terms against the existing Madhouse monthly
-- products. Existing catalogue prices and joining-fee definitions are untouched.
do $$
declare org uuid; expected_count integer; registered_count integer;
begin
  select id into org from public.club_organisations
   where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym' and active;
  if org is null then raise exception 'The Madhouse organisation was not found'; end if;
  select count(*) into expected_count from public.club_products
   where organisation_id=org and kind='membership' and billing='recurring' and sellable and archived_at is null
     and ((name='Standard Monthly' and price_minor=2700)
       or (name='Concession Monthly' and price_minor=2200)
       or (name='Couples Membership' and price_minor=4500));
  if expected_count<>3 then raise exception 'Expected three current monthly Madhouse products at their approved ongoing prices; found %',expected_count; end if;
  insert into public.club_membership_promotions(organisation_id,product_id,campaign_key,title,first_period_minor,starts_at,ends_at,goodie_bag_until,active,updated_at)
  select org,p.id,'2027-new-year','2027 New Year Offer',case p.name when 'Couples Membership' then 2999 else 1499 end,
    '2026-12-25 00:00:00 Europe/London'::timestamptz,
    '2027-02-01 00:00:00 Europe/London'::timestamptz,
    '2027-01-01 00:00:00 Europe/London'::timestamptz,true,now()
  from public.club_products p where p.organisation_id=org and p.kind='membership' and p.billing='recurring' and p.sellable and p.archived_at is null
    and ((p.name='Standard Monthly' and p.price_minor=2700)
      or (p.name='Concession Monthly' and p.price_minor=2200)
      or (p.name='Couples Membership' and p.price_minor=4500))
  on conflict(organisation_id,product_id,campaign_key) do update set title=excluded.title,first_period_minor=excluded.first_period_minor,
    starts_at=excluded.starts_at,ends_at=excluded.ends_at,goodie_bag_until=excluded.goodie_bag_until,active=true,updated_at=now();
  get diagnostics registered_count=row_count;
  if registered_count<>3 then raise exception 'Expected to register three Madhouse offer terms; changed %',registered_count; end if;
end; $$;
