-- Disposable PostgreSQL member-link proof tests. Caller rolls back all fixtures.
begin;
do $$
declare
  org_id uuid := 'fa44592a-1593-4ad3-a621-63a4a4bcbceb';
  owner_id uuid := '50000000-0000-4000-8000-000000000001';
  apple_user uuid := '50000000-0000-4000-8000-000000000002';
  google_user uuid := '50000000-0000-4000-8000-000000000003';
  staff_user uuid := '50000000-0000-4000-8000-000000000004';
  wrong_user uuid := '50000000-0000-4000-8000-000000000005';
  expired_user uuid := '50000000-0000-4000-8000-000000000006';
  unmatched_user uuid := '50000000-0000-4000-8000-000000000007';
  customer_id uuid := '50000000-0000-4000-8000-000000000101';
  partner_id uuid := '50000000-0000-4000-8000-000000000102';
  other_customer_id uuid := '50000000-0000-4000-8000-000000000103';
  ambiguous_customer_id uuid := '50000000-0000-4000-8000-000000000104';
  wrong_customer_id uuid := '50000000-0000-4000-8000-000000000106';
  expired_customer_id uuid := '50000000-0000-4000-8000-000000000107';
  membership_id uuid := '50000000-0000-4000-8000-000000000201';
  couple_membership_id uuid := '50000000-0000-4000-8000-000000000202';
  family_membership_id uuid := '50000000-0000-4000-8000-000000000208';
  google_membership_id uuid := '50000000-0000-4000-8000-000000000203';
  other_membership_id uuid := '50000000-0000-4000-8000-000000000204';
  ambiguous_membership_id uuid := '50000000-0000-4000-8000-000000000205';
  wrong_membership_id uuid := '50000000-0000-4000-8000-000000000206';
  expired_membership_id uuid := '50000000-0000-4000-8000-000000000207';
  product_id uuid;
  couple_product_id uuid;
  result jsonb;
  request_id uuid;
  i integer;
  original_start timestamptz := now()-interval '1 month';
  original_end timestamptz := now()+interval '1 month';
  original_pin bytea;
