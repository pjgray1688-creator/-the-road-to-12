-- Production-safe membership agreement acceptance successor.
-- Includes the missing join-request terms_accepted_at column required by the
-- committed public-joining function. No joining gate or tenant setting is changed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '240s';
select pg_advisory_xact_lock(hashtextextended('r12-production-madhouse-agreement-forward', 0));
do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_member_notification_intents') is null
     or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or not exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and active and lower(slug)='madhouse-gym') then
    raise exception 'Membership agreement prerequisites are absent';
  end if;
end;
$preflight$;
alter table public.club_membership_join_requests
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists membership_terms_version text,
  add column if not exists membership_terms_url text,
  add column if not exists privacy_notice_url text;
alter table public.club_memberships
  add column if not exists membership_terms_version text,
  add column if not exists membership_terms_url text,
  add column if not exists membership_terms_accepted_at timestamptz;

create or replace function public.club_start_madhouse_public_joining(
  p_organisation_id uuid,p_product_id uuid,p_home_location_id uuid,p_first_name text,p_last_name text,
  p_email text,p_phone text,p_date_of_birth date,p_address_line_1 text,p_address_line_2 text,
  p_town_city text,p_postcode text,p_emergency_name text,p_emergency_phone text,
  p_terms_accepted boolean,p_privacy_accepted boolean,p_marketing_consent boolean,
  p_payment_method text,p_idempotency_key text,p_terms_version text,p_terms_url text,p_privacy_notice_url text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; v_request_id uuid; v_request public.club_membership_join_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not coalesce(p_terms_accepted,false) or length(btrim(coalesce(p_terms_version,''))) not between 1 and 100
    or length(btrim(coalesce(p_terms_url,'')))>2048 or coalesce(p_terms_url,'') !~ '^https://[^[:space:]]+$' then
    raise exception 'The current Madhouse membership agreement must be reviewed and accepted' using errcode='22023';
  end if;
  if not coalesce(p_privacy_accepted,false) or length(btrim(coalesce(p_privacy_notice_url,'')))>2048
    or coalesce(p_privacy_notice_url,'') !~ '^https://[^[:space:]]+$' then
    raise exception 'The current Madhouse privacy notice must be reviewed and acknowledged' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym' and active and member_joinable) then
    raise exception 'Madhouse joining is unavailable' using errcode='42501';
  end if;
  if p_home_location_id is null or not exists(
    select 1 from public.club_locations where id=p_home_location_id and organisation_id=p_organisation_id and active
  ) then
    raise exception 'Choose an active Madhouse home gym' using errcode='22023';
  end if;
  result:=public.club_start_membership_joining_optional_home_location(
    p_organisation_id,p_product_id,p_home_location_id,p_first_name,p_last_name,p_email,p_phone,p_date_of_birth,
    p_address_line_1,p_address_line_2,p_town_city,p_postcode,p_emergency_name,p_emergency_phone,
    p_terms_accepted,p_privacy_accepted,p_marketing_consent,p_payment_method,p_idempotency_key
  );
  v_request_id:=(result->'request'->>'id')::uuid;
  update public.club_membership_join_requests set
    terms_accepted_at=case when membership_terms_version is distinct from btrim(p_terms_version) then now() else terms_accepted_at end,
    membership_terms_version=btrim(p_terms_version),membership_terms_url=btrim(p_terms_url),privacy_notice_url=btrim(p_privacy_notice_url)
    where id=v_request_id and organisation_id=p_organisation_id and user_id=auth.uid() and terms_accepted_at is not null
    returning * into v_request;
  if not found then raise exception 'Membership agreement acceptance could not be recorded' using errcode='42501'; end if;
  return jsonb_set(result,'{request}',to_jsonb(v_request),true);
end; $$;

revoke all on function public.club_start_madhouse_public_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text) from public,anon;
grant execute on function public.club_start_madhouse_public_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text) to authenticated;

