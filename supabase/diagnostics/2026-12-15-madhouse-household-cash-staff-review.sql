-- Read-only targeted follow-up for the reported Madhouse whole-population gaps.
-- Run as a privileged Production SQL Editor user. Does not modify records.
-- Outputs one result set; identifiers are included for authorised staff review,
-- but customer names, email addresses, health information and payment secrets are omitted.
with cfg as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id
), import_context as (
  select ir.id import_row_id,ir.organisation_id,ir.batch_id,ir.imported_customer_id,
    ir.imported_membership_id,ir.normalized_values,ir.raw_values,
    coalesce(
      nullif(btrim(ir.normalized_values->>'householdReference'),''),
      nullif(btrim(ir.normalized_values->>'shared_contract_id'),''),
      nullif(btrim(ir.normalized_values->>'household_reference'),''),
      nullif(btrim(ir.raw_values->>(b.mapping->>'householdReference')),''),
      nullif(btrim(ir.raw_values->>'shared_contract_id'),''),
      nullif(btrim(ir.raw_values->>'household_reference'),'')
    ) household_reference,
    coalesce(nullif(btrim(ir.normalized_values->>'billingMethod'),''),
      nullif(btrim(ir.normalized_values->>'payment_method'),''),
      nullif(btrim(ir.normalized_values->>'billing_method'),''),
      nullif(btrim(ir.raw_values->>(b.mapping->>'billingMethod')),''),
      nullif(btrim(ir.raw_values->>'payment_method'),''),
      nullif(btrim(ir.raw_values->>'billing_method'),'')) source_billing_method,
    b.source_system,b.mapping
  from public.club_member_import_rows ir
  join cfg c on c.organisation_id=ir.organisation_id
  left join public.club_member_import_batches b on b.id=ir.batch_id and b.organisation_id=ir.organisation_id
), membership_context as (
  select m.id membership_id,m.product_id,m.status,m.starts_at,m.ends_at,
    p.name product_name,p.kind product_kind,p.billing product_billing,
    m.import_batch_id,m.import_row_id,
    coalesce(h.holder_count,0) holder_count,h.customer_ids,h.user_ids,
    ic.imported_customer_id,ic.household_reference,ic.source_billing_method,
    ic.source_system,ic.normalized_values->>'membershipName' source_membership_name,
    rv.review_state,rv.household_reference reviewed_household_reference,
    rv.responsible_payer_reference,rv.responsible_payer_customer_id,
    coalesce(peer.peer_row_count,0) same_household_source_rows,
    coalesce(peer.peer_membership_ids,'{}'::uuid[]) same_household_source_memberships,
    sc.arrangement_kind,sc.external_contract_reference,
    sc.responsible_payer_customer_id shared_payer_customer_id,
    sc.provider_reconciliation_state shared_payer_reconciliation_state
  from cfg c
  join public.club_memberships m on m.organisation_id=c.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  left join lateral (
    select count(distinct coalesce('c:'||x.customer_id::text,'u:'||x.user_id::text)) holder_count,
      array_agg(distinct x.customer_id) filter(where x.customer_id is not null) customer_ids,
      array_agg(distinct x.user_id) filter(where x.user_id is not null) user_ids
    from public.club_membership_holders x
    where x.organisation_id=m.organisation_id and x.membership_id=m.id
  ) h on true
  left join import_context ic on ic.import_row_id=m.import_row_id
  left join public.club_legacy_membership_review rv
    on rv.organisation_id=m.organisation_id and rv.import_row_id=m.import_row_id
  left join lateral (
    select count(distinct peer.imported_membership_id)::integer peer_row_count,
      array_agg(distinct peer.imported_membership_id) filter(where peer.imported_membership_id is not null) peer_membership_ids
    from import_context peer
    where ic.household_reference is not null and peer.batch_id=ic.batch_id
      and peer.household_reference=ic.household_reference
  ) peer on true
  left join public.club_membership_shared_contracts sc
    on sc.organisation_id=m.organisation_id and sc.membership_id=m.id
), cash_evidence as (
  select m.membership_id,
    (select count(*) from public.club_membership_counter_payments cp
      where cp.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and cp.membership_id=m.membership_id and cp.method='cash'
        and cp.state='confirmed' and cp.reconciliation_state='verified') verified_counter_cash_rows,
    (select coalesce(sum(cp.amount_minor),0) from public.club_membership_counter_payments cp
      where cp.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and cp.membership_id=m.membership_id and cp.method='cash'
        and cp.state='confirmed' and cp.reconciliation_state='verified') verified_counter_cash_minor,
    (select count(*) from public.club_cash_declarations cd
      where cd.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and cd.membership_id=m.membership_id and cd.purpose='membership' and cd.status='confirmed') confirmed_cash_declarations,
    (select count(*) from public.club_membership_billing_obligations o
      join public.club_membership_billing_payments bp
        on bp.organisation_id=o.organisation_id and bp.obligation_id=o.id
      where o.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and o.membership_id=m.membership_id and o.payment_method_family='cash') cash_billing_payment_rows,
    (select count(*) from public.club_membership_billing_arrangements a
      where a.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and a.membership_id=m.membership_id and a.payment_method_family='cash') cash_billing_arrangements
  from membership_context m
), staff_locations as (
  select cm.user_id,cm.role,
    count(distinct a.location_id) filter(where l.id is not null)::integer explicit_location_count,
    count(distinct a.location_id) filter(where l.id is null)::integer inactive_or_missing_location_count,
    coalesce(array_agg(distinct l.name order by l.name) filter(where l.id is not null),'{}'::text[]) explicit_location_names
  from cfg c
  join public.club_members cm on cm.organisation_id=c.organisation_id
  left join public.club_staff_location_access a
    on a.organisation_id=cm.organisation_id and a.user_id=cm.user_id
  left join public.club_locations l
    on l.organisation_id=a.organisation_id and l.id=a.location_id and l.active
  where cm.active and cm.role in ('owner','gym_admin','gym_staff','trainer')
  group by cm.user_id,cm.role
)
select 'couples_family_holder_review'::text section,
  m.membership_id::text record_id,
  case when m.holder_count=0 then 'no holder rows'
       when m.arrangement_kind is null and lower(m.product_name) in ('couples membership','family membership') then 'contract lacks shared-contract record'
       when m.holder_count<case when lower(m.product_name)='couples membership' then 2 when lower(m.product_name)='family membership' then 2 else 1 end
         and (m.household_reference is not null or m.reviewed_household_reference is not null or m.responsible_payer_reference is not null)
         then 'source household evidence exists; holder relationship needs identity review'
       when m.holder_count<case when lower(m.product_name)='couples membership' then 2 when lower(m.product_name)='family membership' then 2 else 1 end
         then 'holder count below product expectation; no source household evidence located'
       else 'holder count meets minimum review threshold' end status,
  jsonb_build_object('product',m.product_name,'membership_status',m.status,
    'starts_at',m.starts_at,'ends_at',m.ends_at,'holder_count',m.holder_count,
    'holder_customer_ids',coalesce(to_jsonb(m.customer_ids),'[]'::jsonb),
    'holder_user_ids',coalesce(to_jsonb(m.user_ids),'[]'::jsonb),
    'membership_id_from_import',m.import_row_id is not null,
    'source_membership_name',m.source_membership_name,'source_system',m.source_system,
    'source_household_reference_present',m.household_reference is not null,
    'review_household_reference_present',m.reviewed_household_reference is not null,
    'responsible_payer_reference_present',m.responsible_payer_reference is not null,
    'reviewed_responsible_payer_customer_id',m.responsible_payer_customer_id,
    'same_household_source_rows',m.same_household_source_rows,
    'same_household_source_membership_ids',coalesce(to_jsonb(m.same_household_source_memberships),'[]'::jsonb),
    'shared_contract_kind',m.arrangement_kind,'shared_contract_reference',m.external_contract_reference,
    'shared_payer_customer_id',m.shared_payer_customer_id,
    'shared_payer_reconciliation_state',m.shared_payer_reconciliation_state) evidence
