import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eligibleJoinablePasses, mayShowExpiredPassRecovery } from "../lib/member-pass-recovery";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("expired pass recovery is shown only after server approval for an expired pass", () => {
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: false, reason: "membership_expired" }, true, true), true);
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: false, reason: "payment_action_required" }, true, true), false);
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: false, reason: "membership_paused" }, true, true), false);
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: true, reason: "membership_expired" }, true, true), false);
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: false, reason: "membership_expired" }, false, true), false);
  assert.equal(mayShowExpiredPassRecovery({ accessAllowed: false, reason: "membership_expired" }, true, false), false);
});

test("pass recovery includes only live day and week catalogue products", () => {
  assert.deepEqual(eligibleJoinablePasses([
    { id: "day", name: "Day Pass", durationDays: 1, priceMinor: 500 },
    { id: "week", name: "Week Pass", durationDays: 7, priceMinor: 1200 },
    { id: "monthly", name: "Standard Monthly", durationDays: 0, priceMinor: 2700 },
    { id: "bad-price", name: "Bad", durationDays: 1, priceMinor: -1 },
  ]).map(row => row.id), ["day", "week"]);
});

test("supplier notification conflict targets match the partial unique index in both writers", () => {
  const migration = read("../supabase/migrations/2027-04-34-madhouse-legacy-shelf-readiness-compatibility.sql");
  assert.match(migration, /club_notification_ready_once_uq/);
  assert.match(migration, /club_confirm_supplier_shelf_ready\(uuid,uuid\)/);
  assert.match(migration, /club_allocate_supplier_units\(uuid,uuid,uuid,integer\)/);
  assert.match(migration, /ON CONFLICT \(order_id,event_type\) WHERE event_type = ''order_ready_for_collection'' DO NOTHING/);
});

test("staff access projection keeps authorised venue scoping for Madhouse", () => {
  const migration = read("../supabase/migrations/2027-04-33-madhouse-canonical-access-and-arrears.sql");
  assert.match(migration, /club_location_authorized\(p_organisation_id,customer\.preferred_location_id\)/);
  assert.match(migration, /club_has_active_role\(p_organisation_id,array\['owner','gym_admin'\]\)/);
  assert.match(migration, /projection\.organisation_id=p_organisation_id/);
});

test("pass rejoin links resume the existing joining flow with the selected catalogue product", () => {
  const access = read("../app/member-hub/access/page.tsx");
  const joining = read("../app/join/[clubSlug]/page.tsx");
  assert.match(access, /club_get_my_madhouse_pass_recovery_eligibility/);
  assert.match(access, /joinablePasses\.map/);
  assert.match(joining, /initialProductId=\{publicSearch\?\.product\}/);
  const supplier = read("../supabase/migrations/2027-04-35-madhouse-expired-pass-recovery-eligibility.sql");
  assert.match(supplier, /club_list_supplier_demand\(uuid\)/);
  assert.match(supplier, /'{1,2}order_id'{1,2},d\.order_id/);
});
