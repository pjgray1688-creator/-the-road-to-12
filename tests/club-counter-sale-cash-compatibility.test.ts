import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read=(path:string)=>readFileSync(path,"utf8");
const migration=read("supabase/migrations/2027-04-56-madhouse-cash-obligation-counter-sale-compat.sql");
const fixture=read("tests/sql/member-household-billing-lifecycle.sql");
const manager=read("components/club-membership-manager.tsx");
const settlement=read("components/club-membership-cash-payment.tsx");
const harness=read("scripts/validate-coach-nutrition-reconciliation-postgres.sh");

test("cash settlement accepts the provider_type cash classification created by counter-sale schedule materialization",()=>{
  assert.match(migration,/o\.payment_method_family<>'cash' and o\.provider_type<>'cash'/);
  assert.match(migration,/a\.payment_method_family<>'cash' and a\.provider_type<>'cash'/);
  assert.match(migration,/updates no member or payment rows\./i);
  assert.match(migration,/has_function_privilege\('authenticated'.*club_record_verified_membership_cash_payment/);
  assert.match(migration,/^begin;[\s\S]*^commit;\s*$/m);
  assert.match(manager,/row\.provider_type === "cash"/);
  assert.match(settlement,/row\.provider_type === "cash"/);
  assert.match(settlement,/Outstanding cash payment<select/);
  assert.match(settlement,/CashPaymentForm key=\{due\.id\}/);
});

test("PostgreSQL fixture covers idempotent counter-sale cash recovery and next-period creation",()=>{
  assert.match(fixture,/provider_type,payment_method_family[\s\S]{0,350}'cash','other'/);
  assert.match(fixture,/counter-cash-provider-recovery/);
  assert.match(fixture,/Repeated counter-sale cash settlement duplicated payment evidence/);
  assert.match(fixture,/Counter-sale cash recovery did not create exactly one next obligation/);
  assert.ok(harness.indexOf("2027-04-04-madhouse-profile-payments-and-ledger-ux.sql") < harness.indexOf("2027-04-56-madhouse-cash-obligation-counter-sale-compat.sql"));
  assert.match(harness,/run_sql_fixture "Household billing lifecycle" tests\/sql\/member-household-billing-lifecycle\.sql/);
});
