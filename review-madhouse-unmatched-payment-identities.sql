-- Read-only investigation of successful imported payments without any direct
-- membership-holder or reconciled shared-payer association. Possible duplicate
-- identities are clues for human review, not automatic identity merges.
with cfg as (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id
), payments as (
  select t.organisation_id,t.provider_type,t.provider_account_key,t.provider_transaction_reference,
    t.customer_id,t.amount_minor,t.currency,
    case when t.provider_type='gocardless' then t.charge_date::timestamp at time zone 'Europe/London'
      else t.provider_created_at end paid_at
  from public.club_provider_financial_transactions t join cfg c using(organisation_id)
  where t.customer_id is not null and t.currency='GBP'
    and ((t.provider_type='gocardless' and t.provider_status='paid_out' and t.charge_date is not null)
      or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded'
        and not coalesce(t.r12_duplicate,false) and t.provider_created_at is not null
        and not exists(select 1 from public.club_provider_financial_transactions x
          where x.organisation_id=t.organisation_id and x.provider_type='stripe'
            and x.provider_account_key=t.provider_account_key and x.payment_intent_reference=t.payment_intent_reference
            and t.payment_intent_reference is not null and x.event_kind in ('refund','dispute'))))
), no_holder_payments as (
  select p.*,c.user_id,c.display_name,c.email,c.phone,c.status customer_status
  from payments p join public.club_customers c on c.id=p.customer_id and c.organisation_id=p.organisation_id
  where not exists(
    select 1 from public.club_membership_holders h
    join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
    where h.organisation_id=p.organisation_id
      and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id)))
    and not exists(select 1 from public.club_membership_shared_contracts sc
      where sc.organisation_id=p.organisation_id and sc.responsible_payer_customer_id=c.id
        and sc.provider_reconciliation_state='reconciled')
), customer_totals as (
  select organisation_id,provider_type,provider_account_key,customer_id,user_id,display_name,email,phone,customer_status,
    count(distinct provider_transaction_reference) payment_count,
    sum(amount_minor)::bigint amount_minor,min(paid_at) first_payment_at,max(paid_at) last_payment_at,
    jsonb_agg(jsonb_build_object('reference',provider_transaction_reference,'amount_minor',amount_minor,'paid_at',paid_at)
      order by paid_at desc) payment_refs
  from no_holder_payments
  group by organisation_id,provider_type,provider_account_key,customer_id,user_id,display_name,email,phone,customer_status
)
select t.provider_type,t.provider_account_key,t.customer_id,t.display_name,t.email,t.phone,t.user_id,t.customer_status,
  t.payment_count,t.amount_minor,t.first_payment_at,t.last_payment_at,t.payment_refs,
  coalesce(duplicates.matches,'[]'::jsonb) possible_duplicate_customer_identities,
  coalesce(imports.import_rows,'[]'::jsonb) import_rows_pointing_to_memberships,
  coalesce(imports.source_member_references,'{}'::text[]) clubmanager_source_member_references,
  coalesce(shared.pending_contracts,'[]'::jsonb) unreconciled_shared_payer_contracts,
  case when jsonb_array_length(coalesce(duplicates.matches,'[]'::jsonb))>0
       then 'possible duplicate customer identity may already own membership history; verify before linking'
       when jsonb_array_length(coalesce(imports.import_rows,'[]'::jsonb))>0
       then 'import evidence points to membership records without a holder association; inspect import row and membership linkage'
       when jsonb_array_length(coalesce(shared.pending_contracts,'[]'::jsonb))>0
       then 'shared-payer contract exists but is not reconciled'
       else 'no matching holder record or reviewed shared-payer contract found' end investigation_result
from customer_totals t
left join lateral (
  select jsonb_agg(jsonb_build_object('customer_id',d.id,'display_name',d.display_name,'email',d.email,
    'phone',d.phone,'user_id',d.user_id,'match_basis',d.match_basis,'membership_history',d.membership_history)) matches
  from (
    select other.id,other.display_name,other.email,other.phone,other.user_id,
      case when nullif(lower(btrim(t.email)),'') is not null
             and lower(btrim(other.email))=lower(btrim(t.email)) then 'same normalized email'
           else 'same normalized name and phone' end match_basis,
      coalesce((select jsonb_agg(jsonb_build_object('membership_id',m.id,'product',p.name,
        'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at)
        order by m.starts_at desc)
        from public.club_membership_holders h
        join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
        join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
        where h.organisation_id=other.organisation_id
          and (h.customer_id=other.id or (other.user_id is not null and h.user_id=other.user_id))), '[]'::jsonb) membership_history
    from public.club_customers other
    where other.organisation_id=t.organisation_id and other.id<>t.customer_id
      and ((nullif(lower(btrim(t.email)),'') is not null and lower(btrim(other.email))=lower(btrim(t.email)))
        or (length(regexp_replace(coalesce(t.phone,''),'[^0-9]','','g'))>=7
          and regexp_replace(coalesce(t.phone,''),'[^0-9]','','g')=regexp_replace(coalesce(other.phone,''),'[^0-9]','','g')
          and regexp_replace(lower(btrim(t.display_name)),'[[:space:]]+',' ','g')=
              regexp_replace(lower(btrim(other.display_name)),'[[:space:]]+',' ','g')))
  ) d
) duplicates on true
left join lateral (
  select
    (select jsonb_agg(jsonb_build_object('import_row_id',ir.id,'batch_id',ir.batch_id,
      'source_row_number',ir.source_row_number,'action',ir.action,'outcome',ir.outcome,
      'source_name',coalesce(ir.normalized_values->>'fullName',concat_ws(' ',ir.normalized_values->>'firstName',ir.normalized_values->>'lastName')),
      'source_package',coalesce(ir.normalized_values->>'package',ir.normalized_values->>'membershipType'),
      'imported_membership_id',ir.imported_membership_id,'membership_status',m.status,
      'holder_association_exists',exists(select 1 from public.club_membership_holders h
        where h.organisation_id=ir.organisation_id and h.membership_id=ir.imported_membership_id
          and (h.customer_id=ir.imported_customer_id or (t.user_id is not null and h.user_id=t.user_id))))
      order by ir.updated_at desc)
      from public.club_member_import_rows ir
      left join public.club_memberships m on m.id=ir.imported_membership_id and m.organisation_id=ir.organisation_id
      where ir.organisation_id=t.organisation_id and ir.imported_customer_id=t.customer_id) import_rows,
    (select array_agg(i.source_member_reference order by i.source_member_reference)
      from public.club_member_import_identities i
      where i.organisation_id=t.organisation_id and i.customer_id=t.customer_id) source_member_references
) imports on true
left join lateral (
  select jsonb_agg(jsonb_build_object('membership_id',m.id,'product',p.name,'status',m.status,
    'provider_reconciliation_state',sc.provider_reconciliation_state,'billing_state',sc.billing_state,
    'paid_through_date',sc.paid_through_date)) pending_contracts
  from public.club_membership_shared_contracts sc
  join public.club_memberships m on m.id=sc.membership_id and m.organisation_id=sc.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  where sc.organisation_id=t.organisation_id and sc.responsible_payer_customer_id=t.customer_id
    and sc.provider_reconciliation_state<>'reconciled'
) shared on true
order by t.payment_count desc,t.display_name,t.provider_type,t.provider_account_key;
