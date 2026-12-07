-- Stripe webhook finance events are authenticated by Stripe signatures and
-- recorded in the immutable provider event ledger. They have no user actor;
-- only add a user audit row when a real authenticated user initiated the call.
begin;
do $audit_context$
declare fn text; old_block text; new_block text;
begin
  fn:=pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure);
  old_block:=$old$
    if source_event_added then
      insert into public.club_audit_events(organisation_id,action,target_type,target_id,metadata)
      values(r.organisation_id,'stripe.membership_financial_event_recorded','provider_financial_transaction',tx.id,
        jsonb_build_object('join_request_id',r.id,'provider_event_key',e.provider_event_key,'amount_minor',e.amount_minor,
          'currency',p.currency,'joining_fee_revenue_minor',joining_revenue,'membership_period_revenue_minor',membership_revenue,
          'provider_transaction_reference',tx.provider_transaction_reference));
    end if;
$old$;
  new_block:=$new$
    if source_event_added and auth.uid() is not null then
      insert into public.club_audit_events(organisation_id,actor_user_id,action,target_type,target_id,metadata)
      values(r.organisation_id,auth.uid(),'stripe.membership_financial_event_recorded','provider_financial_transaction',tx.id,
        jsonb_build_object('join_request_id',r.id,'provider_event_key',e.provider_event_key,'amount_minor',e.amount_minor,
          'currency',p.currency,'joining_fee_revenue_minor',joining_revenue,'membership_period_revenue_minor',membership_revenue,
          'provider_transaction_reference',tx.provider_transaction_reference));
    end if;
$new$;
  if position(old_block in fn)=0 then
    if position('source_event_added and auth.uid() is not null' in fn)>0 then return; end if;
    raise exception 'Stripe finance audit block differs from reviewed webhook function';
  end if;
  fn:=replace(fn,old_block,new_block);
  execute fn;
end;
$audit_context$;
commit;
