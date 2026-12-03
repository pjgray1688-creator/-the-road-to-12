-- Read-only verification for the member-scoped Stripe history RPC.
begin read only;
do $verify$
declare definition text;
begin
  select pg_get_functiondef(to_regprocedure('public.club_list_customer_stripe_transactions(uuid,uuid)')) into definition;
  if definition is null or position('payments.take' in definition)=0 or position('finance.view' in definition)=0
    or position('t.organisation_id=p_organisation_id' in definition)=0
    or position('t.customer_id=p_customer_id' in definition)=0
    or position('not t.r12_duplicate' in definition)=0
    or not has_function_privilege('authenticated','public.club_list_customer_stripe_transactions(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.club_list_customer_stripe_transactions(uuid,uuid)','EXECUTE') then
    raise exception 'Member Stripe history read boundary postflight failed';
  end if;
end;
$verify$;
