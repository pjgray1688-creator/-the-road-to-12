-- READ ONLY Madhouse whole-population accounting diagnostic.
-- Run in the Madhouse Production SQL Editor as postgres. Replace the manager
-- UUID with an active Madhouse owner/gym_admin Auth UUID so the invitation
-- count comes from the deployed, authorization-protected preview classifier.
-- Output contains aggregate counts only (no names, emails, IDs or credentials).
begin;
set transaction read only;
select set_config('request.jwt.claim.sub','db8c0932-ec65-40c7-b054-05b820078e5c',true);
select set_config('request.jwt.claim.role','authenticated',true);

with
params as materialized (
  select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid organisation_id, now() as as_of
),
contracts as materialized (
  select m.id,m.organisation_id,m.product_id,m.status,m.starts_at,m.ends_at,m.ended_at,m.source,
    m.migration_metadata,p.name product_name,p.kind,p.billing,p.duration_days,
    coalesce(p.is_lifetime,false) is_lifetime,p.price_minor,p.legacy_import_category,
    exists(select 1 from public.club_product_entitlements pe
      where pe.organisation_id=m.organisation_id and pe.product_id=m.product_id
        and pe.entitlement_key='gym_access') has_gym_access_product,
    exists(select 1 from public.club_membership_shared_contracts sc
      where sc.organisation_id=m.organisation_id and sc.membership_id=m.id) is_shared_contract,
    exists(select 1 from public.club_audit_events ae
      where ae.organisation_id=m.organisation_id and ae.target_type='membership'
        and ae.target_id=m.id and ae.action='membership.fixed_term_granted'
        and ae.metadata->>'grant_type'='complimentary') is_audited_complimentary,
    (m.status='active' and m.starts_at<=q.as_of and m.ended_at is null
      and (coalesce(p.is_lifetime,false) or m.ends_at is null or m.ends_at>q.as_of)) stored_valid_now
  from params q
  join public.club_memberships m on m.organisation_id=q.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  where p.kind='membership'
),
holders as materialized (
  select h.membership_id,h.organisation_id,h.customer_id,h.user_id,
    coalesce(h.user_id,c.user_id)::text as linked_person_key,
    case when coalesce(h.user_id,c.user_id) is not null
      then 'user:'||coalesce(h.user_id,c.user_id)::text
      else 'customer:'||h.customer_id::text end as person_key,
    h.coverage_role
  from public.club_membership_holders h
  join contracts m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
),
contract_holder_counts as materialized (
  select m.id membership_id,count(distinct h.person_key)::bigint holder_count,
    count(distinct h.customer_id)::bigint customer_identity_count,
    count(distinct coalesce(h.user_id,c.user_id))::bigint linked_account_count
  from contracts m
  left join holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
  left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
  group by m.id
),
entitled_people as materialized (
  select distinct h.person_key,h.membership_id,m.is_lifetime,m.is_audited_complimentary,
    m.is_shared_contract,m.product_name,m.stored_valid_now,m.has_gym_access_product
  from holders h
  join contracts m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  where m.stored_valid_now and m.has_gym_access_product
),
invite_preview as materialized (
  select public.club_preview_madhouse_member_activation_invitations(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid) payload
),
invite_states as materialized (
  select e.key state,(e.value #>> '{}')::bigint member_count
  from invite_preview p cross join lateral jsonb_each(p.payload->'counts') e
),
cash_evidence as materialized (
  select distinct cp.membership_id
  from public.club_membership_counter_payments cp
  join contracts m on m.id=cp.membership_id and m.organisation_id=cp.organisation_id
  where cp.state='confirmed' and cp.reconciliation_state='verified' and cp.method='cash'
),
manual_evidence_review as materialized (
  select cp.membership_id,cp.state,cp.reconciliation_state,cp.method
  from public.club_membership_counter_payments cp
  join contracts m on m.id=cp.membership_id and m.organisation_id=cp.organisation_id
  where cp.state='pending_verification' or cp.reconciliation_state in ('unreconciled','rejected')
),
recorded_payment_methods as materialized (
  select distinct t.membership_id,'provider:'||t.provider_type||':'||coalesce(t.provider_account_key,'unknown') payment_method
  from public.club_provider_financial_transactions t
  join params q on q.organisation_id=t.organisation_id
  where t.membership_id is not null and (
    (t.provider_type='gocardless' and t.provider_status='paid_out')
    or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded'
      and not coalesce(t.r12_duplicate,false)))
  union
  select distinct cp.membership_id,'counter:'||cp.method
  from public.club_membership_counter_payments cp join params q on q.organisation_id=cp.organisation_id
  where cp.membership_id is not null and cp.state='confirmed' and cp.reconciliation_state='verified'
  union
  select distinct o.membership_id,'billing:'||o.payment_method_family
  from public.club_membership_billing_payments pay
  join public.club_membership_billing_obligations o on o.id=pay.obligation_id and o.organisation_id=pay.organisation_id
  join params q on q.organisation_id=pay.organisation_id
),
method_counts as materialized (
  select membership_id,count(distinct payment_method)::bigint method_count,
    array_agg(distinct payment_method order by payment_method) methods
  from recorded_payment_methods group by membership_id
),
active_payment_arrangements as materialized (
  select a.membership_id,count(*)::bigint active_arrangement_count,
    array_agg(distinct coalesce(a.provider_type,'unknown')||':'||a.payment_method_family
      order by coalesce(a.provider_type,'unknown')||':'||a.payment_method_family) arrangement_methods
  from public.club_membership_billing_arrangements a
  join params q on q.organisation_id=a.organisation_id
  where a.state='active'
  group by a.membership_id
),
provider_rows as materialized (
  select t.id,t.membership_id,t.customer_id,t.provider_type,t.provider_account_key,t.provider_status,
    t.reconciliation_state,t.amount_minor,t.currency,t.event_kind,t.r12_duplicate
  from public.club_provider_financial_transactions t
  join params q on q.organisation_id=t.organisation_id
),
provider_membership_candidates as materialized (
  -- Identity-based possibilities only; this does not classify a payment's
  -- purpose or authorize assigning it to a membership.
  select distinct t.id provider_transaction_id,h.membership_id
  from provider_rows t
  join public.club_customers payer on payer.id=t.customer_id
  join holders h on h.organisation_id=payer.organisation_id
    and (h.customer_id=payer.id or (payer.user_id is not null and h.user_id=payer.user_id))
  where t.membership_id is null and t.customer_id is not null
  union
  select distinct t.id,sc.membership_id
  from provider_rows t
  join public.club_membership_shared_contracts sc
    on sc.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and sc.responsible_payer_customer_id=t.customer_id
  where t.membership_id is null and t.customer_id is not null
),
provider_candidate_counts as materialized (
  select t.id provider_transaction_id,count(distinct c.membership_id)::bigint candidate_membership_count
  from provider_rows t left join provider_membership_candidates c on c.provider_transaction_id=t.id
  group by t.id
),
provider_methods_by_candidate as materialized (
  select c.membership_id,count(distinct t.provider_type||':'||coalesce(t.provider_account_key,'unknown'))::bigint possible_method_count
  from provider_membership_candidates c
  join provider_rows t on t.id=c.provider_transaction_id
  where (t.provider_type='gocardless' and t.provider_status='paid_out')
    or (t.provider_type='stripe' and t.event_kind='payment' and t.provider_status='succeeded'
      and not coalesce(t.r12_duplicate,false))
  group by c.membership_id
),
linked_valid_holders as materialized (
  select distinct coalesce(h.user_id,c.user_id) user_id,h.membership_id
  from holders h
  join contracts m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  left join public.club_customers c on c.id=h.customer_id and c.organisation_id=h.organisation_id
  where m.stored_valid_now and m.has_gym_access_product and coalesce(h.user_id,c.user_id) is not null
),
linked_grant_status as materialized (
  select h.user_id,h.membership_id,
    exists(select 1 from public.club_entitlement_grants g
      where g.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and g.user_id=h.user_id and g.membership_id=h.membership_id
        and g.entitlement_key='gym_access' and g.starts_at<=now()
        and (g.ends_at is null or g.ends_at>now())) has_current_gym_access_grant,
    exists(select 1 from public.club_entitlement_grants g
      where g.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
        and g.user_id=h.user_id and g.membership_id=h.membership_id
        and g.entitlement_key='gym_access' and g.starts_at<=now() and g.ends_at is null) has_open_ended_grant
  from linked_valid_holders h
),
staff as materialized (
  select count(distinct cm.user_id)::bigint active_staff_access_holders
  from public.club_members cm join params q on q.organisation_id=cm.organisation_id
  where cm.active and cm.role in ('owner','gym_admin','gym_staff','trainer')
),
base_metrics as (
  select 'membership_contracts' metric,'all membership contracts in Madhouse' category,count(*)::bigint member_count from contracts
  union all select 'contracts_by_product_and_status',product_name||' / status='||status,count(*) from contracts group by product_name,status
  union all select 'membership_contracts','stored-current status/date valid contracts',count(*) from contracts where stored_valid_now
  union all select 'membership_contracts','active status but dates ended or future start / ended record',count(*) from contracts where status='active' and not stored_valid_now
  union all select 'membership_contracts','cancelled contracts',count(*) from contracts where status='cancelled'
  union all select 'membership_contracts','expired status contracts',count(*) from contracts where status='expired'
  union all select 'membership_contracts','lifetime Golden Ticket or other lifetime contracts',count(*) from contracts where is_lifetime
  union all select 'membership_contracts','currently valid lifetime contracts',count(*) from contracts where is_lifetime and stored_valid_now
  union all select 'membership_contracts','annual prepaid 365-day membership contracts',count(*) from contracts where billing='one_off' and duration_days=365 and not is_lifetime
  union all select 'membership_contracts','currently valid annual prepaid contracts',count(*) from contracts where billing='one_off' and duration_days=365 and not is_lifetime and stored_valid_now
  union all select 'membership_contracts','audited complimentary contracts',count(*) from contracts where is_audited_complimentary
  union all select 'membership_contracts','currently valid audited complimentary contracts',count(*) from contracts where is_audited_complimentary and stored_valid_now
  union all select 'membership_contracts','Couples/Family shared contracts',count(*) from contracts where is_shared_contract
  union all select 'membership_contracts','Couples product contracts',count(*) from contracts where lower(product_name) like '%couples%'
  union all select 'membership_contracts','Family product contracts',count(*) from contracts where lower(product_name) like '%family%'
  union all select 'membership_contracts','contracts with no holder record',count(*) from contract_holder_counts where holder_count=0
  union all select 'membership_contracts','contracts with multiple entitled holder identities',count(*) from contract_holder_counts where holder_count>1
  union all select 'individuals','distinct holders of stored-current gym-access memberships',count(distinct person_key) from entitled_people
  union all select 'individuals','holders on currently valid lifetime contracts',count(distinct person_key) from entitled_people where is_lifetime
  union all select 'individuals','holders on currently valid audited complimentary contracts',count(distinct person_key) from entitled_people where is_audited_complimentary
  union all select 'individuals','holders on stored-current annual prepaid gym-access contracts',count(distinct h.person_key) from holders h join contracts m on m.id=h.membership_id where m.stored_valid_now and m.has_gym_access_product and m.billing='one_off' and m.duration_days=365 and not m.is_lifetime
  union all select 'individuals','holders on stored-current Couples gym-access contracts',count(distinct h.person_key) from holders h join contracts m on m.id=h.membership_id where m.stored_valid_now and m.has_gym_access_product and lower(m.product_name) like '%couples%'
  union all select 'individuals','holders on stored-current Family gym-access contracts',count(distinct h.person_key) from holders h join contracts m on m.id=h.membership_id where m.stored_valid_now and m.has_gym_access_product and lower(m.product_name) like '%family%'
  union all select 'individuals','holders with linked R12 accounts',count(distinct person_key) from entitled_people e where person_key like 'user:%'
  union all select 'individuals','customer-only holders pending account link',count(distinct person_key) from entitled_people e where person_key like 'customer:%'
  union all select 'individual_entitlements','linked holders with a current membership-bound gym_access grant',count(*) from linked_grant_status where has_current_gym_access_grant
  union all select 'individual_entitlements','linked holders with no current membership-bound gym_access grant',count(*) from linked_grant_status where not has_current_gym_access_grant
  union all select 'individual_entitlements','current open-ended gym_access grants retained as open-ended',count(*) from linked_grant_status where has_open_ended_grant
  union all select 'invitation_recipients','sendable now per deployed secure invitation classifier',coalesce((select (payload->>'eligible_count')::bigint from invite_preview),0)
  union all select 'cash_payment_evidence','contracts with verified recorded cash payment',count(*) from cash_evidence
  union all select 'cash_payment_evidence','holder identities on contracts with verified recorded cash payment',count(distinct h.person_key) from cash_evidence e join holders h on h.membership_id=e.membership_id
  union all select 'cash_payment_evidence','contracts with pending/unreconciled/rejected counter evidence',count(distinct membership_id) from manual_evidence_review
  union all select 'cash_payment_evidence','counter payments without a linked membership (staff verification required)',count(*) from public.club_membership_counter_payments cp join params q on q.organisation_id=cp.organisation_id where cp.membership_id is null
  union all select 'electronic_payment_evidence','contracts with a provider transaction explicitly linked to membership',count(distinct membership_id) from provider_rows where membership_id is not null
  union all select 'electronic_payment_evidence','provider transactions not linked to a membership',count(*) from provider_rows where membership_id is null
  union all select 'electronic_payment_evidence','unmatched/ambiguous provider transactions with a customer identity',count(*) from provider_rows where membership_id is null and customer_id is not null and reconciliation_state in ('unmatched','ambiguous')
  union all select 'payment_identity_review','unlinked provider transactions with exactly one holder/shared-payer membership possibility (purpose still unverified)',count(*) from provider_candidate_counts where candidate_membership_count=1
  union all select 'payment_identity_review','unlinked provider transactions with multiple possible memberships',count(*) from provider_candidate_counts where candidate_membership_count>1
  union all select 'payment_identity_review','unlinked provider transactions with no holder or shared-payer membership possibility',count(*) from provider_candidate_counts where candidate_membership_count=0
  union all select 'payment_method_history','contracts with identity-linked provider history across multiple provider/account sources (purpose remains unverified)',count(*) from provider_methods_by_candidate where possible_method_count>1
  union all select 'payment_identity_review','provider transactions linked to a customer email shared by multiple Madhouse customer profiles',count(*)
    from provider_rows t join public.club_customers c on c.id=t.customer_id
      and c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    where nullif(btrim(c.email),'') is not null and (select count(*) from public.club_customers other
      where other.organisation_id=c.organisation_id and lower(btrim(coalesce(other.email,'')))=lower(btrim(c.email)))>1
  union all select 'payment_method_history','membership contracts with more than one explicitly recorded payment method',count(*) from method_counts where method_count>1
  union all select 'payment_method_history','contracts with an active R12 payment arrangement (arrangement is not proof of payment)',count(*) from active_payment_arrangements
  union all select 'payment_method_history','contracts with multiple active R12 payment arrangements',count(*) from active_payment_arrangements where active_arrangement_count>1
  union all select 'entitlement_configuration','contracts whose product has no gym_access entitlement',count(*) from contracts where not has_gym_access_product
  union all select 'entitlement_configuration','stored-current contracts with gym_access product but no holder',count(*) from contracts m join contract_holder_counts h on h.membership_id=m.id where m.stored_valid_now and m.has_gym_access_product and h.holder_count=0
  union all select 'staff','active owner/admin/staff/trainer R12 accounts',active_staff_access_holders from staff
  union all select 'staff','active staff accounts with explicit location access assignments',count(distinct a.user_id) from public.club_staff_location_access a join public.club_members cm on cm.organisation_id=a.organisation_id and cm.user_id=a.user_id and cm.active join params q on q.organisation_id=a.organisation_id where cm.role in ('owner','gym_admin','gym_staff','trainer')
),
provider_exception_metrics as (
  select 'unresolved_provider_payment' metric,
    coalesce(provider_type,'unknown')||' / status='||coalesce(provider_status,'NULL')||' / reconciliation='||coalesce(reconciliation_state,'NULL') category,
    count(*)::bigint member_count
  from provider_rows where membership_id is null
  group by provider_type,provider_status,reconciliation_state
),
invite_metrics as (
  select 'invitation_classifier_state' metric,state category,member_count from invite_states
)
select metric,category,member_count
from (
  select * from base_metrics
  union all select * from provider_exception_metrics
  union all select * from invite_metrics
) report
order by metric,category;

rollback;
