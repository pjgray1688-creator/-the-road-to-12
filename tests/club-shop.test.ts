import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { searchStaffMemberRecords } from "../lib/club-member-search";

test("Club shop keeps payment paths behind repository actions", () => {
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  assert.match(actions, /createCommerceOrder/); assert.match(actions, /spendBalance/); assert.match(actions, /declareCash/); assert.match(actions, /recordCashPayment/); assert.match(actions, /reconcileCash/);
  assert.doesNotMatch(component, /from\(["']club_/); assert.match(component, /Awaiting cash verification/); assert.match(component, /Card payment/); assert.match(component, /Products and Services/);
});

test("member card checkout cannot remain indefinitely processing and keeps retries idempotent", () => {
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  const merchant = readFileSync(new URL("../lib/stripe-merchant.ts", import.meta.url), "utf8");
  assert.match(component, /checkoutResponse\(beginExternalPaymentAttemptAction/);
  assert.match(component, /<CardIcon \/><strong>Card payment<\/strong>/);
  assert.match(component, /Continue to secure checkout/);
  assert.match(component, /you won.t be charged twice/);
  assert.match(component, /const key = checkoutKey \|\| crypto\.randomUUID\(\)/);
  assert.match(merchant, /AbortSignal\.timeout\(STRIPE_REQUEST_TIMEOUT_MS\)/);
  assert.match(actions, /\[club-shop\] Stripe checkout start failed/);
  assert.match(actions, /Secure card checkout couldn.t be opened\. Please try again\. Ref:/);
  assert.match(component, /setCheckoutKey\(readMemberBasketCheckoutKey\(window\.localStorage, checkoutKeyStorageKey\)\)/);
  assert.match(component, /writeMemberBasketCheckoutKey\(window\.localStorage, checkoutKeyStorageKey, key\)/);
  assert.match(component, /if \(result\.ok\) window\.location\.assign\(result\.url\)/);
  assert.match(component, /Stripe confirmed your payment and the order has been reconciled[\s\S]*?writeMemberBasket\(window\.localStorage, basketKey, \{\}\)/);
});

test("Club shop presents factual order states without fake provider success", () => {
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  for (const state of ["pending_payment", "awaiting_cash_verification", "cash_disputed", "paid", "fulfilled", "cancelled", "refunded"]) assert.match(component, new RegExp(state));
  assert.match(component, /Gym Balance/); assert.match(component, /Cash box/);
});

test("member shop keeps compact category chips and the brand select below search", () => {
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  const taxonomy = readFileSync(new URL("../lib/club-product-taxonomy.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../components/club-shop.module.css", import.meta.url), "utf8");
  assert.match(component, /MEMBER_SHOP_CATEGORIES\.map\(item => <button/);
  assert.match(component, /onClick=\{\(\) => setCategory\(category === item \? "All" : item\)\}/);
  assert.match(component, /matchesFeaturedMemberBrand|filterMemberShopProducts/);
  assert.match(component, /rule\.bundleGroups \?\? \[\]/);
  assert.match(component, /group\.categories \?\? \[\]/);
  assert.match(component, /aria-label="Filter products by brand" value=\{brand\}/);
  assert.match(component, /setCategory\("All"\); setBrand\(""\); setQuery\(""\)/);
  assert.match(component, /aria-pressed=\{category === item\}/);
  assert.doesNotMatch(component, /FEATURED_MEMBER_BRANDS/);
  assert.match(component, /aria-label="Search products"/);
  assert.match(component, /<ClubMemberShop paginationResetKey=/);
  assert.match(taxonomy, /"Services", "Apparel", "Deals", "Protein", "Performance", "Health & Wellness", "Food & Drink", "Accessories"/);
  assert.match(css, /\.categoryRail,\.brandRail\{[^}]*overflow-x:auto/);
  assert.match(css, /@media\(min-width:761px\)\{\.categoryRail,\.brandRail\{flex-wrap:wrap/);
});

test("member shop removes the Featured Brands strip while retaining its canonical brand dropdown", () => {
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  const staff = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(component, /FEATURED BRANDS|FEATURED_MEMBER_BRANDS|brandRail|brandWordmark/);
  assert.doesNotMatch(staff, /FEATURED BRANDS|Featured Brands/);
  assert.match(component, /aria-label="Filter products by brand" value=\{brand\} onChange=\{event => setBrand\(event\.target\.value\)\}/);
});

test("member brand select remains the single brand-filter control and keeps canonical matching", () => {
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  const taxonomy = readFileSync(new URL("../lib/club-product-taxonomy.ts", import.meta.url), "utf8");
  assert.match(component, /aria-label="Filter products by brand" value=\{brand\} onChange=\{event => setBrand\(event\.target\.value\)\}/);
  assert.match(component, /memberShopBrandOptions\(unfilteredBrandCards\.flatMap/);
  assert.match(component, /canonicalMemberBrandName\(item\.brand\) === canonicalMemberBrandName\(brand\)/);
  assert.match(component, /setBrand\(""\)/);
  assert.match(taxonomy, /export function canonicalMemberBrandName/);
  assert.match(taxonomy, /normalized\.includes\("grenade"\) && normalized\.includes\("carbkilla"\)/);
});

test("staff and member pagination count the same final renderable family cards used by the selector", () => {
  const staff = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const member = readFileSync(new URL("../components/club-member-shop.tsx", import.meta.url), "utf8");
  const selector = readFileSync(new URL("../components/club-product-family-selector.tsx", import.meta.url), "utf8");
  const families = readFileSync(new URL("../lib/club-product-families.ts", import.meta.url), "utf8");
  assert.match(staff, /filterRenderableFamilyCards\(groupProductFamilies[\s\S]*?paginateCards\(cards, page\)/);
  assert.match(member, /const renderableCards\s*=\s*filterRenderableFamilyCards\(cards,\s*availability\);[\s\S]*?const paged\s*=\s*paginateCards\(renderableCards,\s*page\)/);
  assert.match(member, /of \{paged\.total\} products/);
  assert.match(selector, /const visibleCards = filterRenderableFamilyCards\(cards, availability\)/);
  assert.match(families, /eligibleProducts = products\.filter[\s\S]*?originalFamilies\.get\(product\.familyId\)!\.active/);
  assert.match(families, /filterRenderableFamilyCards\(cards, availability\)/);
});

test("member shop browsing changes leave checkout and basket actions on existing paths", () => {
  const component = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  assert.match(component, /purchaseAction\(/);
  assert.match(component, /memberBasketStorageKey/);
  assert.match(component, /writeMemberBasket/);
  assert.match(component, /setBasket\(current => \(\{ \.\.\.current, \[item\.id\]/);
  assert.match(component, /<ClubMemberShop[\s\S]*?add=\{add\}/);
});

test("shop actions require explicit organisation context and discrepancy details", () => {
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(actions, /input\.organisationId/); assert.match(actions, /context\(input\.organisationId\)/); assert.match(actions, /Number\.isInteger\(input\.quantity\)/);
  assert.match(actions, /discrepancyMinor/); assert.match(checkout, /customerId/); assert.match(checkout, /Walk-in/); assert.match(checkout, /organisationId/);
  assert.match(actions, /payments\.record_cash/); assert.match(actions, /cash\.reconcile/); assert.match(actions, /payment\.cash_recorded/);
});

test("member cash declarations defer stock effects until staff confirmation", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-09-21-club-cash-settlement-safety.sql", import.meta.url), "utf8");
  const declaration = migration.slice(0, migration.indexOf("create or replace function public.club_reconcile_cash_declaration"));
  const reconcile = migration.slice(migration.indexOf("create or replace function public.club_reconcile_cash_declaration"));
  assert.doesNotMatch(declaration, /club_stock_movements/);
  assert.match(declaration, /awaiting_cash_verification/);
  assert.match(reconcile, /p_status='confirmed'/);
  assert.match(reconcile, /cash-confirmed:/);
  assert.match(reconcile, /p_status='rejected'|cash_disputed/);
});

test("staff Sell keeps a two-area till with exact barcode and basket paths", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const tabs = readFileSync(new URL("../components/club-shop-tabs.tsx", import.meta.url), "utf8");
  assert.match(checkout, /Scan barcode/);
  assert.match(checkout, /normalizeBarcode/);
  assert.match(checkout, /checkout-products/);
  assert.match(checkout, /checkout-basket/);
  assert.match(checkout, /staffCashSaleAction/);
  assert.match(checkout, /staffBalanceSaleAction/);
  assert.doesNotMatch(tabs, />Cash<\/a>/);
});

test("staff POS customer lookup is server-backed and catalogue stays dense", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(checkout, /searchStaffCustomersAction/);
  assert.match(checkout, /Member search is unavailable/);
  assert.match(checkout, /No members match that search/);
  assert.match(checkout, /customer\.id/);
  assert.match(actions, /listCustomers\(value\.organisation\.id\)/);
  assert.match(actions, /listMemberSummaries\(value\.organisation\.id\)/);
  assert.match(actions, /searchStaffMemberRecords/);
  assert.match(actions, /members\.view/);
  assert.match(css, /\.checkout-finding\{display:grid;grid-template-columns:minmax\(0,2fr\)/);
  assert.match(css, /\.staff-checkout \.checkout-products\{grid-template-columns:repeat\(auto-fill/);
  assert.match(checkout, /aria-label="Search member"/);
});

test("staff member search wiring includes unlinked canonical members and isolates organisations", () => {
  const customers = [{ id: "customer-a", organisationId: "org-a", displayName: "Other label", userId: "user-a", status: "member", createdAt: "", updatedAt: "" }] as const;
  const members = [{ id: "member-a", organisationId: "org-a", userId: "user-a", role: "member", active: true, displayName: "Peter Gray", email: "peter@example.test", accessState: "active" }, { id: "member-b", organisationId: "org-b", userId: "user-b", role: "member", active: true, displayName: "Peter Other", accessState: "active" }] as const;
  const results = searchStaffMemberRecords("org-a", "  pet ", [...customers], [...members]);
  assert.deepEqual(results.map(result => result.id), ["customer-a"]);
  assert.equal(results[0]?.displayName, "Peter Gray");
  const unlinked = searchStaffMemberRecords("org-a", "jane", [], [{ ...members[0], id: "member-jane", displayName: "Jane Smith", userId: "user-jane" }]);
  assert.equal(unlinked[0]?.id, "member-jane");
});

test("staff checkout presents a real physical location context", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const shell = readFileSync(new URL("../components/club-shell.module.css", import.meta.url), "utf8");
  assert.match(checkout, /checkout-location-status/);
  assert.match(checkout, /Establish a physical venue in Club navigation/);
  assert.match(shell, /\.nav\{display:grid;grid-template-columns:minmax\(0,1fr\) auto/);
});

test("POS and family picker use exact product media without inventing imagery", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("../components/club-product-family-selector.tsx", import.meta.url), "utf8");
  const resolver = readFileSync(new URL("../lib/club-product-image.ts", import.meta.url), "utf8");
  assert.match(resolver, /product\?\.media\?\.url/);
  assert.match(checkout, /ClubProductMedia product=\{product\}/);
  assert.match(checkout, /checkout-scan-confirmation/);
  assert.match(checkout, /Added to basket/);
  assert.match(checkout, /normalizeBarcode\(item\.barcode/);
  assert.match(picker, /sharedProductImage\(card\.variants\)/);
  assert.doesNotMatch(checkout, /Creatine Gummies/);
  const shop = readFileSync(new URL("../components/club-shop.tsx", import.meta.url), "utf8");
  assert.match(shop, /scannedProduct \? <div className="checkout-scan-confirmation"/);
  assert.match(shop, /setScannedProduct\(matches\[0\]\)/);
});

test("staff POS keeps an immutable receipt while resetting the next sale", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(checkout, /CompletedSaleSummary/);
  assert.match(checkout, /setCompletedSale\(\{ totalMinor: total, payment/);
  assert.match(checkout, /completedSale\.totalMinor/);
  assert.match(checkout, /completedSale\.customerName/);
  assert.match(checkout, /completedSale\.locationName/);
  assert.match(checkout, /setCompletedSale\(undefined\)/);
  assert.match(checkout, /completedSale\.payment === \"balance\"/);
  assert.match(checkout, /completedSale\.balanceMinor/);
  assert.match(checkout, /completedSale\.cashMinor/);
});

test("completed split-tender receipts show the actual tender breakdown", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(checkout, /Madhouse Balance £\$\{/);
  assert.match(checkout, /\+ Cash £\$\{/);
  assert.match(css, /@page \{ size: 80mm auto; margin: 3mm; \}/);
  assert.match(css, /page-break-inside: avoid/);
});

test("staff POS keeps member identity separate from commerce customer identity", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(checkout, /selectedMember/);
  assert.match(checkout, /setCustomerId\(ensured\.customerId\)/);
  assert.match(checkout, /ensureStaffMemberCustomerAction/);
  assert.match(checkout, /customerName: selectedMember\?\.displayName/);
  assert.doesNotMatch(checkout, /Payment method<select/);
  assert.match(checkout, /Madhouse Balance/);
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  assert.match(actions, /authoritative directory source/);
  assert.match(actions, /listMemberSummaries\(value\.organisation\.id\)/);
  assert.match(actions, /customers = \[\]/);
});

test("staff checkout transparently ensures a member commerce identity", () => {
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(actions, /ensureStaffMemberCustomerAction/);
  assert.match(actions, /createCustomer\(\{ organisationId: value\.organisation\.id, userId: member\.userId/);
  assert.match(actions, /find\(item => item\.userId === member\.userId\)/);
  assert.match(checkout, /ensureStaffMemberCustomerAction\(\{ organisationId, memberId: member\.id \}\)/);
  assert.doesNotMatch(checkout, /Account link required/);
  assert.match(actions, /staffSpendBalance/);
  assert.match(actions, /payments\.record_cash/);
});

test("staff checkout follows the canonical venue when Club navigation changes", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(checkout, /currentLocationId, locations/);
  assert.match(checkout, /setLocationId\(resolved\)/);
  assert.match(checkout, /locationId, customerId/);
});

test("commerce promotion evaluator avoids ambiguous aggregate alias", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-10-06-fix-commerce-promotion-alias.sql", import.meta.url), "utf8");
  assert.match(migration, /club_evaluate_commerce_promotions/);
  assert.match(migration, /applied_row/);
  assert.match(migration, /from jsonb_array_elements\(applied\) applied_row/);
});

test("paid-order finalisation avoids ambiguous promotion record alias", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-10-07-fix-finalise-promotion-alias.sql", import.meta.url), "utf8");
  assert.match(migration, /club_finalize_paid_order/);
  assert.match(migration, /applied_promotion\.promotion_id/);
  assert.match(migration, /42702/);
});

test("paid-order stock finalisation has its ON CONFLICT idempotency index", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-10-08-fix-stock-idempotency-constraint.sql", import.meta.url), "utf8");
  assert.match(migration, /club_stock_movements/);
  assert.match(migration, /organisation_id, idempotency_key/);
  assert.match(migration, /where idempotency_key is not null/i);
});

test("stock finalisation conflict target includes the partial-index predicate", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-10-09-fix-stock-conflict-target.sql", import.meta.url), "utf8");
  assert.match(migration, /on conflict \(organisation_id,idempotency_key\) where idempotency_key is not null do nothing/i);
});

test("staff POS resolves only an authorised physical location", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  assert.match(checkout, /resolveStaffSaleLocationId/);
  assert.match(checkout, /physical\.length === 1 \? physical\[0\]\.id : ""/);
  assert.match(checkout, /\["total", "all", "all-sites"\]/);
});

test("checkout balance reads the customer ledger after account ensure", () => {
  const actions = readFileSync(new URL("../app/club/shop/actions.ts", import.meta.url), "utf8");
  const start = actions.indexOf("export async function getStaffCustomerBalanceAction");
  const source = actions.slice(start, start + 1800);
  assert.match(source, /ensureBalanceAccountForCustomer/);
  assert.match(source, /getBalanceAccountForCustomer/);
  assert.match(source, /balanceMinor: account\?\.balanceMinor \?\? 0/);
});

test("staff checkout ignores stale promotion responses after a basket change", () => {
  const checkout = readFileSync(new URL("../components/club-staff-checkout.tsx", import.meta.url), "utf8");
  const pricingEffect = checkout.slice(checkout.indexOf("evaluateCommercePromotionsAction"), checkout.indexOf("useEffect(() => { const resolved"));
  assert.match(pricingEffect, /let cancelled = false/);
  assert.match(pricingEffect, /if \(cancelled\) return/);
  assert.match(pricingEffect, /return \(\) => \{ cancelled = true; \}/);
});

test("membership cash keeps obligation and declaration settlement distinct", () => {
  const migration = readFileSync(new URL("../supabase/migrations/2026-10-05-club-membership-cash-settlement.sql", import.meta.url), "utf8");
  assert.match(migration, /club_membership_billing_obligations/);
  assert.match(migration, /payment_method_family='cash'/);
  assert.match(migration, /club_record_membership_cash_payment/);
  assert.match(migration, /club_declare_membership_cash_drop/);
  assert.match(migration, /member_drop_box/);
  assert.match(migration, /cash-declaration:/);
  assert.match(migration, /state not in \('paid','recovered','cancelled','waived'\)/);
  assert.match(migration, /club_location_authorized/);
  assert.doesNotMatch(migration.slice(migration.indexOf("club_declare_membership_cash_drop")), /update public\.club_membership_billing_obligations set state='paid'/);
});

test("GSN morning stocktake migration is exact, idempotent, and isolated", () => {
  const sql = readFileSync(new URL("../supabase/migrations/2026-09-13-gsn-morning-stocktake.sql", import.meta.url), "utf8");
  assert.match(sql, /cp\.brand = 'GSN'/);
  assert.match(sql, /cp\.name = c\.name/);
  assert.match(sql, /gsn-stocktake-rotherham-2026-09-13/);
  assert.match(sql, /on conflict \(organisation_id, idempotency_key\) do nothing/);
  assert.match(sql, /13 Sep morning Rotherham gym stocktake/);
  assert.doesNotMatch(sql, /club_supplier_products|club_supplier_parent_products|sell_price_minor|cost_price_minor/);
});
