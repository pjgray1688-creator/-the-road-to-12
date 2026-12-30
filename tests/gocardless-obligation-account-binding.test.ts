import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { goCardlessPaymentEvent } from "../lib/gocardless-recurring";

const migration = readFileSync("supabase/migrations/2027-04-44-madhouse-gocardless-obligation-account-binding.sql", "utf8");
const webhook = readFileSync("app/api/webhooks/gocardless/route.ts", "utf8");

test("failed payment webhook uses the signed account event, then safely binds a legacy null-account obligation", () => {
  const failed = goCardlessPaymentEvent({
    id: "EV-acceptance", resource_type: "payments", action: "failed",
    created_at: "2026-12-30T00:51:00.000Z", links: { payment: "PMacceptance", customer: "CUacceptance", mandate: "MDacceptance" },
  });
  assert.equal(failed?.status, "failed");
  assert.match(webhook, /club_record_gocardless_account_event/);
  assert.match(webhook, /club_bind_madhouse_gocardless_obligation_account/);
  assert.match(webhook, /if \(ownedByR12\)[\s\S]*club_reconcile_gocardless_collection_event/);
});

test("account binding requires one account-scoped verified identity and exact provider payment evidence", () => {
  assert.match(migration, /provider_transaction_reference=p_provider_payment_reference/);
  assert.match(migration, /identity\.provider_account_key=p_account_key/);
  assert.match(migration, /identity\.verified_by is not null and identity\.verified_at is not null/);
  assert.match(migration, /transaction\.amount_minor=obligation\.amount_minor and transaction\.currency=obligation\.currency/);
  assert.match(migration, /transaction\.provider_mandate_reference is not null/);
  assert.match(migration, /if evidence_count<>1 or other_account_count<>0 then/);
});

test("new legacy obligations inherit the evidence account and paid-out repair reuses the idempotent provider reconciler", () => {
  assert.match(migration, /provider_subscription_reference,provider_account_key,amount_minor/);
  assert.match(migration, /evidence\.provider_customer_reference,null,evidence\.provider_account_key/);
  assert.match(migration, /club_reconcile_gocardless_collection_event\([\s\S]*'paid_out'/);
  assert.match(migration, /event\.action='paid_out'/);
});
