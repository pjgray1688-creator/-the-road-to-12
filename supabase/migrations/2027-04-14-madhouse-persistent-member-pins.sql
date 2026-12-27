-- Use durable customer identity for Madhouse gym PINs. Other organisations
-- retain the verified-login requirement; acceptance protections stay intact.
begin;
set local lock_timeout='5s';

do $preflight$
declare definition text; gate text; key_material bytea;
begin
  if not exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym')
    or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
    or to_regprocedure('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)') is null
    or to_regprocedure('public.club_reveal_existing_member_access_credentials(uuid,uuid)') is null
    or to_regprocedure('public.club_device_access_decision(uuid,text,text,timestamptz,text,text)') is null
    or to_regclass('public.club_access_one_permanent_type_uq') is null then
    raise exception 'Persistent Madhouse PIN prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure) into definition;
  if position('club_ensure_person_access_credentials_acceptance_base(p_organisation_id,p_customer_id)' in definition)=0
    or position('acceptance_test' in definition)=0 then raise exception 'Acceptance PIN wrapper changed'; end if;

  select pg_get_functiondef('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)'::regprocedure) into definition;
  gate:=$q$  if customer.user_id is null then
    return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
  end if;
  select exists(select 1 from auth.users u where u.id=customer.user_id
    and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) into verified;
  if not verified then
    return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
  end if;$q$;
  if position(gate in definition)=0 and position('fa44592a-1593-4ad3-a621-63a4a4bcbceb' in definition)=0 then
    raise exception 'PIN allocator gate changed; refusing an unreviewed rewrite'; end if;
  if exists(select 1 from public.club_access_credentials where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and credential_type='pin' and permanent and status='active' group by customer_id having count(*)>1) then
    raise exception 'Duplicate active Madhouse PIN allocations exist'; end if;
  select ring.key_material into key_material from public.club_access_keyring ring where ring.singleton;
  if key_material is null or exists(select 1 from public.club_access_credentials c
      where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and c.credential_type='pin' and c.permanent and c.status='active'
        and (c.secret_ciphertext is null or c.pin_length is distinct from 6
          or extensions.pgp_sym_decrypt(c.secret_ciphertext,encode(key_material,'hex')) !~ '^[0-9]{6}$'
          or c.credential_hash is distinct from extensions.hmac(convert_to(extensions.pgp_sym_decrypt(c.secret_ciphertext,encode(key_material,'hex')),'UTF8'),key_material,'sha256'))) then
    raise exception 'Existing Madhouse PIN is invalid; refusing to replace it'; end if;
end;
$preflight$;

-- Modify only the acceptance-test base allocator. Keep its projection gate,
-- encryption, PIN generation, and all non-Madhouse behavior unchanged.
do $allocator_patch$
declare definition text; gate text; replacement text; qr_anchor text; pin_only_return text;
begin
  select pg_get_functiondef('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)'::regprocedure) into definition;
  gate:=$q$  if customer.user_id is null then
    return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
  end if;
  select exists(select 1 from auth.users u where u.id=customer.user_id
    and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) into verified;
  if not verified then
    return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
  end if;$q$;
  replacement:=$q$  if p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
    select exists(select 1 from auth.users u where u.id=customer.user_id
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) into verified;
  else
    if customer.user_id is null then
      return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
    end if;
    select exists(select 1 from auth.users u where u.id=customer.user_id
      and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) into verified;
    if not verified then
      return jsonb_build_object('pin',null,'qrToken',null,'pinCredentialId',null,'qrCredentialId',null);
    end if;
  end if;$q$;
  qr_anchor:='  select * into qr_row from public.club_access_credentials';
  pin_only_return:=$q$  if p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and not verified then
    return jsonb_build_object('pin',extensions.pgp_sym_decrypt(pin_row.secret_ciphertext,encode(k,'hex')),
      'qrToken',null,'pinCredentialId',pin_row.id,'qrCredentialId',null);
  end if;
