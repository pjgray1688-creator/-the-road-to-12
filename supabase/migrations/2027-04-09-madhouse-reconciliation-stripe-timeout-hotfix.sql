-- Narrow supporting indexes and a guarded rewrite of the cross-provider
-- duplicate lookup that was executing a correlated identity scalar lookup for
-- every same-amount payment. Existing allocations and period rules are intact.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

create index if not exists club_import_package_mappings_payment_lookup_idx
  on public.club_member_import_package_mappings(organisation_id,batch_id,club_product_id,lower(source_package))
  where status in ('mapped','manual');
create index if not exists club_provider_transactions_customer_amount_status_idx
  on public.club_provider_financial_transactions(organisation_id,customer_id,amount_minor,provider_status)
  where not coalesce(r12_duplicate,false);

do $indexed_duplicate_lookup$
declare d text; n text; r text;
begin
  select pg_get_functiondef('public.club_allocate_verified_legacy_membership_payment(uuid,uuid,uuid,uuid,timestamptz,timestamptz,jsonb,text)'::regprocedure) into d;
  n:='        and coalesce(duplicate.customer_id,(select identity.customer_id from public.club_provider_customer_identity_links identity'||E'\n'
    ||'          where identity.organisation_id=duplicate.organisation_id and identity.provider_type=duplicate.provider_type'||E'\n'
    ||'            and identity.provider_account_key=duplicate.provider_account_key and identity.provider_customer_reference=duplicate.provider_customer_reference))=customer_row.id';
  r:='        and (duplicate.customer_id=customer_row.id or (duplicate.customer_id is null and exists(select 1'||E'\n'
    ||'          from public.club_provider_customer_identity_links identity where identity.organisation_id=duplicate.organisation_id'||E'\n'
    ||'            and identity.provider_type=duplicate.provider_type and identity.provider_account_key=duplicate.provider_account_key'||E'\n'
    ||'            and identity.provider_customer_reference=duplicate.provider_customer_reference and identity.customer_id=customer_row.id)))';
  if position(n in d)>0 then d:=replace(d,n,r); execute d;
  elsif position('duplicate.customer_id=customer_row.id or (duplicate.customer_id is null and exists(select 1' in d)>0 then null;
  else raise exception 'Allocator duplicate lookup changed; refusing unverified performance patch';
  end if;
end $indexed_duplicate_lookup$;

commit;
