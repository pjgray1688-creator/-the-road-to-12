-- Production-safe forward correction for canonical Madhouse join replay.
-- This updates only reviewed function bodies; it does not delete or rewrite
-- any membership, obligation, payment, or historical transaction row.
begin;
do $canonical_replay$
declare activate_fn text; finance_fn text; old_grant text; new_grant text; old_obligation text; new_obligation text;
begin
  if to_regprocedure('public.club_activate_verified_stripe_join(uuid)') is null
     or to_regprocedure('public.club_record_stripe_join_financial_event(uuid,text,text,text)') is null then
    raise exception 'Canonical replay function prerequisites are missing';
  end if;

  activate_fn:=pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure);
  old_grant:=$old_grant$
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select r.user_id,m.organisation_id,m.id,x.entitlement_key,x.scope,coalesce(x.location_ids,'{}'),x.allowance_quantity,x.allowance_period,x.discount_percent,x.discount_period,x.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_product_entitlements x where x.product_id=p.id and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=m.id and g.user_id=r.user_id and g.entitlement_key=x.entitlement_key);
$old_grant$;
  new_grant:=$new_grant$
  update public.club_entitlement_grants g set scope=x.scope,location_ids=coalesce(x.location_ids,'{}'),allowance_quantity=x.allowance_quantity,
    allowance_period=x.allowance_period,discount_percent=x.discount_percent,discount_period=x.discount_period,discount_max_uses=x.discount_max_uses,
    starts_at=m.starts_at,ends_at=m.ends_at
    from public.club_product_entitlements x where x.product_id=p.id and g.membership_id=m.id and g.user_id=r.user_id
      and g.entitlement_key=x.entitlement_key and g.source=m.source;
  insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select r.user_id,m.organisation_id,m.id,x.entitlement_key,x.scope,coalesce(x.location_ids,'{}'),x.allowance_quantity,x.allowance_period,x.discount_percent,x.discount_period,x.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_product_entitlements x where x.product_id=p.id and not exists(select 1 from public.club_entitlement_grants g where g.membership_id=m.id and g.user_id=r.user_id and g.entitlement_key=x.entitlement_key);
$new_grant$;
  if position(old_grant in activate_fn)>0 then
    activate_fn:=replace(activate_fn,old_grant,new_grant);
  elsif position('update public.club_entitlement_grants g set scope=x.scope' in activate_fn)=0 then
    raise exception 'Canonical entitlement replay block differs from reviewed definition';
  end if;
  execute activate_fn;

  finance_fn:=pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure);
  old_obligation:=$old_obligation$
        insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,
          payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,
          period_key,state,last_paid_at,last_payment_reference,coverage_start_at,coverage_end_at)
        values(r.organisation_id,a.id,r.membership_id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,
          r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',coalesce(paid_e.period_start,paid_e.provider_occurred_at),
          to_char(coalesce(paid_e.period_start,paid_e.provider_occurred_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'paid',paid_e.provider_occurred_at,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),
          coalesce(paid_e.period_start,paid_e.provider_occurred_at),coalesce(paid_e.period_end,r.paid_through_at))
          on conflict(arrangement_id,period_key) do nothing returning * into o;
$old_obligation$;
  new_obligation:=$new_obligation$
        select * into o from public.club_membership_billing_obligations where arrangement_id=a.id and state='paid'
          and last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id) order by created_at limit 1 for update;
        if o.id is null then
          insert into public.club_membership_billing_obligations(organisation_id,arrangement_id,membership_id,user_id,customer_id,provider_type,
            payment_method_family,provider_customer_reference,provider_subscription_reference,amount_minor,currency,frequency,next_due_at,
            period_key,state,last_paid_at,last_payment_reference,coverage_start_at,coverage_end_at)
          values(r.organisation_id,a.id,r.membership_id,r.user_id,r.customer_id,'stripe','recurring_card',r.stripe_customer_id,
            r.stripe_subscription_id,r.first_period_minor,p.currency,'monthly',coalesce(paid_e.period_start,paid_e.provider_occurred_at),
            to_char(coalesce(paid_e.period_start,paid_e.provider_occurred_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            'paid',paid_e.provider_occurred_at,coalesce(paid_e.invoice_id,paid_e.payment_intent_id),
            coalesce(paid_e.period_start,paid_e.provider_occurred_at),
            case when paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at) then paid_e.period_end else r.paid_through_at end)
            on conflict(arrangement_id,period_key) do nothing returning * into o;
        end if;
$new_obligation$;
  if position(old_obligation in finance_fn)>0 then
    finance_fn:=replace(finance_fn,old_obligation,new_obligation);
  elsif position('state=''paid'' and last_payment_reference=coalesce(paid_e.invoice_id,paid_e.payment_intent_id)' in finance_fn)=0 then
    raise exception 'Canonical initial-period obligation block differs from reviewed definition';
  end if;
  execute finance_fn;
end;
$canonical_replay$;
commit;
