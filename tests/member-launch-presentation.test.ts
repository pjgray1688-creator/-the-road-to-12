import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("Member Area uses the official Glow Zone brand and opens Balance management separately from Shop", () => {
  const home = read("components/member-hub.tsx");
  const balance = read("app/member-hub/balance/page.tsx");
  const shop = read("app/member-hub/shop/page.tsx");
  assert.match(home, /glow-zone-brand\.png/);
  assert.match(home, /member-hub\/balance\?org=/);
  assert.match(balance, /MadhouseBalanceCardTopup/);
  assert.doesNotMatch(shop, /MadhouseBalanceCardTopup/);
  const paymentAction = read("app/club/shop/actions.ts");
  assert.match(paymentAction, /success_url:`\$\{siteUrl\(\)\}\/member-hub\/balance\?/);
  assert.match(paymentAction, /cancel_url:`\$\{siteUrl\(\)\}\/member-hub\/balance\?/);
  assert.match(balance, /signed payment confirmation/);
});

test("private readiness and repeat-pass controls live in Membership Management", () => {
  const membership = read("app/member-hub/profile/page.tsx");
  const shop = read("app/member-hub/shop/page.tsx");
  assert.match(membership, /title="Your Madhouse membership"/);
  assert.match(membership, /club_get_my_madhouse_health_screening_status/);
  assert.match(membership, /MadhouseRepeatPassPurchase/);
  assert.match(membership, /getCurrentMadhouseHealthScreening/);
  assert.doesNotMatch(shop, /getCurrentMadhouseHealthScreening|club_get_my_madhouse_health_screening_status|MadhouseRepeatPassPurchase/);
  assert.match(read("components/madhouse-repeat-pass-purchase.tsx"), /not the validated PAR-Q\+/);
  assert.match(read("app/club/join/actions.ts"), /validReadinessAnswers/);
});

test("price match is a compact product action with the exact product and variant preselected", () => {
  const request = read("components/club-price-match-request.tsx");
  const selector = read("components/club-product-family-selector.tsx");
  const shop = read("components/club-shop.tsx");
  assert.match(shop, /Found it cheaper\?/);
  assert.match(request, /basketProducts\.find\(item => item\.id === selectedProductId\)/);
  assert.match(request, /productLabel\(selectedProduct\)/);
  assert.match(request, /member-price-match-form/);
  assert.match(request, /basketProducts\.length > 1/);
  assert.match(request, /value=\{selectedProduct\?\.id \?\? ""\}/);
  assert.doesNotMatch(request, /price-match-products|allProducts|catalogueProducts/);
  assert.equal((shop.match(/Found it cheaper\?/g) ?? []).length, 1);
  assert.match(shop, /priceMatchProducts\.length \? <button/);
  assert.doesNotMatch(selector, /Found it cheaper\?|onPriceMatch/);
  assert.match(shop, /memberPriceMatchBasketProducts\(products\.map\(item => \(\{ \.\.\.item, activeSportsTradeSupplied: activeSportsTradeIds\.has\(item\.id\) \}\)\), basket\)/);
  assert.match(request, /Total competing price including delivery/);
  assert.match(request, /beginApprovedPriceMatchCheckoutAction/);
});

test("pending price checks remain visible only to the two system administrators in Club alerts", () => {
  const overview = read("app/club/page.tsx");
  const admins = read("lib/club-system-administration.ts");
  assert.match(overview, /systemAdministrator && context\.navigation\.finance \? await supabase\.rpc\("club_list_price_match_requests"/);
  assert.match(overview, /unavailable: !systemAdministrator \|\| !context\.navigation\.finance \|\| priceMatchError/);
  assert.match(overview, /Operational alerts/);
  assert.match(admins, /MADHOUSE_SYSTEM_ADMIN_USER_IDS/);
  assert.match(admins, /db8c0932-ec65-40c7-b054-05b820078e5c/);
  assert.match(admins, /97e7b69f-ce77-4256-8f4c-5ed77b4a7e84/);
});

test("Gym Access keeps live server eligibility and shows QR/PIN before any restricted-only venue guidance", () => {
  const page = read("app/member-hub/access/page.tsx");
  const pass = read("components/member-access-pass.tsx");
  const venue = read("components/member-access-venue-eligibility.tsx");
  assert.match(page, /club_get_my_access_pass/);
  assert.match(pass, /credentials\.qrAvailable \? accessQrMatrix/);
  assert.match(pass, /credentials\.pinAvailable \? <div/);
  assert.match(venue, /club_get_my_venue_access_status/);
  assert.match(venue, /if \(!restricted\.length\) return null/);
  assert.match(venue, /What to do:/);
  assert.doesNotMatch(venue, /Electronic entry<\/span>/);
  assert.match(venue, /doorAccessState === "checkin_only"\) return undefined/);
  assert.doesNotMatch(venue, /currently check-in only/);
});

test("Madhouse joining uses the existing official club branding", () => {
  const join = read("components/madhouse-public-join.tsx");
  const css = read("components/madhouse-public-join.css");
  const action = read("app/club/join/actions.ts");
  assert.match(join, /madhouse-club-wide\.png/);
  assert.match(join, /alt="Madhouse Gym"/);
  assert.match(css, /\.mhp-brand-logo/);
  assert.doesNotMatch(join, /YOUR NEXT CHAPTER STARTS HERE|PERSONAL DETAILS/);
  assert.match(join, /Member name/);
  assert.match(join, /Verified email/);
  assert.match(join, /Home gym preference/);
  assert.match(join, /Emergency contact/);
  assert.match(join, /Date of birth \(if required\)/);
  assert.match(join, /mhp-order-summary/);
  assert.match(action, /club_start_madhouse_public_joining_optional_home_location/);
  assert.match(join, /Answer every health screening question before continuing/);
  assert.match(join, /checked=\{answers\[question\.key as keyof ReadinessAnswers\] === answer\}/);
  assert.match(css, /\.mhp-readiness-question\{[^}]*border:1px solid/);
  assert.match(css, /\.mhp-readiness-options\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:620px\)/);
});

test("promotion reads use the effects relation and Golden Ticket monthly redemption stays server authoritative", () => {
  const promotionPage = read("app/club/promotions/page.tsx");
  const memberShop = read("app/member-hub/shop/page.tsx");
  const clubShop = read("app/club/shop/page.tsx");
  const engine = read("supabase/migrations/2026-10-01-club-promotions-engine.sql");
  assert.match(promotionPage, /effects:club_promotion_effects\(/);
  assert.match(memberShop, /effects:club_promotion_effects\(/);
  assert.match(clubShop, /effects:club_promotion_effects\(/);
  assert.match(engine, /unique \(organisation_id, promotion_id, user_id, calendar_month\)/);
  assert.match(engine, /not exists\(select 1 from public\.club_golden_ticket_redemptions/);
  assert.match(engine, /'saving_minor',best_save/);
});