create or replace function public.club_copy_join_agreement_to_membership()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.membership_id is null or new.membership_terms_version is null or new.terms_accepted_at is null then return new; end if;
  update public.club_memberships set membership_terms_version=new.membership_terms_version,
    membership_terms_url=new.membership_terms_url,membership_terms_accepted_at=new.terms_accepted_at
  where id=new.membership_id and organisation_id=new.organisation_id;
  return new;
end; $$;
revoke all on function public.club_copy_join_agreement_to_membership() from public,anon,authenticated;
drop trigger if exists club_copy_join_agreement_to_membership on public.club_membership_join_requests;
create trigger club_copy_join_agreement_to_membership after update of status,payment_state,membership_id,membership_terms_version,membership_terms_url on public.club_membership_join_requests
for each row execute function public.club_copy_join_agreement_to_membership();

-- Queue exactly one branded customer welcome only after provider-confirmed
-- payment has caused the verified membership activation.
create or replace function public.club_queue_madhouse_join_welcome()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_email text; v_name text; v_product public.club_products%rowtype; v_membership public.club_memberships%rowtype; v_organisation public.club_organisations%rowtype;
begin
  if new.status<>'active' or new.payment_state<>'confirmed'
    or (tg_op='UPDATE' and old.status='active' and old.payment_state='confirmed') then return new; end if;
  select * into v_organisation from public.club_organisations where id=new.organisation_id and slug='madhouse-gym';
  if not found or new.terms_accepted_at is null or new.membership_terms_version is null then return new; end if;
  select email,coalesce(raw_user_meta_data->>'first_name','there') into v_email,v_name from auth.users where id=new.user_id;
  select * into v_product from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if new.membership_id is not null then select * into v_membership from public.club_memberships where id=new.membership_id and organisation_id=new.organisation_id; end if;
  if v_email is null or v_product.id is null then return new; end if;
  insert into public.club_member_notification_intents(
    organisation_id,user_id,join_request_id,target_email,category,template_key,state,idempotency_key,not_before,
    sender_purpose,payload,related_type,related_id
  ) values (
    new.organisation_id,new.user_id,new.id,v_email,'member_service','madhouse_join_welcome','pending',
    'madhouse-join-welcome:'||new.id,now(),'members',jsonb_build_object(
      'name',v_name,'organisationName',v_organisation.name,'productName',v_product.name,
      'amountMinor',new.upfront_amount_minor,'currency',v_product.currency,'checkoutKind',new.checkout_kind,
      'paymentReference',new.stripe_payment_intent_id,
      'firstPeriodMinor',new.first_period_minor,'joiningFeeMinor',new.joining_fee_minor,
      'membershipStartsAt',v_membership.starts_at,'membershipEndsAt',v_membership.ends_at,
      'termsVersion',new.membership_terms_version,'termsUrl',new.membership_terms_url,
      'termsAcceptedAt',new.terms_accepted_at
    ),'membership_join_request',new.id
  ) on conflict (organisation_id,idempotency_key) do nothing;
  return new;
end; $$;

revoke all on function public.club_queue_madhouse_join_welcome() from public,anon,authenticated;
drop trigger if exists club_madhouse_join_welcome on public.club_membership_join_requests;
create trigger club_madhouse_join_welcome after insert or update of status,payment_state on public.club_membership_join_requests
for each row execute function public.club_queue_madhouse_join_welcome();

do $postflight$
begin
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='terms_accepted_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='membership_terms_version')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='membership_terms_url')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='privacy_notice_url')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='membership_terms_accepted_at')
     or to_regprocedure('public.club_start_madhouse_public_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text)') is null then
    raise exception 'Membership agreement schema/RPC postflight failed';
  end if;
  if has_function_privilege('anon','public.club_start_madhouse_public_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_start_madhouse_public_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text)','execute') then
    raise exception 'Public Madhouse joining RPC grants are incorrect';
  end if;
end;
$postflight$;
commit;
