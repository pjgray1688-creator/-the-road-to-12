-- The historical function selected a composite product as one scalar, which PostgreSQL tried to cast to the product UUID field. Expand the row into the rowtype fields.
create or replace function public.club_start_membership_joining(
  p_organisation_id uuid,p_product_id uuid,p_location_id uuid,p_first_name text,p_last_name text,
  p_email text,p_phone text,p_date_of_birth date,p_address_line_1 text,p_address_line_2 text,
  p_town_city text,p_postcode text,p_emergency_name text,p_emergency_phone text,
  p_terms_accepted boolean,p_privacy_accepted boolean,p_marketing_consent boolean,
  p_payment_method text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_user uuid:=auth.uid(); v_auth record; v_customer public.club_customers%rowtype;
  v_product public.club_products%rowtype; v_request public.club_membership_join_requests%rowtype;
  v_status text; v_payment_state text; v_method text; v_checkout text; v_slug text;
  v_joining_fee integer:=0; v_first_period integer:=0; v_upfront integer:=0; v_fee_configured boolean:=false;
begin
  if v_user is null then raise exception 'Sign in to start joining' using errcode='42501'; end if;
  select lower(btrim(email)) email,email_confirmed_at into v_auth from auth.users where id=v_user;
  if v_auth.email_confirmed_at is null then raise exception 'Confirm your email before joining' using errcode='42501'; end if;
  if v_auth.email is distinct from lower(btrim(p_email)) then raise exception 'Joining email must match the signed-in account' using errcode='42501'; end if;
  if nullif(btrim(p_first_name),'') is null or nullif(btrim(p_last_name),'') is null or nullif(btrim(p_phone),'') is null
    or (p_date_of_birth is not null and p_date_of_birth>=current_date) or nullif(btrim(p_address_line_1),'') is null
    or nullif(btrim(p_postcode),'') is null or nullif(btrim(p_emergency_name),'') is null
    or nullif(btrim(p_emergency_phone),'') is null or not coalesce(p_terms_accepted,false)
    or not coalesce(p_privacy_accepted,false) or nullif(btrim(p_idempotency_key),'') is null then
    raise exception 'Joining details are incomplete' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=p_organisation_id and active) then raise exception 'Venue is unavailable' using errcode='22023'; end if;
  select p.* into v_product from public.club_products p join public.club_organisations o on o.id=p.organisation_id
    where p.id=p_product_id and p.organisation_id=p_organisation_id and p.kind='membership' and p.sellable and p.archived_at is null and o.active and o.member_joinable;
  select slug into v_slug from public.club_organisations where id=v_product.organisation_id;
  if not found then raise exception 'Membership product is unavailable' using errcode='22023'; end if;
  v_checkout:=case when v_product.price_minor=0 then 'free' when v_product.billing='recurring' then 'monthly_recurring'
    when v_product.duration_days=1 then 'day_pass' when v_product.duration_days=7 then 'week_pass'
    when v_product.duration_days>=365 then 'annual_one_off' else 'one_off' end;
  if v_checkout='monthly_recurring' then
    select coalesce(sum(amount_minor),0)::integer,count(*)>0 into v_joining_fee,v_fee_configured from public.club_membership_initial_charges
      where organisation_id=p_organisation_id and product_id=v_product.id and charge_type='joining_fee' and required and active;
    if v_slug='madhouse-gym' and not v_fee_configured then raise exception 'Monthly joining fee is not configured' using errcode='55000'; end if;
  end if;
  v_first_period:=case when v_product.price_minor=0 then 0 else v_product.price_minor end;
  v_upfront:=v_joining_fee+v_first_period;
  v_method:=case when v_checkout='free' then 'none' when v_checkout='monthly_recurring' then 'card_and_direct_debit'
    when v_slug='madhouse-gym' then 'card' else coalesce(nullif(p_payment_method,''),'card') end;
  if v_method not in ('none','card','direct_debit','card_and_direct_debit','staff_manual') then raise exception 'Choose a valid payment route' using errcode='22023'; end if;
  select * into v_customer from public.club_customers where organisation_id=p_organisation_id and user_id=v_user for update;
  if not found then
    if exists(select 1 from public.club_customers where organisation_id=p_organisation_id and lower(btrim(email))=v_auth.email and user_id is distinct from v_user) then raise exception 'An existing member record matches this email; claim it instead' using errcode='23505'; end if;
    insert into public.club_customers(organisation_id,user_id,display_name,email,phone,status)
      values(p_organisation_id,v_user,btrim(p_first_name)||' '||btrim(p_last_name),v_auth.email,btrim(p_phone),'customer') returning * into v_customer;
  end if;
  update public.club_customers set display_name=btrim(p_first_name)||' '||btrim(p_last_name),email=v_auth.email,phone=btrim(p_phone),
    first_name=btrim(p_first_name),last_name=btrim(p_last_name),date_of_birth=coalesce(p_date_of_birth,date_of_birth),address_line_1=btrim(p_address_line_1),
    address_line_2=nullif(btrim(p_address_line_2),''),town_city=nullif(btrim(p_town_city),''),postcode=upper(btrim(p_postcode)),
    emergency_contact_name=btrim(p_emergency_name),emergency_contact_phone=btrim(p_emergency_phone),
    terms_accepted_at=coalesce(terms_accepted_at,now()),privacy_accepted_at=coalesce(privacy_accepted_at,now()),
    marketing_consent=coalesce(p_marketing_consent,false),marketing_consent_at=case when p_marketing_consent then now() else null end,updated_at=now()
    where id=v_customer.id returning * into v_customer;
  insert into public.profiles(id,email,display_name,first_name,last_name) values(v_user,v_auth.email,v_customer.display_name,btrim(p_first_name),btrim(p_last_name))
    on conflict(id) do update set email=excluded.email,display_name=excluded.display_name,first_name=excluded.first_name,last_name=excluded.last_name;
  insert into public.club_members(organisation_id,user_id,role,active,preferred_location_id) values(p_organisation_id,v_user,'member',true,p_location_id)
    on conflict(organisation_id,user_id) do update set active=true,preferred_location_id=excluded.preferred_location_id;
  select * into v_request from public.club_membership_join_requests where organisation_id=p_organisation_id and user_id=v_user and status not in ('completed','cancelled') for update;
  v_status:=case when v_checkout='free' then 'ready_to_activate' when v_method='staff_manual' then 'staff_review' else 'payment_required' end;
  v_payment_state:=case when v_checkout='free' then 'not_required' when v_method='staff_manual' then 'pending' else 'unavailable' end;
  if found then
    update public.club_membership_join_requests set customer_id=v_customer.id,product_id=v_product.id,location_id=p_location_id,status=v_status,
      payment_method=v_method,payment_state=v_payment_state,payment_provider=case when v_method in ('card','card_and_direct_debit') then 'stripe' when v_method='direct_debit' then 'gocardless' end,
      checkout_kind=v_checkout,joining_fee_minor=v_joining_fee,first_period_minor=v_first_period,upfront_amount_minor=v_upfront,
      upfront_provider=case when v_checkout='free' then null else 'stripe' end,upfront_payment_state=case when v_checkout='free' then 'not_required' else 'unavailable' end,
      recurring_provider=case when v_checkout='monthly_recurring' then 'gocardless' end,
      recurring_authority_state=case when v_checkout='monthly_recurring' then 'unavailable' else 'not_required' end,
      billing_anchor_day=case when v_checkout='monthly_recurring' then extract(day from current_date)::integer end,
      paid_through_at=null,payment_failure_reason=null,last_activity_at=now(),reminder_eligible_at=case when v_upfront>0 then now()+interval '24 hours' end,updated_at=now()
      where id=v_request.id returning * into v_request;
  else
    insert into public.club_membership_join_requests(organisation_id,user_id,customer_id,product_id,location_id,status,idempotency_key,payment_method,payment_state,payment_provider,last_activity_at,reminder_eligible_at,
      checkout_kind,joining_fee_minor,first_period_minor,upfront_amount_minor,upfront_provider,upfront_payment_state,recurring_provider,recurring_authority_state,billing_anchor_day)
    values(p_organisation_id,v_user,v_customer.id,v_product.id,p_location_id,v_status,btrim(p_idempotency_key),v_method,v_payment_state,
      case when v_method in ('card','card_and_direct_debit') then 'stripe' when v_method='direct_debit' then 'gocardless' end,now(),case when v_upfront>0 then now()+interval '24 hours' end,
      v_checkout,v_joining_fee,v_first_period,v_upfront,case when v_checkout='free' then null else 'stripe' end,case when v_checkout='free' then 'not_required' else 'unavailable' end,
      case when v_checkout='monthly_recurring' then 'gocardless' end,case when v_checkout='monthly_recurring' then 'unavailable' else 'not_required' end,
      case when v_checkout='monthly_recurring' then extract(day from current_date)::integer end) returning * into v_request;
  end if;
  insert into public.club_member_notification_intents(organisation_id,user_id,join_request_id,category,template_key,state,idempotency_key,not_before)
    values(p_organisation_id,v_user,v_request.id,case when v_upfront>0 then 'billing' else 'member_service' end,'join_incomplete','unavailable','join-reminder:'||v_request.id,coalesce(v_request.reminder_eligible_at,now()+interval '24 hours'))
    on conflict(organisation_id,idempotency_key) do nothing;
  return jsonb_build_object('request',to_jsonb(v_request),'customer',to_jsonb(v_customer),'product',to_jsonb(v_product));
end; $$;
revoke all on function public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text) to authenticated;
