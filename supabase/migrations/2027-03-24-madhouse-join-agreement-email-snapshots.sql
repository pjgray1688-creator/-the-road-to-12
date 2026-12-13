-- Preserve the exact approved Madhouse agreement accepted at public joining and
-- include that immutable snapshot in the verified-payment welcome notification.
alter table public.club_membership_join_requests add column if not exists membership_terms_sha256 text;
create unique index if not exists club_membership_join_requests_id_org_uq
  on public.club_membership_join_requests(id,organisation_id);

create table if not exists public.club_madhouse_join_agreement_snapshots (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  join_request_id uuid not null,
  user_id uuid not null references auth.users(id) on delete restrict,
  agreement_version text not null check (char_length(btrim(agreement_version)) between 1 and 100),
  agreement_url text not null check (agreement_url ~ '^https://[^[:space:]]+$'),
  privacy_notice_url text not null check (privacy_notice_url ~ '^https://[^[:space:]]+$'),
  agreement_content text not null check (char_length(btrim(agreement_content))>0 and octet_length(agreement_content)<=60000),
  agreement_sha256 text not null check (agreement_sha256 ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (organisation_id,join_request_id),
  foreign key (join_request_id,organisation_id)
    references public.club_membership_join_requests(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_join_agreement_snapshots enable row level security;
revoke all on public.club_madhouse_join_agreement_snapshots from public,anon,authenticated;

create or replace function public.club_reject_madhouse_agreement_snapshot_mutation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  raise exception 'Accepted Madhouse membership agreement snapshots are immutable' using errcode='55000';
end; $$;
revoke all on function public.club_reject_madhouse_agreement_snapshot_mutation() from public,anon,authenticated;
drop trigger if exists club_madhouse_agreement_snapshot_immutable on public.club_madhouse_join_agreement_snapshots;
create trigger club_madhouse_agreement_snapshot_immutable
before update or delete on public.club_madhouse_join_agreement_snapshots
for each row execute function public.club_reject_madhouse_agreement_snapshot_mutation();

-- Bind consent to the exact displayed agreement bytes, not only a mutable URL
-- and version label. Remove the earlier callable signature so it cannot record
-- acceptance without the content digest.
drop function if exists public.club_start_madhouse_public_joining(
  uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,
  boolean,boolean,boolean,text,text,text,text,text
);
create function public.club_start_madhouse_public_joining(
  p_organisation_id uuid,p_product_id uuid,p_home_location_id uuid,p_first_name text,p_last_name text,
  p_email text,p_phone text,p_date_of_birth date,p_address_line_1 text,p_address_line_2 text,
  p_town_city text,p_postcode text,p_emergency_name text,p_emergency_phone text,
  p_terms_accepted boolean,p_privacy_accepted boolean,p_marketing_consent boolean,
  p_payment_method text,p_idempotency_key text,p_terms_version text,p_terms_url text,
  p_privacy_notice_url text,p_terms_sha256 text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,extensions as $$
declare result jsonb; v_request_id uuid; v_request public.club_membership_join_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not coalesce(p_terms_accepted,false) or length(btrim(coalesce(p_terms_version,''))) not between 1 and 100
    or length(btrim(coalesce(p_terms_url,'')))>2048 or coalesce(p_terms_url,'') !~ '^https://[^[:space:]]+$'
    or coalesce(p_terms_sha256,'') !~ '^[0-9a-f]{64}$' then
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
  ) then raise exception 'Choose an active Madhouse home gym' using errcode='22023'; end if;

  result:=public.club_start_membership_joining_optional_home_location(
    p_organisation_id,p_product_id,p_home_location_id,p_first_name,p_last_name,p_email,p_phone,p_date_of_birth,
    p_address_line_1,p_address_line_2,p_town_city,p_postcode,p_emergency_name,p_emergency_phone,
    p_terms_accepted,p_privacy_accepted,p_marketing_consent,p_payment_method,p_idempotency_key
  );
  v_request_id:=(result->'request'->>'id')::uuid;
  update public.club_membership_join_requests set
    terms_accepted_at=case when membership_terms_version is distinct from btrim(p_terms_version)
      or membership_terms_url is distinct from btrim(p_terms_url)
      or membership_terms_sha256 is distinct from p_terms_sha256 then now() else terms_accepted_at end,
    membership_terms_version=btrim(p_terms_version),membership_terms_url=btrim(p_terms_url),
    privacy_notice_url=btrim(p_privacy_notice_url),membership_terms_sha256=p_terms_sha256
    where id=v_request_id and organisation_id=p_organisation_id and user_id=auth.uid() and terms_accepted_at is not null
    returning * into v_request;
  if not found then raise exception 'Membership agreement acceptance could not be recorded' using errcode='42501'; end if;
  return jsonb_set(result,'{request}',to_jsonb(v_request),true);
end; $$;
revoke all on function public.club_start_madhouse_public_joining(
  uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,
  boolean,boolean,boolean,text,text,text,text,text,text
) from public,anon;
grant execute on function public.club_start_madhouse_public_joining(
  uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,
  boolean,boolean,boolean,text,text,text,text,text,text
) to authenticated;

create or replace function public.club_record_madhouse_join_agreement_snapshot(
  p_join_request_id uuid,p_user_id uuid,p_agreement_version text,p_agreement_url text,
  p_privacy_notice_url text,p_agreement_content text,p_agreement_sha256 text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare request_row public.club_membership_join_requests%rowtype;
        snapshot_row public.club_madhouse_join_agreement_snapshots%rowtype;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Agreement snapshots can only be stored by the trusted joining server' using errcode='42501';
  end if;
  if p_join_request_id is null or p_user_id is null or char_length(btrim(coalesce(p_agreement_version,''))) not between 1 and 100
    or coalesce(p_agreement_url,'') !~ '^https://[^[:space:]]+$'
    or coalesce(p_privacy_notice_url,'') !~ '^https://[^[:space:]]+$'
    or char_length(btrim(coalesce(p_agreement_content,'')))=0 or octet_length(p_agreement_content)>60000
    or coalesce(p_agreement_sha256,'') !~ '^[0-9a-f]{64}$'
    or encode(extensions.digest(convert_to(p_agreement_content,'UTF8'),'sha256'),'hex') is distinct from p_agreement_sha256 then
    raise exception 'The accepted membership agreement snapshot is incomplete' using errcode='22023';
  end if;
  select * into request_row from public.club_membership_join_requests
    where id=p_join_request_id and user_id=p_user_id for update;
  if not found or request_row.membership_terms_version is distinct from btrim(p_agreement_version)
    or request_row.membership_terms_url is distinct from p_agreement_url
    or request_row.membership_terms_sha256 is distinct from p_agreement_sha256
    or request_row.privacy_notice_url is distinct from p_privacy_notice_url
    or request_row.terms_accepted_at is null then
    raise exception 'The accepted agreement does not match this joining request' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=request_row.organisation_id and slug='madhouse-gym') then
    raise exception 'Madhouse agreement snapshots are restricted to the Madhouse organisation' using errcode='42501';
  end if;

  insert into public.club_madhouse_join_agreement_snapshots(
    organisation_id,join_request_id,user_id,agreement_version,agreement_url,privacy_notice_url,
    agreement_content,agreement_sha256,accepted_at
  ) values (
    request_row.organisation_id,request_row.id,request_row.user_id,btrim(p_agreement_version),p_agreement_url,
    p_privacy_notice_url,p_agreement_content,p_agreement_sha256,request_row.terms_accepted_at
  ) on conflict (organisation_id,join_request_id) do nothing;
  select * into snapshot_row from public.club_madhouse_join_agreement_snapshots
    where organisation_id=request_row.organisation_id and join_request_id=request_row.id;
  if snapshot_row.user_id is distinct from request_row.user_id
    or snapshot_row.agreement_version is distinct from btrim(p_agreement_version)
    or snapshot_row.agreement_url is distinct from p_agreement_url
    or snapshot_row.privacy_notice_url is distinct from p_privacy_notice_url
    or snapshot_row.agreement_content is distinct from p_agreement_content
    or snapshot_row.agreement_sha256 is distinct from p_agreement_sha256
    or snapshot_row.accepted_at is distinct from request_row.terms_accepted_at then
    raise exception 'An immutable agreement snapshot already exists with different accepted content' using errcode='55000';
  end if;
  return jsonb_build_object('id',snapshot_row.id,'version',snapshot_row.agreement_version,'sha256',snapshot_row.agreement_sha256,'accepted_at',snapshot_row.accepted_at);
end; $$;
revoke all on function public.club_record_madhouse_join_agreement_snapshot(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.club_record_madhouse_join_agreement_snapshot(uuid,uuid,text,text,text,text,text) to service_role;

create or replace function public.club_queue_madhouse_join_welcome()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_email text; v_name text; v_product public.club_products%rowtype; v_membership public.club_memberships%rowtype;
        v_organisation public.club_organisations%rowtype; v_agreement public.club_madhouse_join_agreement_snapshots%rowtype;
        v_next_payment_at timestamptz;
begin
  if new.status<>'active' or new.payment_state<>'confirmed'
    or (tg_op='UPDATE' and old.status='active' and old.payment_state='confirmed') then return new; end if;
  select * into v_organisation from public.club_organisations where id=new.organisation_id and slug='madhouse-gym';
  if not found then return new; end if;
  if new.terms_accepted_at is null or new.membership_terms_version is null then
    raise exception 'Madhouse joining cannot complete without the recorded accepted agreement' using errcode='23514';
  end if;
  select * into v_agreement from public.club_madhouse_join_agreement_snapshots
    where organisation_id=new.organisation_id and join_request_id=new.id and user_id=new.user_id;
  if not found or v_agreement.agreement_version is distinct from new.membership_terms_version
    or v_agreement.agreement_sha256 is distinct from new.membership_terms_sha256 then
    raise exception 'Madhouse joining cannot complete without the matching immutable agreement snapshot' using errcode='23514';
  end if;
  select email,coalesce(raw_user_meta_data->>'first_name','there') into v_email,v_name from auth.users where id=new.user_id;
  select * into v_product from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if new.membership_id is not null then
    select * into v_membership from public.club_memberships where id=new.membership_id and organisation_id=new.organisation_id;
    select next_due_at into v_next_payment_at from public.club_membership_billing_arrangements
      where organisation_id=new.organisation_id and membership_id=new.membership_id and provider_type='stripe'
      order by created_at desc limit 1;
  end if;
  if v_email is null or v_product.id is null then
    raise exception 'Madhouse welcome notification details are unavailable' using errcode='23514';
  end if;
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
      'termsVersion',v_agreement.agreement_version,'termsUrl',v_agreement.agreement_url,
      'termsContent',v_agreement.agreement_content,'termsSha256',v_agreement.agreement_sha256,
      'termsAcceptedAt',v_agreement.accepted_at,'privacyNoticeUrl',v_agreement.privacy_notice_url,
      'nextPaymentAt',v_next_payment_at,'accessUrl','/member-hub/access'
    ),'membership_join_request',new.id
  ) on conflict (organisation_id,idempotency_key) do nothing;
  return new;
end; $$;
revoke all on function public.club_queue_madhouse_join_welcome() from public,anon,authenticated;
drop trigger if exists club_madhouse_join_welcome on public.club_membership_join_requests;
create trigger club_madhouse_join_welcome after insert or update of status,payment_state on public.club_membership_join_requests
for each row execute function public.club_queue_madhouse_join_welcome();

