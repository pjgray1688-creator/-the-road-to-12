-- Disposable PostgreSQL regression for £1 offer acceptance and retry snapshot
-- atomicity. All fixture data is rolled back; no Stripe call is made.
begin;
set local statement_timeout='30s';

-- This final-state CI chain does not replay the already-deployed couples
-- second-holder migration. The flash acceptance function reads these three
-- columns, so provide only the empty relation required by the test path.
create table if not exists public.club_madhouse_join_coparticipants(
  join_request_id uuid primary key,
  organisation_id uuid not null,
  normalized_email text not null
);

do $test$
declare
  org uuid:='fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  venue uuid;
  standard_product uuid;
  concession_product uuid;
  flash_promo uuid;
  user_retry uuid:='57000000-0000-4000-8000-000000000901';
  user_change uuid:='57000000-0000-4000-8000-000000000902';
  user_expiry uuid:='57000000-0000-4000-8000-000000000903';
  request_retry uuid;
  request_change uuid;
  request_expiry uuid;
  result jsonb;
  before_request public.club_membership_join_requests%rowtype;
  after_request public.club_membership_join_requests%rowtype;
  standard_fee integer;
  n integer;
begin
  update public.club_organisations set active=true,member_joinable=true where id=org;
  -- The canonical disposable migration seed has the Madhouse catalogue but
  -- no active venue; the public join wrapper requires one to be present.
  insert into public.club_locations(id,organisation_id,name,active)
    values('57000000-0000-4000-8000-000000000904',org,'Flash retry test venue',true)
    on conflict(id) do update set active=true;
  select id into venue from public.club_locations where organisation_id=org and active order by id limit 1;
  select id into standard_product from public.club_products where organisation_id=org and name='Standard Monthly' and sellable and archived_at is null limit 1;
  select id into concession_product from public.club_products where organisation_id=org and name='Concession Monthly' and sellable and archived_at is null limit 1;
  select id into flash_promo from public.club_membership_promotions where organisation_id=org and product_id=standard_product and campaign_key='2027-new-years-day-flash';
  if venue is null or standard_product is null or concession_product is null or flash_promo is null then
    raise exception 'Flash retry fixture missing row(s): venue %, standard %, concession %, promo %, products %, promos %',
      venue,standard_product,concession_product,flash_promo,
      (select count(*) from public.club_products where organisation_id=org and kind='membership' and billing='recurring' and sellable and archived_at is null),
      (select count(*) from public.club_membership_promotions where organisation_id=org and campaign_key='2027-new-years-day-flash');
  end if;
  update public.club_membership_promotions set starts_at=statement_timestamp()-interval '1 hour',
    ends_at=statement_timestamp()+interval '1 hour',goodie_bag_until=statement_timestamp()+interval '1 hour'
   where id=flash_promo;
  insert into public.club_membership_initial_charges(organisation_id,product_id,charge_type,amount_minor,currency,required,active)
    values(org,standard_product,'joining_fee',2200,'GBP',true,true),
          (org,concession_product,'joining_fee',2200,'GBP',true,true)
    on conflict(organisation_id,product_id,charge_type) do update set amount_minor=excluded.amount_minor,required=true,active=true;
  select coalesce(sum(amount_minor),0)::integer into standard_fee from public.club_membership_initial_charges
   where organisation_id=org and product_id=standard_product and charge_type='joining_fee' and required and active;
  if standard_fee<>2200 then raise exception 'Fixture expected £22 configured joining fee, received %',standard_fee; end if;

  insert into auth.users(id,email,email_confirmed_at) values
    (user_retry,'fee-retry@example.invalid',statement_timestamp()),
    (user_change,'fee-change@example.invalid',statement_timestamp()),
    (user_expiry,'fee-expiry@example.invalid',statement_timestamp());
  perform set_config('request.jwt.claim.role','authenticated',true);

  -- Fresh joining, explicit acceptance, and repeated pre-checkout retries keep
  -- the original fee/waiver and the £1 / normal-recurring amounts consistent.
  perform set_config('request.jwt.claim.sub',user_retry::text,true);
  result:=public.club_start_membership_joining_optional_home_location(org,standard_product,venue,'Fee','Retry','fee-retry@example.invalid','07123456789',null,
    '1 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456780',true,true,false,'card','fee-retry-key');
  request_retry:=(result->'request'->>'id')::uuid;
  result:=public.club_accept_madhouse_new_year_flash_sale_terms(request_retry,'madhouse-new-years-day-2027-12-month-v1',true);
  if result->>'applied'<>'true' then raise exception 'Fresh £1 joining did not record accepted offer'; end if;
  select * into before_request from public.club_membership_join_requests where id=request_retry;
  if before_request.joining_fee_minor<>0 or before_request.joining_fee_original_minor<>2200
     or before_request.joining_fee_waived_minor<>2200 or before_request.first_period_minor<>100
     or before_request.upfront_amount_minor<>100 or before_request.recurring_amount_minor<>2700
     or before_request.stripe_checkout_generation<>0 then raise exception 'Accepted flash snapshot was not stored as expected'; end if;
  for n in 1..3 loop
    result:=public.club_start_membership_joining_optional_home_location(org,standard_product,venue,'Fee','Retry','fee-retry@example.invalid','07123456789',null,
      '1 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456780',true,true,false,'card','fee-retry-key');
    select * into after_request from public.club_membership_join_requests where id=request_retry;
    if after_request.joining_fee_minor<>0 or after_request.joining_fee_original_minor<>before_request.joining_fee_original_minor
       or after_request.joining_fee_waived_minor<>before_request.joining_fee_waived_minor
       or after_request.first_period_minor<>100 or after_request.upfront_amount_minor<>100
       or after_request.recurring_amount_minor<>2700 or after_request.madhouse_offer_accepted_at is distinct from before_request.madhouse_offer_accepted_at
       or after_request.madhouse_offer_minimum_months<>12 or after_request.stripe_checkout_generation<>0
       or result->'request'->>'id'<>request_retry::text then raise exception 'Retry % changed the accepted offer snapshot',n; end if;
  end loop;

  -- Changing product invalidates the previous product's offer acceptance and
  -- clears its waived fee as one constrained row update.
  perform set_config('request.jwt.claim.sub',user_change::text,true);
  result:=public.club_start_membership_joining(org,standard_product,venue,'Fee','Change','fee-change@example.invalid','07123456788',null,
    '2 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456781',true,true,false,'card','fee-change-key');
  request_change:=(result->'request'->>'id')::uuid;
  perform public.club_accept_madhouse_new_year_flash_sale_terms(request_change,'madhouse-new-years-day-2027-12-month-v1',true);
  result:=public.club_start_membership_joining(org,concession_product,venue,'Fee','Change','fee-change@example.invalid','07123456788',null,
    '2 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456781',true,true,false,'card','fee-change-key');
  select * into after_request from public.club_membership_join_requests where id=request_change;
  if after_request.product_id<>concession_product or after_request.madhouse_offer_campaign_key is not null
     or after_request.madhouse_offer_accepted_version is not null
     or after_request.joining_fee_minor+after_request.joining_fee_waived_minor<>after_request.joining_fee_original_minor then
    raise exception 'Product change retained the old flash acceptance or broke the fee snapshot invariant';
  end if;

  -- An expired application with no checkout cannot retain its one-day price.
  perform set_config('request.jwt.claim.sub',user_expiry::text,true);
  result:=public.club_start_membership_joining(org,standard_product,venue,'Fee','Expiry','fee-expiry@example.invalid','07123456787',null,
    '3 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456782',true,true,false,'card','fee-expiry-key');
  request_expiry:=(result->'request'->>'id')::uuid;
  perform public.club_accept_madhouse_new_year_flash_sale_terms(request_expiry,'madhouse-new-years-day-2027-12-month-v1',true);
  update public.club_membership_promotions set ends_at=statement_timestamp()-interval '1 second',goodie_bag_until=statement_timestamp()-interval '1 second'
    where id=flash_promo;
  result:=public.club_start_membership_joining(org,standard_product,venue,'Fee','Expiry','fee-expiry@example.invalid','07123456787',null,
    '3 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456782',true,true,false,'card','fee-expiry-key');
  select * into after_request from public.club_membership_join_requests where id=request_expiry;
  if after_request.madhouse_offer_campaign_key is not null or after_request.joining_fee_minor<>standard_fee
     or after_request.joining_fee_waived_minor<>0 or after_request.first_period_minor<>2700
     or after_request.upfront_amount_minor<>standard_fee+2700 then raise exception 'Expired flash application retained discounted terms'; end if;

  -- A Stripe session remains bound to the accepted product and cannot be
  -- silently repurposed for another membership.
  update public.club_membership_promotions set ends_at=statement_timestamp()+interval '1 hour',goodie_bag_until=statement_timestamp()+interval '1 hour'
    where id=flash_promo;
  update public.club_membership_join_requests set stripe_checkout_session_id='cs_test_retry_protection',stripe_checkout_generation=1
    where id=request_retry;
  perform set_config('request.jwt.claim.sub',user_retry::text,true);
  result:=public.club_start_membership_joining(org,standard_product,venue,'Fee','Retry','fee-retry@example.invalid','07123456789',null,
    '1 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456780',true,true,false,'card','fee-retry-key');
  select * into after_request from public.club_membership_join_requests where id=request_retry;
  if after_request.stripe_checkout_session_id<>'cs_test_retry_protection' or after_request.stripe_checkout_generation<>1
     or after_request.upfront_payment_state is distinct from before_request.upfront_payment_state then
    raise exception 'Existing Stripe checkout was modified by joining retry';
  end if;
  begin
    perform public.club_start_membership_joining(org,concession_product,venue,'Fee','Retry','fee-retry@example.invalid','07123456789',null,
      '1 Test Street',null,'Rotherham','S60 1AA','Emergency Contact','07123456780',true,true,false,'card','fee-retry-key');
    raise exception 'Existing Stripe checkout was allowed to change membership product';
  exception when check_violation then null;
  end;
  select * into after_request from public.club_membership_join_requests where id=request_retry;
  if after_request.product_id<>standard_product or after_request.stripe_checkout_session_id<>'cs_test_retry_protection' then
    raise exception 'Rejected checkout product change modified the existing Stripe attempt';
  end if;
end;
$test$;

rollback;