begin
  if to_regclass('public.club_madhouse_member_link_recovery') is null then raise exception 'Member account recovery table was not installed'; end if;
  select id into product_id from public.club_products where organisation_id=org_id and name='Standard Monthly' order by created_at limit 1;
  select id into couple_product_id from public.club_products where organisation_id=org_id and name='Couples Membership' order by created_at limit 1;
  if product_id is null or couple_product_id is null then raise exception 'Synthetic membership products are missing'; end if;
  insert into auth.users(id,email,email_confirmed_at) values
    (owner_id,'link-review-owner@example.test',now()),
    (apple_user,'9f8sw9jm5d@privaterelay.appleid.com',now()),
    (google_user,'different-google@example.test',now()),
    (staff_user,'link-review-staff@example.test',now()),
    (wrong_user,'wrong-code@example.test',now()),
    (expired_user,'expired-code@example.test',now()),
    (unmatched_user,'unmatched-code@example.test',now())
  on conflict(id) do update set email=excluded.email,email_confirmed_at=excluded.email_confirmed_at;
  insert into public.club_members(organisation_id,user_id,role,active) values(org_id,owner_id,'owner',true),(org_id,staff_user,'gym_admin',true)
  on conflict(organisation_id,user_id) do update set active=true;
  insert into public.club_customers(id,organisation_id,display_name,email,status) values
    (customer_id,org_id,'Apple Relay Fixture','original-apple@example.test','member'),
    (partner_id,org_id,'Couples Partner','partner@example.test','member'),
    (other_customer_id,org_id,'Google Email Fixture','original-google@example.test','member'),
    (ambiguous_customer_id,org_id,'Shared Email Fixture A','shared-link@example.test','member'),
    ('50000000-0000-4000-8000-000000000105',org_id,'Shared Email Fixture B','shared-link@example.test','member'),
    (wrong_customer_id,org_id,'Wrong Code Fixture','wrong-code-original@example.test','member'),
    (expired_customer_id,org_id,'Expired Code Fixture','expired-code-original@example.test','member');
  insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source) values
    (membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (couple_membership_id,org_id,couple_product_id,'active',original_start,original_end,'staff_counter_sale'),
    (family_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (google_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (other_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (ambiguous_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (wrong_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale'),
    (expired_membership_id,org_id,product_id,'active',original_start,original_end,'staff_counter_sale');
  insert into public.club_membership_holders(organisation_id,membership_id,customer_id) values
    (org_id,membership_id,customer_id),(org_id,couple_membership_id,customer_id),(org_id,couple_membership_id,partner_id),
    (org_id,family_membership_id,customer_id),(org_id,family_membership_id,partner_id),(org_id,family_membership_id,other_customer_id),
    (org_id,google_membership_id,other_customer_id),(org_id,other_membership_id,other_customer_id),
    (org_id,ambiguous_membership_id,ambiguous_customer_id),
    (org_id,ambiguous_membership_id,'50000000-0000-4000-8000-000000000105'),
    (org_id,wrong_membership_id,wrong_customer_id),(org_id,expired_membership_id,expired_customer_id);
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,paid_through_date,agreed_amount_minor,currency,frequency,billing_state)
    values(couple_membership_id,org_id,'couple',customer_id,current_date+30,4500,'GBP','monthly','active'),
      (family_membership_id,org_id,'family',customer_id,current_date+30,6000,'GBP','monthly','active');
  -- Customer creation may provision a canonical permanent PIN. Capture that
  -- fixture credential and prove linking leaves it exactly as issued.
  select ac.credential_hash into original_pin from public.club_access_credentials ac
   where ac.organisation_id=org_id and ac.customer_id='50000000-0000-4000-8000-000000000101'
     and ac.credential_type='pin' and ac.permanent and ac.status='active';
  if original_pin is null then raise exception 'Canonical permanent PIN was not provisioned for test customer'; end if;

  perform set_config('request.jwt.claim.role','service_role',true);
  result:=public.club_begin_madhouse_member_link_recovery(apple_user,' ORIGINAL-APPLE@example.test ',repeat('1',64),repeat('2',64),repeat('a',64));
  if result->>'should_send'<>'true' then raise exception 'Unique original membership email did not create an Apple relay verification challenge'; end if;
  request_id:=(result->>'challenge_id')::uuid;
  result:=public.club_verify_madhouse_member_link_recovery(apple_user,repeat('1',64),repeat('b',64));
  if result->>'state'<>'not_verified' then raise exception 'Incorrect code was accepted'; end if;
  result:=public.club_verify_madhouse_member_link_recovery(apple_user,repeat('1',64),repeat('a',64));
  if result->>'state'<>'linked' then raise exception 'Valid Apple relay recovery did not link the exact existing customer'; end if;
  result:=public.club_verify_madhouse_member_link_recovery(apple_user,repeat('1',64),repeat('a',64));
  if result->>'state'<>'not_verified' then raise exception 'Recovery code replay was accepted'; end if;
  if not exists(select 1 from public.club_customers where id=customer_id and user_id=apple_user and email='original-apple@example.test') then raise exception 'Link did not preserve original customer email'; end if;
  if not exists(select 1 from public.club_membership_holders h where h.membership_id='50000000-0000-4000-8000-000000000201' and h.user_id=apple_user and h.customer_id is null) then raise exception 'Existing membership holder was not linked to authenticated account'; end if;
  if not exists(select 1 from public.club_membership_shared_contracts sc where sc.membership_id=couple_membership_id and sc.responsible_payer_customer_id=customer_id and sc.agreed_amount_minor=4500) then raise exception 'Couples payer or agreed terms changed'; end if;
  if not exists(select 1 from public.club_membership_holders holder where holder.membership_id=couple_membership_id and holder.customer_id=partner_id) then raise exception 'Couples partner holder was changed'; end if;
  if (select count(*) from public.club_membership_holders holder where holder.membership_id=family_membership_id)=3
     and exists(select 1 from public.club_membership_shared_contracts sc where sc.membership_id=family_membership_id and sc.responsible_payer_customer_id=customer_id and sc.arrangement_kind='family') then null;
  else raise exception 'Family holders or responsible payer changed'; end if;
  if not exists(select 1 from public.club_access_credentials ac where ac.customer_id='50000000-0000-4000-8000-000000000101' and ac.credential_type='pin' and ac.credential_hash=original_pin and ac.permanent and ac.status='active') then raise exception 'Existing permanent PIN was changed or removed'; end if;
  if not exists(select 1 from public.club_memberships where id=membership_id and status='active' and starts_at=original_start and ends_at=original_end) then raise exception 'Membership state or coverage changed during account linking'; end if;

  -- Google and standard email-provider sign-ins also work when their verified
  -- R12 email differs from the single original membership email.
  result:=public.club_begin_madhouse_member_link_recovery(google_user,'original-google@example.test',repeat('3',64),repeat('4',64),repeat('c',64));
  if result->>'should_send'<>'true' then raise exception 'Different verified Google email did not receive a challenge'; end if;
  result:=public.club_verify_madhouse_member_link_recovery(google_user,repeat('3',64),repeat('c',64));
  if result->>'state'<>'linked' or not exists(select 1 from public.club_customers where id=other_customer_id and user_id=google_user and email='original-google@example.test') then raise exception 'Different-email account recovery failed'; end if;

  result:=public.club_begin_madhouse_member_link_recovery(owner_id,'shared-link@example.test',repeat('5',64),repeat('6',64),repeat('d',64));
  if result->>'should_send'<>'false' then raise exception 'Ambiguous shared membership email must not receive a self-service code'; end if;
  if not exists(select 1 from public.club_madhouse_member_link_recovery where user_id=owner_id and state='staff_review' and original_email='shared-link@example.test') then raise exception 'Ambiguous shared email was not queued for staff review'; end if;
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claim.sub',staff_user::text,true);
  result:=public.club_list_madhouse_member_link_recovery_reviews(org_id);
  if jsonb_array_length(result)<1 then raise exception 'Authorised staff cannot see the ambiguous account-link review'; end if;
  request_id:=(result->0->>'id')::uuid;
  if not public.club_resolve_madhouse_member_link_review(org_id,request_id,'Verified both household records and directed member to reception linking.') then raise exception 'Staff account-link review could not be audited and closed'; end if;
  perform set_config('request.jwt.claim.sub',google_user::text,true);
  begin
    perform public.club_list_madhouse_member_link_recovery_reviews(org_id);
    raise exception 'Unauthorised member account could list staff link reviews';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.role','service_role',true);
  result:=public.club_begin_madhouse_member_link_recovery(apple_user,'original-apple@example.test',repeat('f',64),repeat('2',64),repeat('e',64));
  if result->>'should_send'<>'false' or not exists(select 1 from public.club_madhouse_member_link_recovery where user_id=apple_user and email_digest=repeat('f',64) and state='closed') then
    raise exception 'Already linked user lookup was not safely closed and rate counted';
  end if;
  result:=public.club_begin_madhouse_member_link_recovery(wrong_user,'wrong-code-original@example.test',repeat('7',64),repeat('8',64),repeat('f',64));
  if result->>'should_send'<>'true' then raise exception 'Wrong-code test did not create a valid challenge'; end if;
  for i in 1..5 loop
    result:=public.club_verify_madhouse_member_link_recovery(wrong_user,repeat('7',64),repeat('0',64));
  end loop;
  if exists(select 1 from public.club_madhouse_member_link_recovery where user_id=wrong_user and state='pending') then raise exception 'Five invalid codes did not expire the challenge'; end if;
  -- Unmatched and already-linked lookups are recorded privately, so they
  -- consume account/IP limits without changing the generic response or sending
  -- a code. Five unmatched attempts are allowed; the sixth is throttled.
  for i in 1..5 loop
    result:=public.club_begin_madhouse_member_link_recovery(unmatched_user,'missing-'||i||'@example.test',lpad(to_hex(i),64,'a'),repeat('8',64),repeat('9',64));
    if result->>'should_send'<>'false' then raise exception 'Unmatched membership email unexpectedly created a challenge'; end if;
  end loop;
  select count(*) into i from public.club_madhouse_member_link_recovery where user_id=unmatched_user and state='closed';
  if i<>5 then raise exception 'Unmatched lookups were not counted in the private rate ledger'; end if;
  result:=public.club_begin_madhouse_member_link_recovery(unmatched_user,'sixth-missing@example.test',repeat('c',64),repeat('8',64),repeat('d',64));
  if result->>'should_send'<>'false' or (select count(*) from public.club_madhouse_member_link_recovery where user_id=unmatched_user)<>5 then
    raise exception 'Account rate limit did not stop the sixth unmatched lookup';
  end if;

  result:=public.club_begin_madhouse_member_link_recovery(expired_user,'expired-code-original@example.test',repeat('9',64),repeat('a',64),repeat('9',64));
  if result->>'should_send'<>'true' then raise exception 'Expiry test did not create a challenge'; end if;
  request_id:=(result->>'challenge_id')::uuid;
  update public.club_madhouse_member_link_recovery set expires_at=now()-interval '1 second' where id=request_id;
  result:=public.club_verify_madhouse_member_link_recovery(expired_user,repeat('9',64),repeat('9',64));
  if result->>'state'<>'not_verified' then raise exception 'Expired verification code was accepted'; end if;
  -- Both RPCs acquire the account advisory lock before locking recovery
  -- records. That shared order is the invariant that serializes concurrent
  -- starts and verification without a start/verify lock inversion.
  if position('pg_advisory_xact_lock(hashtextextended(''madhouse-member-link:''||p_user_id::text,0))' in
       pg_get_functiondef('public.club_begin_madhouse_member_link_recovery(uuid,text,text,text,text)'::regprocedure))=0
     or position('pg_advisory_xact_lock(hashtextextended(''madhouse-member-link:''||p_user_id::text,0))' in
       pg_get_functiondef('public.club_verify_madhouse_member_link_recovery(uuid,text,text)'::regprocedure))=0 then
    raise exception 'Account recovery start and verification do not share the user-lock order';
  end if;
  if has_table_privilege('authenticated','public.club_madhouse_member_link_recovery','select')
    or has_table_privilege('service_role','public.club_madhouse_member_link_recovery','select') then raise exception 'Recovery table has broad SELECT grants'; end if;
  if has_function_privilege('authenticated','public.club_verify_madhouse_member_link_recovery(uuid,text,text)','execute') then raise exception 'Authenticated clients can call service-only verification RPC'; end if;
end $$;
rollback;
