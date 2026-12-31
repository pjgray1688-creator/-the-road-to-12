begin;

do $$
declare org uuid; expected integer; actual integer;
begin
  select id into org from public.club_organisations
    where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and slug='madhouse-gym' and active;
  if org is null then raise exception 'The active Madhouse organisation was not found'; end if;
  select count(*) into expected from public.club_products p
    where p.organisation_id=org and p.kind='membership' and p.billing='recurring' and p.sellable and p.archived_at is null
      and ((p.name='Standard Monthly' and p.price_minor=2700)
        or (p.name='Concession Monthly' and p.price_minor=2200)
        or (p.name='Off Peak' and p.price_minor=1499)
        or (p.name='Couples Membership' and p.price_minor=4500));
  if expected<>4 then raise exception 'Expected the four approved monthly plans at their normal prices; found %',expected; end if;
  insert into public.club_membership_promotions(organisation_id,product_id,campaign_key,title,first_period_minor,starts_at,ends_at,goodie_bag_until,active,updated_at)
  select org,p.id,'2027-new-years-day-flash','New Year''s Day Flash Sale',100,
    '2027-01-01 00:00:00 Europe/London'::timestamptz,
    '2027-01-02 00:00:00 Europe/London'::timestamptz,
    -- Goodie bags remain part of the existing January offer and stop at the
    -- flash-sale boundary. The £1 sale itself does not extend that benefit.
    '2027-01-01 00:00:00 Europe/London'::timestamptz,true,now()
  from public.club_products p where p.organisation_id=org and p.kind='membership' and p.billing='recurring' and p.sellable and p.archived_at is null
    and ((p.name='Standard Monthly' and p.price_minor=2700)
      or (p.name='Concession Monthly' and p.price_minor=2200)
      or (p.name='Off Peak' and p.price_minor=1499)
      or (p.name='Couples Membership' and p.price_minor=4500))
  on conflict(organisation_id,product_id,campaign_key) do update set
    title=excluded.title,first_period_minor=excluded.first_period_minor,starts_at=excluded.starts_at,
    ends_at=excluded.ends_at,goodie_bag_until=excluded.goodie_bag_until,active=true,updated_at=now();
  get diagnostics actual=row_count;
  if actual<>4 then raise exception 'Expected four flash-sale rows; registered %',actual; end if;
end; $$;

alter table public.club_membership_join_requests
  add column if not exists madhouse_offer_campaign_key text,
  add column if not exists madhouse_offer_accepted_version text,
  add column if not exists madhouse_offer_accepted_at timestamptz,
  add column if not exists madhouse_offer_first_period_minor integer,
  add column if not exists madhouse_offer_recurring_amount_minor integer,
  add column if not exists madhouse_offer_minimum_months integer,
  add column if not exists madhouse_offer_minimum_total_minor integer,
  add column if not exists madhouse_offer_commitment_starts_at timestamptz,
  add column if not exists madhouse_offer_commitment_ends_at timestamptz;

alter table public.club_memberships
  add column if not exists madhouse_offer_campaign_key text,
  add column if not exists madhouse_offer_accepted_version text,
  add column if not exists madhouse_offer_accepted_at timestamptz,
  add column if not exists madhouse_offer_first_period_minor integer,
  add column if not exists madhouse_offer_recurring_amount_minor integer,
  add column if not exists madhouse_offer_minimum_months integer,
  add column if not exists madhouse_offer_minimum_total_minor integer,
  add column if not exists madhouse_offer_commitment_starts_at timestamptz,
  add column if not exists madhouse_offer_commitment_ends_at timestamptz;

