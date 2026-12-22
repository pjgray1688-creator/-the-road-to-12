-- Madhouse 2027 New Year offer. Catalogue prices remain the ongoing monthly
-- rate; promotion terms and checkout snapshots are stored separately.
create table if not exists public.club_membership_promotions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  product_id uuid not null,
  campaign_key text not null,
  title text not null,
  first_period_minor integer not null check(first_period_minor > 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  goodie_bag_until timestamptz not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint club_membership_promotions_window check(starts_at < ends_at and goodie_bag_until <= ends_at),
  constraint club_membership_promotions_product_fk foreign key(product_id,organisation_id)
    references public.club_products(id,organisation_id) on delete cascade,
  unique(organisation_id,product_id,campaign_key)
);
create index if not exists club_membership_promotions_live_idx
  on public.club_membership_promotions(organisation_id,product_id,starts_at,ends_at) where active;
alter table public.club_membership_promotions enable row level security;
revoke all on public.club_membership_promotions from public,anon,authenticated;

alter table public.club_membership_join_requests
  add column if not exists recurring_amount_minor integer not null default 0 check(recurring_amount_minor >= 0),
  add column if not exists recurring_starts_at timestamptz,
  add column if not exists promotion_id uuid references public.club_membership_promotions(id) on delete set null,
  add column if not exists goodie_bag_eligible boolean not null default false,
  add column if not exists goodie_bag_quantity integer not null default 0 check(goodie_bag_quantity between 0 and 2),
  add column if not exists goodie_bag_recorded_at timestamptz;
update public.club_membership_join_requests j set recurring_amount_minor=p.price_minor
from public.club_products p where p.id=j.product_id and p.organisation_id=j.organisation_id and j.recurring_amount_minor=0;

create table if not exists public.club_membership_promotion_gifts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  promotion_id uuid not null references public.club_membership_promotions(id) on delete cascade,
  join_request_id uuid not null references public.club_membership_join_requests(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign_key text not null,
  quantity integer not null check(quantity in (1,2)),
  completed_at timestamptz not null,
  unique(organisation_id,campaign_key,user_id),
  unique(join_request_id)
);
alter table public.club_membership_promotion_gifts enable row level security;
revoke all on public.club_membership_promotion_gifts from public,anon,authenticated;

create or replace function public.club_apply_membership_promotion_to_join()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_products%rowtype; promo public.club_membership_promotions%rowtype;
begin
  select * into p from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if not found then return new; end if;
  new.recurring_amount_minor:=case when p.billing='recurring' then p.price_minor else 0 end;
  if new.checkout_kind='monthly_recurring' and new.membership_id is null and new.stripe_checkout_session_id is null and new.status='payment_pending' then
    if new.promotion_id is null then
      select * into promo from public.club_membership_promotions x
       where x.organisation_id=new.organisation_id and x.product_id=new.product_id and x.active
         and statement_timestamp() >= x.starts_at and statement_timestamp() < x.ends_at
       order by x.starts_at desc limit 1;
      if found then new.promotion_id:=promo.id; end if;
    else
      select * into promo from public.club_membership_promotions x
       where x.id=new.promotion_id and x.organisation_id=new.organisation_id and x.product_id=new.product_id and x.active
         and statement_timestamp() >= x.starts_at and statement_timestamp() < x.ends_at;
    end if;
    if promo.id is not null then
      new.joining_fee_minor:=0;
      new.first_period_minor:=promo.first_period_minor;
      new.upfront_amount_minor:=promo.first_period_minor;
      new.recurring_starts_at:=coalesce(new.recurring_starts_at,statement_timestamp()+interval '1 month');
    elsif new.promotion_id is not null then
      new.promotion_id:=null;
      select coalesce(sum(c.amount_minor),0)::integer into new.joining_fee_minor
        from public.club_membership_initial_charges c where c.organisation_id=new.organisation_id and c.product_id=new.product_id
          and c.charge_type='joining_fee' and c.required and c.active;
      new.first_period_minor:=p.price_minor;
      new.upfront_amount_minor:=new.joining_fee_minor+p.price_minor;
      new.recurring_starts_at:=null;
    end if;
  end if;
  return new;
end; $$;

