-- Accept Stripe dispute identities in the existing financial import RPC.
-- Stripe dispute rows retain the same strict amount/currency/kind validation.
begin;

do $patch$
declare fn regprocedure; definition text; patched text;
begin
  fn:=to_regprocedure('public.club_import_stripe_financial_batch(uuid,uuid,text,jsonb,text)');
  if fn is null then raise exception 'Stripe financial import function is missing'; end if;
  definition:=pg_get_functiondef(fn);
  if position('^(ch|pi|re|dp|du)_[A-Za-z0-9]+$' in definition)>0 then return; end if;
  if position('^(ch|pi|re|dp)_[A-Za-z0-9]+$' in definition)=0 then
    raise exception 'Stripe import reference validator differs from reviewed shape';
  end if;
  patched:=replace(definition,'^(ch|pi|re|dp)_[A-Za-z0-9]+$','^(ch|pi|re|dp|du)_[A-Za-z0-9]+$');
  execute patched;
  if position('^(ch|pi|re|dp|du)_[A-Za-z0-9]+$' in pg_get_functiondef(fn))=0 then
    raise exception 'Stripe dispute validator postflight failed';
  end if;
end;
$patch$;

-- Historical order lines that predate the category snapshot can be recovered
-- only from their exact catalogue product identity. Unknown catalogue category
-- values remain uncategorised, and merchant identity is not used as evidence.
update public.club_order_items i
set reporting_category=p.reporting_category
from public.club_commerce_products p
where i.product_id=p.id
  and i.organisation_id=p.organisation_id
  and coalesce(i.reporting_category,'uncategorized')='uncategorized'
  and p.reporting_category in ('pt_transformation','apparel','supplements','food_drink_consumables','classes','other_products_services');

commit;