from membership_context m
where lower(m.product_name) in ('couples membership','family membership')
union all
select 'cash_payment_evidence',m.membership_id::text,
  case when ce.verified_counter_cash_rows+ce.confirmed_cash_declarations+ce.cash_billing_payment_rows>0 then 'verified cash evidence exists'
       when lower(coalesce(m.source_billing_method,'')) like '%cash%' then 'legacy import indicates cash; no verified receipt/payment record'
       else 'no verified cash evidence found; do not infer non-payment' end,
  jsonb_build_object('product',m.product_name,'membership_status',m.status,
    'source_billing_method',m.source_billing_method,
    'verified_counter_cash_rows',ce.verified_counter_cash_rows,
    'verified_counter_cash_minor',ce.verified_counter_cash_minor,
    'confirmed_membership_cash_declarations',ce.confirmed_cash_declarations,
    'cash_billing_payment_rows',ce.cash_billing_payment_rows,
    'cash_billing_arrangements',ce.cash_billing_arrangements,
    'source_payment_evidence_is_not_receipt',ce.verified_counter_cash_rows+ce.confirmed_cash_declarations+ce.cash_billing_payment_rows=0)
from membership_context m join cash_evidence ce using(membership_id)
where lower(m.product_kind)='membership'
union all
select 'staff_location_assignment',s.user_id::text,
  case when s.explicit_location_count=0 then 'active staff lacks explicit venue assignment'
       else 'explicit venue assignment present' end,
  jsonb_build_object('role',s.role,'explicit_active_location_count',s.explicit_location_count,
    'inactive_or_missing_location_assignment_count',s.inactive_or_missing_location_count,
    'explicit_location_names',to_jsonb(s.explicit_location_names),
    'assignment_source','club_staff_location_access; preferred home location is not substituted')
from staff_locations s
order by section,record_id;
