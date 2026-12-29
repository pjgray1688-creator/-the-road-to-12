import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { ClubCommerceProduct } from "../lib/club-commerce";
import { classifyMadhousePayPalBasket, MADHOUSE_PAYPAL_ORGANISATION_ID, madhousePayPalRequestKind } from "../lib/madhouse-paypal-basket";
import { renderMadhousePtPayPalRequestEmail } from "../lib/madhouse-transformation-email";

function product(overrides: Partial<ClubCommerceProduct> = {}) {
  return {
    id: "7c6a1262-ecf7-4605-8bd7-4fc0f8f8067c", organisationId: MADHOUSE_PAYPAL_ORGANISATION_ID,
    name: "PT package", sku: "MH-SVC-PT-10", description: "Ten PT sessions", category: "Programmes",
    sellPriceMinor: 24000, currency: "GBP", active: true, salesChannels: ["online"], stockTracked: false,
    isServiceProduct: true, serviceId: "c7a62ab2-f2d8-490e-bb90-2f7482b9b348", serviceCreditQuantity: 10,
    ...overrides,
  } as ClubCommerceProduct;
}

test("PayPal basket is available only for a single eligible Madhouse package", () => {
  const pt = product();
  const transformation = product({ sku: "MH-TRANSFORMATION-10W-2027", isServiceProduct: false, serviceId: undefined, serviceCreditQuantity: 0 });
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: pt, quantity: 1 }]), "pt_package");
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: transformation, quantity: 1 }]), "transformation");
  assert.equal(classifyMadhousePayPalBasket("another-organisation", [{ product: pt, quantity: 1 }]), null);
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: pt, quantity: 2 }]), null);
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: pt, quantity: 1 }, { product: transformation, quantity: 1 }]), null);
});

test("PayPal basket excludes inactive, offline, stock and non-package products", () => {
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: product({ active: false }), quantity: 1 }]), null);
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: product({ salesChannels: ["pos"] }), quantity: 1 }]), null);
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: product({ stockTracked: true }), quantity: 1 }]), null);
  assert.equal(classifyMadhousePayPalBasket(MADHOUSE_PAYPAL_ORGANISATION_ID, [{ product: product({ sku: "MH-SVC-PT-10", serviceId: undefined }), quantity: 1 }]), null);
});

test("manual request response retains the selected product kind even when programme RPC omits labels", () => {
  assert.equal(madhousePayPalRequestKind(true, { request_reference: "MH-P3-1" }), "transformation");
  assert.equal(madhousePayPalRequestKind(false, { request_kind: "pt_package" }), "pt_package");
});

test("PT PayPal request email preserves package and quote while escaping customer text", () => {
  const email = renderMadhousePtPayPalRequestEmail({ memberName: "Sam <Member>", memberEmail: "sam@example.com", productName: "10 PT sessions & support", amountMinor: 24000, reference: "MH-PT-P3-ABC123", orderId: "order-123" });
  assert.match(email.subject, /MH-PT-P3-ABC123/);
  assert.match(email.text, /10 PT sessions & support/);
  assert.match(email.text, /£240\.00/);
  assert.match(email.text, /order-123/);
  assert.match(email.html, /Sam &lt;Member&gt;/);
  assert.doesNotMatch(email.html, /<Member>/);
  assert.match(email.text, /no PT credits have been activated/);
});

test("PT request migration validates the product and records audited payment before activation", async () => {
  const sql = await readFile(new URL("../supabase/migrations/2027-04-42-madhouse-pt-paypal-requests.sql", import.meta.url), "utf8");
  const requestRpc = sql.slice(sql.indexOf("create or replace function public.club_request_madhouse_pt_paypal"), sql.indexOf("create or replace function public.club_confirm_madhouse_pt_paypal"));
  const confirmRpc = sql.slice(sql.indexOf("create or replace function public.club_confirm_madhouse_pt_paypal"), sql.indexOf("create or replace function public.club_list_madhouse_pt_paypal_requests"));
  assert.match(requestRpc, /club_commerce_package_rules[\s\S]*package_kind='pt_block'/);
  assert.match(requestRpc, /p\.service_id is not null and p\.service_credit_quantity>0/);
  assert.match(sql, /unique\(organisation_id,user_id,request_key\)/);
  assert.match(requestRpc, /payment_status='awaiting_paypal'/);
  assert.match(sql, /club_madhouse_pt_paypal_no_conflicting_checkout before insert/);
  assert.match(sql, /club_madhouse_paypal_no_conflicting_external_attempt before insert or update/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(org_id::text\|\|':'\|\|member_id::text\|\|':'\|\|v_product_id::text,0\)\)/);
  assert.match(confirmRpc, /club_capability_allowed\(org_id,auth\.uid\(\),'payments\.take'\)/);
  assert.match(confirmRpc, /club_finalize_paid_order\(r\.commerce_order_id,auth\.uid\(\)\)/);
  assert.match(confirmRpc, /club_payments/);
  assert.match(confirmRpc, /if r\.payment_status='paid' then return jsonb_build_object\('duplicate',true/);
  assert.match(confirmRpc, /if exists\(select 1 from public\.club_payments where organisation_id=org_id and external_reference=/);
});

test("manual PayPal confirmation stays unpaid until staff action and email worker targets the operator inbox", async () => {
  const transformationSql = await readFile(new URL("../supabase/migrations/2027-04-41-madhouse-transformation-paypal-pay-in-3.sql", import.meta.url), "utf8");
  const confirmSql = transformationSql.slice(transformationSql.indexOf("create or replace function public.club_confirm_madhouse_transformation_paypal"), transformationSql.indexOf("create or replace function public.club_list_madhouse_transformation_paypal_requests"));
  const worker = await readFile(new URL("../app/api/internal/notification-worker/route.ts", import.meta.url), "utf8");
  assert.match(transformationSql, /email_state text not null default 'queued'/);
  assert.match(transformationSql, /payment_status text not null default 'awaiting_paypal'/);
  assert.match(transformationSql, /club_create_commerce_order\(org_id,null,customer,'member_app'/);
  assert.match(confirmSql, /payment_status='paid'/);
  assert.match(confirmSql, /club_orders set status='paid'/);
  assert.match(worker, /club_madhouse_transformation_paypal_requests/);
  assert.match(worker, /recipientEmail: "contact@madhousegym\.online"/);
  assert.match(worker, /club_madhouse_pt_paypal_requests/);
});
