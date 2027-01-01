-- Correct the waiver snapshot and fail closed for unaccepted flash-sale checkout.
CREATE OR REPLACE FUNCTION public.club_accept_madhouse_new_year_flash_sale_terms(p_join_request_id uuid, p_terms_version text, p_accepted boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare r public.club_membership_join_requests%rowtype; p public.club_products%rowtype; promo public.club_membership_promotions%rowtype; started timestamptz; total integer;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests where id=p_join_request_id and user_id=auth.uid() for update;
  if not found or r.membership_id is not null or r.status in ('active','completed','cancelled') then raise exception 'Joining attempt is not available' using errcode='42501'; end if;
  select * into p from public.club_products where id=r.product_id and organisation_id=r.organisation_id;
  if p.id is null or not exists(select 1 from public.club_organisations where id=r.organisation_id and slug='madhouse-gym') then
    raise exception 'This offer is not available for this membership' using errcode='22023';
  end if;
  select * into promo from public.club_membership_promotions where organisation_id=r.organisation_id and product_id=r.product_id
    and campaign_key='2027-new-years-day-flash' and active
    and statement_timestamp()>=starts_at and statement_timestamp()<ends_at for share;
  if not found then return jsonb_build_object('applied',false); end if;
  if not coalesce(p_accepted,false) or p_terms_version is distinct from 'madhouse-new-years-day-2027-12-month-v1' then
    raise exception 'Review and accept the New Year''s Day 12-month offer terms before checkout' using errcode='22023';
  end if;
  if p.name not in ('Standard Monthly','Concession Monthly','Off Peak','Off-Peak Monthly','Couples Membership')
      or p.billing<>'recurring' or p.price_minor not in (1499,2200,2700,4500) then
    raise exception 'This membership is not eligible for the New Year''s Day offer' using errcode='22023';
  end if;
  if r.stripe_checkout_session_id is not null or r.stripe_subscription_id is not null
      or r.upfront_payment_state='confirmed' or r.recurring_authority_state='confirmed' then
    raise exception 'An existing payment attempt must be resolved before applying this offer' using errcode='23514';
  end if;
  if exists(select 1 from public.club_membership_holders h
      join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=r.organisation_id and m.status='active'
        and (h.customer_id=r.customer_id or (h.user_id is not null and h.user_id=auth.uid()))) then
    raise exception 'This one-day offer is for new Madhouse members' using errcode='23514';
  end if;
  if p.name='Couples Membership' and exists(
    select 1 from public.club_madhouse_join_coparticipants co
    join public.club_customers existing_customer on existing_customer.organisation_id=co.organisation_id
      and lower(btrim(existing_customer.email))=co.normalized_email
    join public.club_membership_holders holder on holder.organisation_id=existing_customer.organisation_id
      and holder.customer_id=existing_customer.id
    join public.club_memberships existing_membership on existing_membership.organisation_id=holder.organisation_id
      and existing_membership.id=holder.membership_id and existing_membership.status='active'
      and (existing_membership.ends_at is null or existing_membership.ends_at>statement_timestamp())
    where co.join_request_id=r.id and co.organisation_id=r.organisation_id
  ) then
    raise exception 'Both holders must be new Madhouse members to use this offer' using errcode='23514';
  end if;
  started:=statement_timestamp(); total:=100+(p.price_minor*11);
  update public.club_membership_join_requests set
    promotion_id=promo.id,joining_fee_minor=0,joining_fee_waived_minor=r.joining_fee_original_minor,first_period_minor=100,upfront_amount_minor=100,
    recurring_amount_minor=p.price_minor,recurring_starts_at=started+interval '1 month',
    madhouse_offer_campaign_key=promo.campaign_key,madhouse_offer_accepted_version=p_terms_version,
    madhouse_offer_accepted_at=started,madhouse_offer_first_period_minor=100,
    madhouse_offer_recurring_amount_minor=p.price_minor,madhouse_offer_minimum_months=12,
    madhouse_offer_minimum_total_minor=total,madhouse_offer_commitment_starts_at=started,
    madhouse_offer_commitment_ends_at=started+interval '12 months',updated_at=started
  where id=r.id and user_id=auth.uid() returning * into r;
  return jsonb_build_object('applied',true,'version',r.madhouse_offer_accepted_version,
    'first_period_minor',r.madhouse_offer_first_period_minor,'recurring_amount_minor',r.madhouse_offer_recurring_amount_minor,
    'minimum_months',r.madhouse_offer_minimum_months,'minimum_total_minor',r.madhouse_offer_minimum_total_minor,
    'commitment_starts_at',r.madhouse_offer_commitment_starts_at,'commitment_ends_at',r.madhouse_offer_commitment_ends_at);
end; $function$
;
CREATE OR REPLACE FUNCTION public.club_prepare_stripe_membership_attempt(p_request_id uuid, p_replace_reference text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare r public.club_membership_join_requests%rowtype; c public.club_customers%rowtype; p public.club_products%rowtype; o public.club_organisations%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests where id=p_request_id and user_id=auth.uid() for update;
  if not found or r.membership_id is not null or r.status in ('active','completed','cancelled') then raise exception 'Joining attempt is not available' using errcode='42501'; end if;
  select * into p from public.club_products where id=r.product_id and organisation_id=r.organisation_id and sellable and archived_at is null;
  select * into c from public.club_customers where id=r.customer_id and organisation_id=r.organisation_id;
  select * into o from public.club_organisations where id=r.organisation_id and active and (member_joinable or r.madhouse_repeat_pass);
  if p.id is null or p.kind<>'membership' or c.id is null or o.id is null or r.upfront_amount_minor<=0 then
    raise exception 'Only a valid gym membership can use Franchise Stripe checkout' using errcode='22023';
  end if;
  if r.checkout_kind='monthly_recurring' and (o.slug<>'madhouse-gym' or r.recurring_provider<>'stripe') then raise exception 'Stripe subscription is not available for this join' using errcode='22023'; end if;
  if r.upfront_payment_state='confirmed' and (r.checkout_kind<>'monthly_recurring' or r.recurring_authority_state='confirmed') then raise exception 'Stripe checkout is not required' using errcode='22023'; end if;
  if r.madhouse_offer_campaign_key='2027-new-years-day-flash' or exists(select 1 from public.club_membership_promotions promo where promo.id=r.promotion_id and promo.campaign_key='2027-new-years-day-flash')
    or (r.checkout_kind='monthly_recurring' and o.slug='madhouse-gym' and (r.stripe_checkout_session_id is null or p_replace_reference is not null)
      and r.upfront_payment_state is distinct from 'confirmed' and exists(select 1 from public.club_membership_promotions promo
        where promo.organisation_id=r.organisation_id and promo.product_id=r.product_id and promo.campaign_key='2027-new-years-day-flash'
          and promo.active and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at)) then
    if r.madhouse_offer_campaign_key is distinct from '2027-new-years-day-flash'
      or r.madhouse_offer_accepted_version is distinct from 'madhouse-new-years-day-2027-12-month-v1'
      or r.madhouse_offer_accepted_at is null or r.madhouse_offer_first_period_minor is distinct from 100
      or r.first_period_minor is distinct from 100 or r.joining_fee_minor is distinct from 0 or r.upfront_amount_minor is distinct from 100
      or r.madhouse_offer_minimum_months is distinct from 12
      or r.madhouse_offer_recurring_amount_minor is distinct from r.recurring_amount_minor
      or r.madhouse_offer_minimum_total_minor is distinct from 100+(r.recurring_amount_minor*11)
      or not exists(select 1 from public.club_membership_promotions promo where promo.id=r.promotion_id
        and promo.organisation_id=r.organisation_id and promo.product_id=r.product_id
        and promo.campaign_key='2027-new-years-day-flash' and promo.active
        and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at) then
      raise exception 'The New Year''s Day offer has expired or its accepted contract is incomplete; restart joining at the current price' using errcode='22023';
    end if;
  end if;
  if p_replace_reference is not null then
    if r.stripe_checkout_session_id is distinct from p_replace_reference then raise exception 'Stripe checkout changed; resume the current attempt' using errcode='40001'; end if;
    update public.club_membership_join_requests set stripe_checkout_session_id=null,stripe_payment_intent_id=null,
      stripe_customer_id=null,stripe_subscription_id=null,stripe_subscription_status=null,stripe_latest_invoice_id=null,
      stripe_checkout_generation=stripe_checkout_generation+1,upfront_payment_state='pending',
      recurring_authority_state=case when checkout_kind='monthly_recurring' then 'pending' else recurring_authority_state end where id=r.id;
  elsif r.stripe_checkout_generation=0 then update public.club_membership_join_requests set stripe_checkout_generation=1 where id=r.id;
  end if;
  update public.club_membership_join_requests set upfront_payment_state=case when upfront_payment_state='confirmed' then 'confirmed' else 'pending' end,
    recurring_authority_state=case when checkout_kind='monthly_recurring' and recurring_authority_state<>'confirmed' then 'pending' else recurring_authority_state end,
    payment_state='pending',status='payment_pending',payment_failure_reason=null,last_activity_at=now(),updated_at=now() where id=r.id returning * into r;
  return jsonb_build_object('id',r.id,'membership_product_id',p.id,'organisation_slug',o.slug,'product_name',p.name,'currency',p.currency,'email',c.email,
    'checkout_kind',r.checkout_kind,'joining_fee_minor',r.joining_fee_minor,'joining_fee_original_minor',r.joining_fee_original_minor,
    'joining_fee_waived_minor',r.joining_fee_waived_minor,'joining_fee_promotion_name',r.joining_fee_promotion_name,
    'first_period_minor',r.first_period_minor,'recurring_amount_minor',r.recurring_amount_minor,'recurring_starts_at',r.recurring_starts_at,'madhouse_offer_campaign_key',r.madhouse_offer_campaign_key,'madhouse_offer_expires_at',(select active_promo.ends_at from public.club_membership_promotions active_promo where active_promo.id=r.promotion_id and active_promo.organisation_id=r.organisation_id and active_promo.product_id=r.product_id and active_promo.campaign_key=r.madhouse_offer_campaign_key and active_promo.active),'upfront_amount_minor',r.upfront_amount_minor,
    'stripe_checkout_session_id',r.stripe_checkout_session_id,'stripe_checkout_generation',r.stripe_checkout_generation,
    'upfront_payment_state',r.upfront_payment_state,'recurring_authority_state',r.recurring_authority_state);
end; $function$
;