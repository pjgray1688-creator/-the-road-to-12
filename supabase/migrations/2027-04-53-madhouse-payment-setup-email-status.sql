begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_existing_member_payment_flows') is null
    or to_regclass('public.club_member_notification_intents') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Payment setup email status prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='related_id')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_notification_intents' and column_name='failure_message') then
    raise exception 'Notification outbox delivery fields differ from the reviewed schema';
  end if;
end;
$preflight$;

create or replace function public.club_list_customer_existing_member_stripe_flows(p_organisation_id uuid,p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership payment details are not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c join public.club_membership_holders h
      on h.organisation_id=c.organisation_id and (h.customer_id=c.id or (h.customer_id is null and h.user_id=c.user_id))
    join public.club_memberships m on m.organisation_id=h.organisation_id and m.id=h.membership_id
      where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Member payment details are unavailable' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id',f.id,'membership_id',f.membership_id,'state',f.state,'action_kind',f.action_kind,'amount_minor',f.amount_minor,
      'currency',f.currency,'frequency',f.frequency,'next_due_at',f.next_due_at,
      'checkout_url',case when f.state='pending' then f.checkout_url else null end,
      'payment_method_type',f.stripe_payment_method_type,'card_brand',f.stripe_payment_method_brand,
      'card_last4',f.stripe_payment_method_last4,'card_exp_month',f.stripe_card_exp_month,'card_exp_year',f.stripe_card_exp_year,
      'email_delivery_state',email.state,'email_sent_at',email.sent_at,'email_last_attempt_at',email.last_attempt_at,
      'email_attempts',email.attempts,'email_failure_message',email.failure_message,
      'created_at',f.created_at,'updated_at',f.updated_at)
      order by f.created_at desc)
    from public.club_existing_member_payment_flows f
    left join lateral(select n.state,n.sent_at,n.last_attempt_at,n.attempts,n.failure_message
      from public.club_member_notification_intents n where n.organisation_id=f.organisation_id
        and n.related_type='club_existing_member_payment_flow' and n.related_id=f.id
        and n.template_key='existing_member_payment_setup'
      order by n.created_at desc,n.id desc limit 1) email on true
    where f.organisation_id=p_organisation_id and f.customer_id=p_customer_id),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_customer_existing_member_stripe_flows(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_list_customer_existing_member_stripe_flows(uuid,uuid) to authenticated;

do $postflight$
begin
  if not has_function_privilege('authenticated','public.club_list_customer_existing_member_stripe_flows(uuid,uuid)','execute')
    or has_function_privilege('anon','public.club_list_customer_existing_member_stripe_flows(uuid,uuid)','execute') then
    raise exception 'Payment setup email status function permissions are incorrect';
  end if;
end;
$postflight$;

commit;