-- Stripe checkout preparation must return both the discounted initial amount
-- and the normal recurring amount captured by the join trigger.
do $$
declare definition text; patched text;
begin
  definition:=pg_get_functiondef('public.club_prepare_stripe_membership_attempt(uuid,text)'::regprocedure);
  patched:=replace(definition,
    '''first_period_minor'',r.first_period_minor,',
    '''first_period_minor'',r.first_period_minor,''recurring_amount_minor'',r.recurring_amount_minor,''recurring_starts_at'',r.recurring_starts_at,');
  if patched=definition then raise exception 'Expected Stripe provider response was not found'; end if;
  execute patched;
end; $$;
revoke all on function public.club_apply_membership_promotion_to_join() from public,anon,authenticated;
drop trigger if exists club_apply_membership_promotion_to_join on public.club_membership_join_requests;
create trigger club_apply_membership_promotion_to_join before insert or update of product_id,checkout_kind,first_period_minor,upfront_amount_minor,joining_fee_minor,status
on public.club_membership_join_requests for each row execute function public.club_apply_membership_promotion_to_join();

create or replace function public.club_record_membership_goodie_bag_eligibility()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare promo public.club_membership_promotions%rowtype; product_name text; gift_quantity integer; gift_id uuid;
begin
  if old.completed_at is null and new.completed_at is not null and new.promotion_id is not null then
    select * into promo from public.club_membership_promotions where id=new.promotion_id and organisation_id=new.organisation_id;
    if found and new.completed_at < promo.goodie_bag_until then
      select name into product_name from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
      gift_quantity:=case when lower(coalesce(product_name,'')) like '%couple%' then 2 else 1 end;
      insert into public.club_membership_promotion_gifts(organisation_id,promotion_id,join_request_id,user_id,campaign_key,quantity,completed_at)
        values(new.organisation_id,promo.id,new.id,new.user_id,promo.campaign_key,gift_quantity,new.completed_at)
        on conflict(organisation_id,campaign_key,user_id) do nothing returning id into gift_id;
      if gift_id is not null then
        new.goodie_bag_eligible:=true;
        new.goodie_bag_quantity:=gift_quantity;
        new.goodie_bag_recorded_at:=new.completed_at;
      end if;
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.club_record_membership_goodie_bag_eligibility() from public,anon,authenticated;
drop trigger if exists club_record_membership_goodie_bag_eligibility on public.club_membership_join_requests;
create trigger club_record_membership_goodie_bag_eligibility before update of status,completed_at on public.club_membership_join_requests
for each row execute function public.club_record_membership_goodie_bag_eligibility();

create or replace function public.club_list_joinable_memberships(p_organisation_id uuid)
returns setof jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
  'id',p.id,'organisation_id',p.organisation_id,'name',p.name,'kind',p.kind,'price_minor',p.price_minor,
  'currency',p.currency,'billing',p.billing,'duration_days',p.duration_days,'sellable',p.sellable,
  'joining_fee_minor',case when promo.active and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at then 0 when p.billing='recurring' or (o.slug='madhouse-gym' and p.duration_days>=365) then coalesce(charges.joining_fee_minor,0) else 0 end,
  'joining_fee_configured',case when (promo.active and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at) or p.price_minor=0 or not (p.billing='recurring' or (o.slug='madhouse-gym' and p.duration_days>=365)) then true else coalesce(charges.configured,false) end,
  'checkout_kind',case when p.price_minor=0 then 'free' when p.billing='recurring' then 'monthly_recurring' when p.duration_days=1 then 'day_pass' when p.duration_days=7 then 'week_pass' when p.duration_days>=365 then 'annual_one_off' else 'one_off' end,
  'promotion_title',promo.title,'promotion_first_period_minor',promo.first_period_minor,
  'promotion_starts_at',promo.starts_at,'promotion_ends_at',promo.ends_at,'promotion_goodie_bag_until',promo.goodie_bag_until,
  'promotion_available',promo.active and statement_timestamp()>=promo.starts_at and statement_timestamp()<promo.ends_at
 )
 from public.club_products p join public.club_organisations o on o.id=p.organisation_id and o.active and o.member_joinable
 left join lateral (select sum(c.amount_minor)::integer joining_fee_minor,count(*)>0 configured from public.club_membership_initial_charges c where c.organisation_id=p.organisation_id and c.product_id=p.id and c.charge_type='joining_fee' and c.required and c.active) charges on true
 left join lateral (select x.* from public.club_membership_promotions x where x.organisation_id=p.organisation_id and x.product_id=p.id and x.active and statement_timestamp()<x.ends_at order by x.starts_at desc limit 1) promo on true
 where p.organisation_id=p_organisation_id and p.kind='membership' and p.sellable and p.archived_at is null and (o.slug<>'madhouse-gym' or p.price_minor>0)
 order by p.name;
$$;
revoke all on function public.club_list_joinable_memberships(uuid) from public,anon,authenticated;
grant execute on function public.club_list_joinable_memberships(uuid) to anon,authenticated;

create or replace function public.club_list_membership_promotions(p_organisation_id uuid)
returns setof jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership terms are not permitted' using errcode='42501'; end if;
 return query select jsonb_build_object('id',x.id,'product_id',p.id,'product_name',p.name,'price_minor',p.price_minor,'title',coalesce(x.title,'2027 New Year Offer'),'first_period_minor',x.first_period_minor,'starts_at',x.starts_at,'ends_at',x.ends_at,'goodie_bag_until',x.goodie_bag_until,'active',coalesce(x.active,false))
 from public.club_products p left join public.club_membership_promotions x on x.product_id=p.id and x.organisation_id=p.organisation_id and x.campaign_key='2027-new-year'
 where p.organisation_id=p_organisation_id and p.kind='membership' and p.billing='recurring' and p.sellable and p.archived_at is null
   and p.name in ('Standard Monthly','Concession Monthly','Couples Membership') order by p.name;
