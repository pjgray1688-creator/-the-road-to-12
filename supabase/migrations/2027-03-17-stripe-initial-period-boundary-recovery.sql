-- Stripe has emitted a subscription_create invoice with an empty period on
-- this isolated acceptance fixture. Preserve the verified paid-through date
-- when deriving the billing payment period; never create a new collection.
begin;
do $period_boundary$
declare fn text; old_expr text; new_expr text;
begin
  fn:=pg_get_functiondef('public.club_record_stripe_join_financial_event(uuid,text,text,text)'::regprocedure);
  old_expr:='(coalesce(paid_e.period_end,r.paid_through_at)::date-1)';
  new_expr:='((case when paid_e.period_end>coalesce(paid_e.period_start,paid_e.provider_occurred_at) then paid_e.period_end else r.paid_through_at end)::date-1)';
  if position(old_expr in fn)>0 then fn:=replace(fn,old_expr,new_expr);
  elsif position(new_expr in fn)=0 then raise exception 'Stripe initial-period date expression differs from reviewed recovery';
  end if;
  execute fn;
end;
$period_boundary$;
commit;
