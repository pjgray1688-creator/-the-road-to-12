-- Include the membership's canonical venue eligibility in day/week pass
-- confirmation email payloads. Credentials remain behind authenticated access.
begin;
do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_madhouse_join_agreement_snapshots') is null
     or to_regclass('public.club_member_notification_intents') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_locations') is null
     or to_regprocedure('public.club_queue_madhouse_join_welcome()') is null then
    raise exception 'Madhouse pass email prerequisites are missing';
  end if;
  if not exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid=t.tgrelid
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='club_membership_join_requests'
      and t.tgname='club_madhouse_join_welcome' and not t.tgisinternal
  ) then raise exception 'Madhouse welcome notification trigger is not installed'; end if;
end;
$preflight$;

create or replace function public.club_queue_madhouse_join_welcome()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_email text;
  v_name text;
  v_product public.club_products%rowtype;
  v_membership public.club_memberships%rowtype;
  v_organisation public.club_organisations%rowtype;
  v_agreement public.club_madhouse_join_agreement_snapshots%rowtype;
  v_next_payment_at timestamptz;
  v_venues text[];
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
  if new.membership_id is null or v_membership.id is null then
    raise exception 'Madhouse welcome requires the canonical membership assignment' using errcode='23514';
  end if;
  -- Issued grants are authoritative. Product definitions are a fallback only
  -- for historical memberships whose grants were not materialised.
  select coalesce(array_agg(distinct l.name order by l.name),array[]::text[]) into v_venues
  from public.club_locations l
  where l.organisation_id=new.organisation_id and l.active
    and exists (
      select 1 from public.club_entitlement_grants g
      where g.organisation_id=new.organisation_id and g.user_id=new.user_id
        and g.membership_id=new.membership_id and g.entitlement_key='gym_access'
        and g.starts_at<=now() and (g.ends_at is null or g.ends_at>now())
        and (g.scope in ('organisation','future_locations')
          or (g.scope='locations' and l.id=any(coalesce(g.location_ids,array[]::uuid[]))))
    );
  if not exists(select 1 from public.club_entitlement_grants g where g.organisation_id=new.organisation_id
      and g.membership_id=new.membership_id and g.user_id=new.user_id and g.entitlement_key='gym_access') then
    select coalesce(array_agg(distinct l.name order by l.name),array[]::text[]) into v_venues
    from public.club_locations l
    where l.organisation_id=new.organisation_id and l.active
      and exists (
        select 1 from public.club_product_entitlements e
        where e.organisation_id=new.organisation_id and e.product_id=new.product_id
          and e.entitlement_key='gym_access'
          and (e.scope in ('organisation','future_locations')
            or (e.scope='locations' and l.id=any(coalesce(e.location_ids,array[]::uuid[]))))
      );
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
      'eligibleVenues',to_jsonb(v_venues),
      'termsVersion',v_agreement.agreement_version,'termsUrl',v_agreement.agreement_url,
      'termsContent',v_agreement.agreement_content,'termsSha256',v_agreement.agreement_sha256,
      'termsAcceptedAt',v_agreement.accepted_at,'privacyNoticeUrl',v_agreement.privacy_notice_url,
      'nextPaymentAt',v_next_payment_at,'accessUrl','/member-hub/access'
    ),'membership_join_request',new.id
  ) on conflict (organisation_id,idempotency_key) do nothing;
  return new;
end; $$;
revoke all on function public.club_queue_madhouse_join_welcome() from public,anon,authenticated;

do $postflight$
begin
  if position('eligibleVenues' in pg_get_functiondef(to_regprocedure('public.club_queue_madhouse_join_welcome()'))) = 0
     or has_function_privilege('anon','public.club_queue_madhouse_join_welcome()','execute')
     or has_function_privilege('authenticated','public.club_queue_madhouse_join_welcome()','execute')
     or not exists (
       select 1 from pg_trigger t
       join pg_class c on c.oid=t.tgrelid
       join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='public' and c.relname='club_membership_join_requests'
         and t.tgname='club_madhouse_join_welcome' and not t.tgisinternal
     ) then
    raise exception 'Madhouse pass email postflight failed';
  end if;
end;
$postflight$;
commit;
