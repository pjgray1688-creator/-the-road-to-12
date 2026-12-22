begin;

-- Keep payment history compatible with the installed billing-payment row shape.
-- Optional fields are read from the row JSON so deployments that lack those
-- columns still compile and return the obligation's coverage window.
create or replace function public.club_get_membership_management_detail(p_organisation_id uuid,p_membership_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; p public.club_products%rowtype; arrangement jsonb; shared jsonb; history jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership management is not permitted' using errcode='42501';
  end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id;
  if not found then raise exception 'Membership is not available' using errcode='P0002'; end if;
  select * into p from public.club_products where id=m.product_id and organisation_id=p_organisation_id;
  select to_jsonb(a)-'provider_customer_reference' into arrangement from public.club_membership_billing_arrangements a
    where a.membership_id=m.id and a.organisation_id=p_organisation_id order by a.created_at desc limit 1;
  select jsonb_build_object('responsible_payer_customer_id',s.responsible_payer_customer_id,
      'responsible_payer_name',c.display_name,'amount_minor',s.agreed_amount_minor,'currency',s.currency,
      'frequency',s.frequency,'billing_state',s.billing_state,'paid_through_date',s.paid_through_date)
    into shared from public.club_membership_shared_contracts s
    left join public.club_customers c on c.id=s.responsible_payer_customer_id and c.organisation_id=s.organisation_id
   where s.membership_id=m.id and s.organisation_id=p_organisation_id;
  select coalesce(jsonb_agg(x.item order by x.occurred_at desc),'[]'::jsonb) into history from (
    select jsonb_build_object('id',cp.id,'kind','counter','method',cp.method,'state',cp.state,'amount_minor',cp.amount_minor,
      'currency',cp.currency,'payment_received_at',cp.payment_received_at,'external_reference',cp.external_reference,
      'billing_period_start',cp.billing_period_start,'billing_period_end',cp.billing_period_end,
      'paid_through_date',cp.paid_through_date,'recorded_by',cp.initiated_by,'verified_by',cp.verified_by,
      'verified_at',cp.verified_at,'evidence_note',cp.evidence_note) item,cp.payment_received_at occurred_at
    from public.club_membership_counter_payments cp where cp.organisation_id=p_organisation_id and cp.membership_id=m.id
    union all
    select jsonb_build_object('id',pay.id,'kind','billing','method',o.payment_method_family,'state',o.state,
      'amount_minor',pay.amount_minor,'currency',pay.currency,
      'payment_received_at',coalesce(nullif(to_jsonb(pay)->>'receipt_date','')::timestamptz,pay.occurred_at),
      'external_reference',pay.provider_reference,
      'billing_period_start',coalesce(nullif(to_jsonb(pay)->>'billing_period_start','')::date,o.coverage_start_at::date),
      'billing_period_end',coalesce(nullif(to_jsonb(pay)->>'billing_period_end','')::date,(o.coverage_end_at::date-1)),
      'paid_through_date',coalesce(nullif(to_jsonb(pay)->>'paid_through_date','')::date,o.coverage_end_at::date),
      'recorded_by',nullif(to_jsonb(pay)->>'recorded_by','')::uuid,'verified_by',null,'verified_at',null,
      'evidence_note',to_jsonb(pay)->>'verification_note') item,coalesce(pay.occurred_at,pay.created_at) occurred_at
    from public.club_membership_billing_obligations o join public.club_membership_billing_payments pay
      on pay.obligation_id=o.id and pay.organisation_id=o.organisation_id
    where o.organisation_id=p_organisation_id and o.membership_id=m.id
    union all
    select jsonb_build_object('id',a.id,'kind','manual_allocation','method',r.method,'state','confirmed',
      'amount_minor',a.amount_minor,'currency',r.currency,'payment_received_at',r.payment_received_at,
      'external_reference',r.external_reference,'billing_period_start',a.billing_period_start,
      'billing_period_end',a.billing_period_end,'paid_through_date',a.paid_through_date,
      'recorded_by',a.recorded_by,'verified_by',a.recorded_by,'verified_at',a.created_at,'evidence_note',r.evidence_note,
      'receipt_id',r.id,'receipt_amount_minor',r.amount_minor) item,r.payment_received_at occurred_at
    from public.club_manual_membership_payment_allocations a
    join public.club_manual_membership_payment_receipts r on r.id=a.receipt_id and r.organisation_id=a.organisation_id
    where a.organisation_id=p_organisation_id and a.membership_id=m.id
  ) x;
  return jsonb_build_object('id',m.id,'product_id',m.product_id,'product_name',p.name,'product_kind',p.kind,
    'billing',p.billing,'is_lifetime',p.is_lifetime,'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at,
    'source',m.source,'migration_metadata',m.migration_metadata,'billing_arrangement',arrangement,'payments',history,
    'shared_contract',shared is not null,'shared_contract_terms',shared,
    'has_billing_obligation',exists(select 1 from public.club_membership_billing_obligations o where o.membership_id=m.id
      and o.organisation_id=p_organisation_id));
end $$;

revoke all on function public.club_get_membership_management_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_get_membership_management_detail(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
