-- Correct the two evidence-confirmed ABE retail catalogue products and the
-- three evidence-confirmed historical order lines. This changes classification only; payment,
-- order totals, stock and fulfilment are untouched.
begin;

create table if not exists public.club_commerce_reporting_category_migration_audit (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  product_id uuid not null references public.club_commerce_products(id) on delete restrict,
  order_id uuid,
  order_item_id uuid,
  previous_category text not null,
  corrected_category text not null,
  evidence text not null,
  migration_name text not null,
  recorded_at timestamptz not null default now()
);
create unique index if not exists club_commerce_reporting_category_migration_product_uq
  on public.club_commerce_reporting_category_migration_audit(migration_name,product_id) where order_item_id is null;
create unique index if not exists club_commerce_reporting_category_migration_line_uq
  on public.club_commerce_reporting_category_migration_audit(migration_name,product_id,order_item_id) where order_item_id is not null;
revoke all on public.club_commerce_reporting_category_migration_audit from public,anon,authenticated;

do $preflight$
declare product_count integer; line_count integer; order_count integer;
begin
  select count(*) into product_count from public.club_commerce_products
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
    and name='ABE Pre Workout - Single Serving Sachet'
    and reporting_category in ('uncategorized','supplements');
  if product_count<>2 then raise exception 'ABE product identity or category differs from reviewed evidence'; end if;
  select count(*) into line_count from public.club_order_items
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and order_id in ('f59c04d4-6aeb-47b1-881c-bda3bb071a90'::uuid,'8417111a-0857-4c41-93c8-ddaa5eafebc6'::uuid,'8f827abd-7f7f-4a70-a5e9-c0916f05a971'::uuid)
    and product_id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
    and coalesce(reporting_category,'uncategorized') in ('uncategorized','supplements');
  select count(distinct order_id) into order_count from public.club_order_items
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and order_id in ('f59c04d4-6aeb-47b1-881c-bda3bb071a90'::uuid,'8417111a-0857-4c41-93c8-ddaa5eafebc6'::uuid,'8f827abd-7f7f-4a70-a5e9-c0916f05a971'::uuid)
    and product_id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
    and coalesce(reporting_category,'uncategorized') in ('uncategorized','supplements');
  if line_count<>3 or order_count<>3 then raise exception 'The three evidence-confirmed ABE order lines are missing or already have a different category'; end if;
end;
$preflight$;

insert into public.club_commerce_reporting_category_migration_audit(
  organisation_id,product_id,order_id,order_item_id,previous_category,corrected_category,evidence,migration_name
)
select p.organisation_id,p.id,null,null,p.reporting_category,'supplements',
  'Operator-confirmed ABE sachets are retail shop products; classification is based on catalogue identity, not Stripe merchant.',
  '2027-03-11-abe-sachet-reporting-category-correction'
from public.club_commerce_products p
where p.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and p.id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
  and p.reporting_category='uncategorized'
on conflict do nothing;

insert into public.club_commerce_reporting_category_migration_audit(
  organisation_id,product_id,order_id,order_item_id,previous_category,corrected_category,evidence,migration_name
)
select i.organisation_id,i.product_id,i.order_id,i.id,coalesce(i.reporting_category,'uncategorized'),'supplements',
  'Order line classification follows the exact catalogue product identity; order, payment, stock and fulfilment records are unchanged.',
  '2027-03-11-abe-sachet-reporting-category-correction'
from public.club_order_items i
where i.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and i.order_id='8f827abd-7f7f-4a70-a5e9-c0916f05a971'::uuid
  and i.product_id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
  and coalesce(i.reporting_category,'uncategorized')='uncategorized'
on conflict do nothing;

update public.club_commerce_products
set reporting_category='supplements',updated_at=now()
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
  and name='ABE Pre Workout - Single Serving Sachet'
  and reporting_category='uncategorized';

update public.club_order_items
set reporting_category='supplements'
where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and order_id in ('f59c04d4-6aeb-47b1-881c-bda3bb071a90'::uuid,'8417111a-0857-4c41-93c8-ddaa5eafebc6'::uuid,'8f827abd-7f7f-4a70-a5e9-c0916f05a971'::uuid)
  and product_id in ('18ec8bca-72e5-4c38-a98f-8e57ba21d49a'::uuid,'5b3ee679-ac0b-4e99-924e-94429ffe7cec'::uuid)
  and coalesce(reporting_category,'uncategorized')='uncategorized';

commit;