create or replace function public.club_accept_madhouse_new_year_flash_sale_terms(p_join_request_id uuid,p_terms_version text,p_accepted boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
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
    promotion_id=promo.id,joining_fee_minor=0,first_period_minor=100,upfront_amount_minor=100,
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
end; $$;

create or replace function public.club_copy_madhouse_flash_sale_contract_to_membership()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.membership_id is null or new.madhouse_offer_campaign_key is null then return new; end if;
  update public.club_memberships set madhouse_offer_campaign_key=new.madhouse_offer_campaign_key,
    madhouse_offer_accepted_version=new.madhouse_offer_accepted_version,madhouse_offer_accepted_at=new.madhouse_offer_accepted_at,
    madhouse_offer_first_period_minor=new.madhouse_offer_first_period_minor,
    madhouse_offer_recurring_amount_minor=new.madhouse_offer_recurring_amount_minor,
    madhouse_offer_minimum_months=new.madhouse_offer_minimum_months,
    madhouse_offer_minimum_total_minor=new.madhouse_offer_minimum_total_minor,
    madhouse_offer_commitment_starts_at=new.madhouse_offer_commitment_starts_at,
    madhouse_offer_commitment_ends_at=new.madhouse_offer_commitment_ends_at
  where id=new.membership_id and organisation_id=new.organisation_id;
  if not found then raise exception 'Flash-sale contract could not be copied to the activated membership' using errcode='23503'; end if;
  return new;
end; $$;
drop trigger if exists club_copy_madhouse_flash_sale_contract_to_membership on public.club_membership_join_requests;
create trigger club_copy_madhouse_flash_sale_contract_to_membership after update of status,membership_id
on public.club_membership_join_requests for each row execute function public.club_copy_madhouse_flash_sale_contract_to_membership();

do $$
declare definition text; needle text; replacement text; patched text;
begin
  definition:=pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure);
  if position('''recurring_amount_minor'',r.recurring_amount_minor' in definition)=0 then
    patched:=replace(definition,
      '''first_period_minor'',r.first_period_minor,',
      '''first_period_minor'',r.first_period_minor,''recurring_amount_minor'',r.recurring_amount_minor,''recurring_starts_at'',r.recurring_starts_at,');
    if patched=definition then raise exception 'Stripe recurring-price projection changed; refusing flash-sale installation'; end if;
    definition:=patched;
  end if;
  patched:=replace(definition,
    '''recurring_starts_at'',r.recurring_starts_at,',
    '''recurring_starts_at'',r.recurring_starts_at,''madhouse_offer_campaign_key'',r.madhouse_offer_campaign_key,''madhouse_offer_expires_at'',(select active_promo.ends_at from public.club_membership_promotions active_promo where active_promo.id=r.promotion_id and active_promo.organisation_id=r.organisation_id and active_promo.product_id=r.product_id and active_promo.campaign_key=r.madhouse_offer_campaign_key and active_promo.active),');
  if patched=definition and position('madhouse_offer_expires_at' in definition)=0 then
    raise exception 'Stripe promotion expiry projection changed; refusing deadline enforcement';
  end if;
  definition:=patched;
  needle:='  if r.upfront_payment_state=''confirmed'' and (r.checkout_kind<>''monthly_recurring'' or r.recurring_authority_state=''confirmed'') then raise exception ''Stripe checkout is not required'' using errcode=''22023''; end if;';
  replacement:=needle||E'\n  if r.madhouse_offer_campaign_key=''2027-new-years-day-flash'' or exists(select 1 from public.club_membership_promotions promo where promo.id=r.promotion_id and promo.campaign_key=''2027-new-years-day-flash'') then\n    if r.madhouse_offer_campaign_key is distinct from ''2027-new-years-day-flash''\n      or r.madhouse_offer_accepted_version is distinct from ''madhouse-new-years-day-2027-12-month-v1''\n      or r.madhouse_offer_accepted_at is null or r.madhouse_offer_first_period_minor<>100\n      or r.first_period_minor<>100 or r.joining_fee_minor<>0\n      or r.madhouse_offer_minimum_months<>12\n      or r.madhouse_offer_minimum_total_minor<>100+(r.recurring_amount_minor*11)\n      or not exists(select 1 from public.club_membership_promotions promo where promo.id=r.promotion_id\n        and promo.organisation_id=r.organisation_id and promo.product_id=r.product_id\n        and promo.campaign_key=''2027-new-years-day-flash'' and promo.active\n        and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at) then\n      raise exception ''The New Year''''s Day offer has expired or its accepted contract is incomplete; restart joining at the current price'' using errcode=''22023'';\n    end if;\n  end if;';
  patched:=replace(definition,needle,replacement);
  if patched=definition then raise exception 'Stripe checkout guard definition changed; refusing flash-sale installation'; end if;
  execute patched;
end; $$;

-- Keep the post-checkout billing schedule and the recurring webhooks on the
-- catalogue amount. The first-period amount remains the verified $1 receipt.
do $$
declare definition text; patched text; replaced integer;
begin
  definition:=pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure);
  patched:=replace(definition,
    'r.stripe_customer_id,r.stripe_subscription_id,r.first_period_minor,p.currency,''monthly'',v_next',
    'r.stripe_customer_id,r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next');
  patched:=replace(patched,
    'r.stripe_subscription_id,r.first_period_minor,p.currency,''monthly'',v_next,v_period',
    'r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next,v_period');
  if position('r.stripe_customer_id,r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next' in patched)=0
     or position('r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next,v_period' in patched)=0 then
    raise exception 'Stripe activation schedule shape changed; refusing to seed a first-month amount as recurring';
  end if;
  execute patched;

  definition:=pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure);
  patched:=replace(definition,
    'and e.amount_minor=r.first_period_minor and upper(coalesce(e.currency,''''))=p.currency) then',
    'and e.amount_minor=coalesce(r.recurring_amount_minor,r.first_period_minor) and upper(coalesce(e.currency,''''))=p.currency) then');
  if patched=definition and position('e.amount_minor=coalesce(r.recurring_amount_minor,r.first_period_minor)' in definition)=0 then
    raise exception 'Stripe recurring invoice validation shape changed; refusing flash-sale activation';
  end if;
  execute patched;