end; $$;
revoke all on function public.club_list_membership_promotions(uuid) from public,anon;
grant execute on function public.club_list_membership_promotions(uuid) to authenticated;

create or replace function public.club_save_membership_promotion(p_organisation_id uuid,p_product_id uuid,p_first_period_minor integer,p_starts_at timestamptz,p_ends_at timestamptz,p_goodie_bag_until timestamptz,p_active boolean default true)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_products%rowtype; result public.club_membership_promotions%rowtype;
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership terms are not permitted' using errcode='42501'; end if;
 if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym') then raise exception 'Promotion is unavailable' using errcode='22023'; end if;
 select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id and kind='membership' and billing='recurring' and sellable and archived_at is null and name in ('Standard Monthly','Concession Monthly','Couples Membership');
 if not found or p.price_minor<=0 or p_first_period_minor<=0 or p_first_period_minor>=p.price_minor or p_starts_at>=p_ends_at or p_goodie_bag_until>p_ends_at then raise exception 'Promotion terms are invalid' using errcode='22023'; end if;
 insert into public.club_membership_promotions(organisation_id,product_id,campaign_key,title,first_period_minor,starts_at,ends_at,goodie_bag_until,active,updated_at)
 values(p_organisation_id,p_product_id,'2027-new-year','2027 New Year Offer',p_first_period_minor,p_starts_at,p_ends_at,p_goodie_bag_until,p_active,now())
 on conflict(organisation_id,product_id,campaign_key) do update set first_period_minor=excluded.first_period_minor,starts_at=excluded.starts_at,ends_at=excluded.ends_at,goodie_bag_until=excluded.goodie_bag_until,active=excluded.active,updated_at=now()
 returning * into result;
 return to_jsonb(result);
end; $$;
revoke all on function public.club_save_membership_promotion(uuid,uuid,integer,timestamptz,timestamptz,timestamptz,boolean) from public,anon;
grant execute on function public.club_save_membership_promotion(uuid,uuid,integer,timestamptz,timestamptz,timestamptz,boolean) to authenticated;

create or replace function public.club_list_membership_promotion_gifts(p_organisation_id uuid)
returns setof jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then raise exception 'Membership gift records are not permitted' using errcode='42501'; end if;
 return query select jsonb_build_object('member_name',coalesce(nullif(c.display_name,''),'Member'),'product_name',p.name,'quantity',g.quantity,'completed_at',g.completed_at)
 from public.club_membership_promotion_gifts g join public.club_membership_join_requests j on j.id=g.join_request_id and j.organisation_id=g.organisation_id
 join public.club_products p on p.id=j.product_id and p.organisation_id=j.organisation_id
 left join public.club_customers c on c.id=j.customer_id and c.organisation_id=j.organisation_id
 where g.organisation_id=p_organisation_id order by g.completed_at desc;
end; $$;
revoke all on function public.club_list_membership_promotion_gifts(uuid) from public,anon;
grant execute on function public.club_list_membership_promotion_gifts(uuid) to authenticated;

-- Keep the normal monthly amount in the first billing obligation; the
-- first-period value remains the amount validated against the joining charge.
do $$
declare definition text; patched text;
begin
  definition:=pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure);
  patched:=replace(definition,
    'r.stripe_customer_id,r.stripe_subscription_id,r.first_period_minor,p.currency,''monthly'',v_next',
    'r.stripe_customer_id,r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next');
  patched:=replace(patched,
    'r.stripe_subscription_id,r.first_period_minor,p.currency,''monthly'',v_next,v_period',
    'r.stripe_subscription_id,r.recurring_amount_minor,p.currency,''monthly'',v_next,v_period');
  if patched=definition then raise exception 'Expected Stripe activation schedule seed was not found'; end if;
  execute patched;
end; $$;

do $$
declare definition text; patched text;
begin
  definition:=pg_get_functiondef('public.club_record_join_provider_event(uuid,text,text,text,integer,text,timestamptz)'::regprocedure);
  patched:=replace(definition,'r.first_period_minor,p.currency,''monthly''','r.recurring_amount_minor,p.currency,''monthly''');
  if patched=definition then raise exception 'Expected recurring billing seed was not found'; end if;
  execute patched;
end; $$;

do $$
declare definition text; patched text;
begin
  definition:=pg_get_functiondef('public.club_record_stripe_membership_event(uuid,integer,text,text,timestamptz,text,text,text,text,text,text,integer,text,text,text,timestamptz,timestamptz)'::regprocedure);
  patched:=replace(definition,'r.first_period_minor,p.currency,''monthly''','r.recurring_amount_minor,p.currency,''monthly''');
  if patched=definition then
    if position('a.provider_subscription_reference,a.amount_minor,a.currency,''monthly''' in definition)=0 then
      raise exception 'Expected Stripe recurring schedule seed was not found';
    end if;
  else
    execute patched;
  end if;
end; $$;
