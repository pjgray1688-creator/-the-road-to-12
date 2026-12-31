import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { effectiveMemberShopCategory, MEMBER_SHOP_CATEGORIES } from "../lib/club-product-taxonomy";
import { renderMadhouseTransformationPayPalRequestEmail } from "../lib/madhouse-transformation-email";

test("Madhouse programme product is discoverable alongside PT packages in Services", async () => {
  assert.ok(MEMBER_SHOP_CATEGORIES.includes("Services"));
  assert.equal(MEMBER_SHOP_CATEGORIES.includes("Programmes" as never), false);
  assert.equal(effectiveMemberShopCategory({ name: "Madhouse 10 Week Transformation Programme", category: "Programmes" }), "Services");
  const page = await readFile(new URL("../app/member-hub/shop/page.tsx", import.meta.url), "utf8");
  assert.match(page, /category: "Services"/);
  assert.match(page, /params\?\.category === "Programmes" \|\| params\?\.category === "Services" \? "Services"/);
});

test("manual PayPal request email preserves quote and safely renders member data", () => {
  const email = renderMadhouseTransformationPayPalRequestEmail({ memberName: "A <Member>", memberEmail: "member@example.com", intakeCode: "madhouse-10-week-2027", amountMinor: 32500, reference: "MH-P3-ABC123" });
  assert.match(email.subject, /MH-P3-ABC123/);
  assert.match(email.text, /£325\.00/);
  assert.match(email.text, /madhouse-10-week-2027/);
  assert.match(email.html, /A &lt;Member&gt;/);
  assert.doesNotMatch(email.html, /<Member>/);
  assert.match(email.text, /No payment has been collected/);
});

test("transformation SQL uses the canonical Stripe route and order location/customer argument order", async () => {
  const programmeSql = await readFile(new URL("../supabase/migrations/2027-04-39-madhouse-transformation-programme.sql", import.meta.url), "utf8");
  const paypalSql = await readFile(new URL("../supabase/migrations/2027-04-41-madhouse-transformation-paypal-pay-in-3.sql", import.meta.url), "utf8");
  const trigger = programmeSql.slice(programmeSql.indexOf("create or replace function public.club_sync_madhouse_transformation_enrolment()"), programmeSql.indexOf("create or replace function public.club_guard_madhouse_transformation_duplicate_order()"));
  assert.match(programmeSql, /position\('p\.stripe_merchant_entity=''madhouse_products_services''' in d\)=0/);
  assert.match(programmeSql, /stripe_merchant_entity='madhouse_products_services',sales_channels=array\['online'\]/);
  assert.match(trigger, /select exists\(select 1 from public\.club_order_items oi join public\.club_commerce_products p/);
  assert.doesNotMatch(trigger, /select i\.intake_code into selected_intake/);
  assert.match(paypalSql, /club_create_commerce_order\(org_id,null,customer,'member_app'/);
});
