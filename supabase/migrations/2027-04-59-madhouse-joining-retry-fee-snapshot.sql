begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_membership_promotions') is null
     or to_regclass('public.club_membership_initial_charges') is null
     or to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_start_membership_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_apply_membership_promotion_to_join()') is null
     or not exists(select 1 from pg_constraint where conrelid='public.club_membership_join_requests'::regclass
       and conname='club_join_fee_snapshot_amounts_check' and convalidated)
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='joining_fee_original_minor')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='joining_fee_waived_minor')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_join_requests' and column_name='joining_fee_promotion_name') then
    raise exception 'Madhouse joining retry fee-snapshot prerequisites are missing';
  end if;
end;
$preflight$;

-- A retry reuses the accepted, still-current flash contract only for the same
-- product. Its fee and waiver snapshots are written together so the validated
-- amount constraint never sees a transient standard-fee value. Expired offers
-- are cleared, and an existing Stripe session cannot be repurposed for a new
-- product or revived after the flash-sale deadline.
do $patch$
declare
  fn text;
  patched text;
  needle text;
  replacement text;
begin
  fn:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);

  needle:='v_fee_configured boolean:=false;';
  replacement:='v_fee_configured boolean:=false; v_preserve_flash boolean:=false;';
  if position('v_preserve_flash boolean' in fn)=0 then
    patched:=replace(fn,needle,replacement);
    if patched=fn then raise exception 'Joining function declaration changed; refusing fee-snapshot patch'; end if;
    fn:=patched;
  end if;

  needle:=$needle$select * into v_request from public.club_membership_join_requests where organisation_id=p_organisation_id and user_id=v_user and status not in ('completed','cancelled') for update;
  v_status:=case when v_checkout='free' then 'ready_to_activate' when v_method='staff_manual' then 'staff_review' else 'payment_required' end;$needle$;
  replacement:=$replacement$select * into v_request from public.club_membership_join_requests where organisation_id=p_organisation_id and user_id=v_user and status not in ('completed','cancelled') for update;
  if found then
    v_preserve_flash:=v_request.product_id=v_product.id
      and v_request.madhouse_offer_campaign_key='2027-new-years-day-flash'
      and v_request.madhouse_offer_accepted_version='madhouse-new-years-day-2027-12-month-v1'
      and v_request.madhouse_offer_accepted_at is not null
      and v_request.madhouse_offer_first_period_minor=100
      and v_request.first_period_minor=100
      and v_request.joining_fee_minor=0
      and v_request.joining_fee_original_minor=v_request.joining_fee_waived_minor
      and v_request.upfront_amount_minor=100
      and v_request.recurring_amount_minor=v_product.price_minor
      and v_request.madhouse_offer_recurring_amount_minor=v_product.price_minor
      and v_request.madhouse_offer_minimum_months=12
      and v_request.madhouse_offer_minimum_total_minor=100+(v_product.price_minor*11)
      and v_request.madhouse_offer_commitment_starts_at is not null
      and v_request.madhouse_offer_commitment_ends_at>statement_timestamp()
      and exists(select 1 from public.club_membership_promotions promo
        where promo.id=v_request.promotion_id and promo.organisation_id=p_organisation_id
          and promo.product_id=v_product.id and promo.campaign_key='2027-new-years-day-flash'
          and promo.active and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at);
    if v_request.stripe_checkout_session_id is not null
       and (v_request.product_id is distinct from v_product.id
         or (v_request.madhouse_offer_campaign_key='2027-new-years-day-flash' and not v_preserve_flash)) then
      raise exception 'This Stripe checkout can no longer be resumed; start a new application at the current offer' using errcode='23514';
    end if;
    if v_request.stripe_checkout_session_id is not null then
      return jsonb_build_object('request',to_jsonb(v_request),'customer',to_jsonb(v_customer),'product',to_jsonb(v_product));
    end if;
  end if;
  v_status:=case when v_checkout='free' then 'ready_to_activate' when v_method='staff_manual' then 'staff_review' else 'payment_required' end;$replacement$;
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Joining request lookup changed; refusing fee-snapshot patch'; end if;
  fn:=patched;

  needle:='checkout_kind=v_checkout,joining_fee_minor=v_joining_fee,first_period_minor=v_first_period,upfront_amount_minor=v_upfront,';
  replacement:='checkout_kind=v_checkout,promotion_id=case when v_preserve_flash then v_request.promotion_id when v_request.product_id is distinct from v_product.id or v_request.madhouse_offer_campaign_key=''2027-new-years-day-flash'' then null else v_request.promotion_id end,'||
    'joining_fee_minor=case when v_preserve_flash then 0 else v_joining_fee end,'||
    'joining_fee_original_minor=case when v_preserve_flash then v_request.joining_fee_original_minor else v_joining_fee end,'||
    'joining_fee_waived_minor=case when v_preserve_flash then v_request.joining_fee_waived_minor else 0 end,'||
    'joining_fee_promotion_name=case when v_preserve_flash then v_request.joining_fee_promotion_name else null end,'||
    'first_period_minor=case when v_preserve_flash then v_request.first_period_minor else v_first_period end,'||
    'upfront_amount_minor=case when v_preserve_flash then v_request.upfront_amount_minor else v_upfront end,'||
    'madhouse_offer_campaign_key=case when v_preserve_flash then v_request.madhouse_offer_campaign_key else null end,'||
    'madhouse_offer_accepted_version=case when v_preserve_flash then v_request.madhouse_offer_accepted_version else null end,'||
    'madhouse_offer_accepted_at=case when v_preserve_flash then v_request.madhouse_offer_accepted_at else null end,'||
    'madhouse_offer_first_period_minor=case when v_preserve_flash then v_request.madhouse_offer_first_period_minor else null end,'||
    'madhouse_offer_recurring_amount_minor=case when v_preserve_flash then v_request.madhouse_offer_recurring_amount_minor else null end,'||
    'madhouse_offer_minimum_months=case when v_preserve_flash then v_request.madhouse_offer_minimum_months else null end,'||
    'madhouse_offer_minimum_total_minor=case when v_preserve_flash then v_request.madhouse_offer_minimum_total_minor else null end,'||
    'madhouse_offer_commitment_starts_at=case when v_preserve_flash then v_request.madhouse_offer_commitment_starts_at else null end,'||
    'madhouse_offer_commitment_ends_at=case when v_preserve_flash then v_request.madhouse_offer_commitment_ends_at else null end,';
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Joining retry fee assignment changed; refusing fee-snapshot patch'; end if;
  execute patched;
  fn:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  needle:='checkout_kind,joining_fee_minor,first_period_minor,upfront_amount_minor,upfront_provider';
  replacement:='checkout_kind,joining_fee_minor,joining_fee_original_minor,joining_fee_waived_minor,joining_fee_promotion_name,first_period_minor,upfront_amount_minor,upfront_provider';
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Joining insert fee snapshot columns changed; refusing fee-snapshot patch'; end if;
  fn:=patched;
  needle:='v_checkout,v_joining_fee,v_first_period,v_upfront,case when v_checkout=''free'' then null else ''stripe'' end';
  replacement:='v_checkout,v_joining_fee,v_joining_fee,0,null,v_first_period,v_upfront,case when v_checkout=''free'' then null else ''stripe'' end';
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Joining insert fee snapshot values changed; refusing fee-snapshot patch'; end if;
  fn:=patched;
  execute fn;

  -- The promotion trigger also runs BEFORE the constrained row update. Keep
  -- its fee mutation internally consistent with the production snapshot
  -- constraint, including when a retry changes to a different live offer.
  fn:=pg_get_functiondef('public.club_apply_membership_promotion_to_join()'::regprocedure);
  needle:='new.joining_fee_minor:=0;';
  replacement:='new.joining_fee_minor:=0; new.joining_fee_waived_minor:=new.joining_fee_original_minor; new.joining_fee_promotion_name:=promo.title;';
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Promotion fee-waiver assignment changed; refusing atomic snapshot patch'; end if;
  fn:=patched;
  needle:='new.first_period_minor:=p.price_minor;';
  replacement:='new.joining_fee_original_minor:=new.joining_fee_minor; new.joining_fee_waived_minor:=0; new.joining_fee_promotion_name:=null; new.first_period_minor:=p.price_minor;';
  patched:=replace(fn,needle,replacement);
  if patched=fn then raise exception 'Expired promotion fee restoration changed; refusing atomic snapshot patch'; end if;
  execute patched;
end;
$patch$;

do $postflight$
declare definition text;
begin
  definition:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  if position('new.joining_fee_waived_minor:=new.joining_fee_original_minor' in pg_get_functiondef('public.club_apply_membership_promotion_to_join()'::regprocedure))=0
     or position('new.joining_fee_original_minor:=new.joining_fee_minor' in pg_get_functiondef('public.club_apply_membership_promotion_to_join()'::regprocedure))=0 then
    raise exception 'Promotion trigger does not preserve fee snapshots atomically';
  end if;
  if position('v_preserve_flash' in definition)=0
     or position('joining_fee_waived_minor=case when v_preserve_flash' in definition)=0
     or position('v_joining_fee,0,null,v_first_period' in definition)=0
     or position('This Stripe checkout can no longer be resumed' in definition)=0
     or not exists(select 1 from pg_constraint where conrelid='public.club_membership_join_requests'::regclass
       and conname='club_join_fee_snapshot_amounts_check' and convalidated) then
    raise exception 'Madhouse retry snapshot protection postflight failed';
  end if;
end;
$postflight$;

commit;