$q$;
  if position(gate in definition)>0 then definition:=replace(definition,gate,replacement);
  elsif position('fa44592a-1593-4ad3-a621-63a4a4bcbceb' in definition)=0 then raise exception 'Acceptance-base allocator changed'; end if;
  if position(pin_only_return in definition)=0 then
    if position(qr_anchor in definition)=0 then raise exception 'QR allocation point changed'; end if;
    definition:=replace(definition,qr_anchor,pin_only_return||qr_anchor);
  end if;
  execute definition;
end;
$allocator_patch$;

-- Allocate once per eligible individual holder, including each shared-contract
-- holder. Verify the encrypted credential, not just the allocator call count.
do $backfill$
declare org_id uuid; person record; projection public.club_member_access_projection%rowtype;
  key_material bytea; eligible_count integer:=0; verified_count integer:=0;
begin
  select id into strict org_id from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym';
  select ring.key_material into key_material from public.club_access_keyring ring where ring.singleton;
  for person in
    select distinct c.id as customer_id from public.club_memberships m
    join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
    join public.club_customers c on c.organisation_id=m.organisation_id and c.acceptance_test is not true
      and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
    where m.organisation_id=org_id and m.acceptance_test is not true and m.status='active'
      and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
    order by c.id
  loop
    projection:=public.club_refresh_customer_access_projection(org_id,person.customer_id);
    if coalesce(projection.access_allowed,false) and (projection.valid_from is null or projection.valid_from<=now())
      and (projection.valid_until is null or projection.valid_until>now()) then
      eligible_count:=eligible_count+1;
      perform public.club_ensure_person_access_credentials(org_id,person.customer_id);
      if not exists(select 1 from public.club_access_credentials c where c.organisation_id=org_id and c.customer_id=person.customer_id
          and c.credential_type='pin' and c.permanent and c.status='active' and c.pin_length=6 and c.secret_ciphertext is not null
          and extensions.pgp_sym_decrypt(c.secret_ciphertext,encode(key_material,'hex')) ~ '^[0-9]{6}$'
          and c.credential_hash=extensions.hmac(convert_to(extensions.pgp_sym_decrypt(c.secret_ciphertext,encode(key_material,'hex')),'UTF8'),key_material,'sha256')) then
        raise exception 'Eligible Madhouse holder did not receive a valid PIN'; end if;
      verified_count:=verified_count+1;
    end if;
  end loop;
  if verified_count<>eligible_count then raise exception 'Madhouse PIN backfill verification failed'; end if;
  raise notice 'Verified PIN allocations for % eligible Madhouse holders',verified_count;
end;
$backfill$;

do $postflight$
declare wrapper text; allocator text; staff_view text; device text;
begin
  select pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure) into wrapper;
  select pg_get_functiondef('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)'::regprocedure) into allocator;
  select pg_get_functiondef('public.club_reveal_existing_member_access_credentials(uuid,uuid)'::regprocedure) into staff_view;
  select pg_get_functiondef('public.club_device_access_decision(uuid,text,text,timestamptz,text,text)'::regprocedure) into device;
  if position('club_ensure_person_access_credentials_acceptance_base(p_organisation_id,p_customer_id)' in wrapper)=0
    or position('acceptance_test' in wrapper)=0 then raise exception 'Acceptance wrapper changed'; end if;
  if position('club_refresh_customer_access_projection(p_organisation_id,p_customer_id)' in allocator)=0
    or position('fa44592a-1593-4ad3-a621-63a4a4bcbceb' in allocator)=0 then raise exception 'Scoped allocator or access check is missing'; end if;
  if position('customer_id=p_customer_id' in staff_view)=0 or position('credential_type=''pin''' in staff_view)=0
    or not has_function_privilege('authenticated','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute')
    or has_function_privilege('anon','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute') then
    raise exception 'Staff PIN retrieval is not identity-based or permission-protected'; end if;
  if position('club_access_decide_customer(' in device)=0 then raise exception 'Akuvox no longer delegates live eligibility decisions'; end if;
end;
$postflight$;

commit;