end; $$;

do $$
declare definition text; patched text;
begin
  definition:=pg_get_functiondef('public.club_list_joinable_memberships(uuid)'::regprocedure);
  patched:=replace(definition,
    '''promotion_title'',promo.title,''promotion_first_period_minor'',promo.first_period_minor,',
    '''promotion_title'',promo.title,''promotion_campaign_key'',promo.campaign_key,''promotion_first_period_minor'',promo.first_period_minor,');
  patched:=replace(patched,
    'order by x.starts_at desc limit 1) promo on true',
    'order by (statement_timestamp()>=x.starts_at and statement_timestamp()<x.ends_at) desc,x.starts_at desc limit 1) promo on true');
  if patched=definition or position('promotion_campaign_key' in patched)=0 then
    raise exception 'Joinable membership promotion projection changed; refusing flash-sale installation';
  end if;
  execute patched;
end; $$;

alter function public.club_accept_madhouse_new_year_flash_sale_terms(uuid,text,boolean) owner to postgres;
revoke all on function public.club_accept_madhouse_new_year_flash_sale_terms(uuid,text,boolean),public.club_copy_madhouse_flash_sale_contract_to_membership() from public,anon;
grant execute on function public.club_accept_madhouse_new_year_flash_sale_terms(uuid,text,boolean) to authenticated;
revoke all on function public.club_copy_madhouse_flash_sale_contract_to_membership() from public,anon,authenticated;

do $$
begin
  if not has_function_privilege('authenticated','public.club_accept_madhouse_new_year_flash_sale_terms(uuid,text,boolean)','EXECUTE')
      or has_function_privilege('anon','public.club_accept_madhouse_new_year_flash_sale_terms(uuid,text,boolean)','EXECUTE')
      or position('2027-new-years-day-flash' in pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure))=0
      or position('promotion_campaign_key' in pg_get_functiondef('public.club_list_joinable_memberships(uuid)'::regprocedure))=0
      or position('r.stripe_customer_id,r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next' in pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure))=0
      or position('r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next,v_period' in pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure))=0
      or position('madhouse_offer_expires_at' in pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure))=0
      or position('e.amount_minor=coalesce(r.recurring_amount_minor,r.first_period_minor)' in pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure))=0 then
    raise exception 'Madhouse New Year flash-sale postflight failed';
  end if;
end; $$;

commit;
