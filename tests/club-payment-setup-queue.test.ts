import assert from "node:assert/strict";
import test from "node:test";
import { clubPaymentSetupQueueStatus, filterClubPaymentSetupQueue, type ClubPaymentSetupQueueRow } from "../lib/club-payment-setup-queue";

const rows: ClubPaymentSetupQueueRow[] = [
  { membership_id: "cash", customer_id: "payer-cash", member_name: "Aimee Member", membership_name: "Standard Monthly", expected_method: "cash", covered_people: 1 },
  { membership_id: "gocardless", customer_id: "payer-family", member_name: "Beth Member", email: "beth@example.test", membership_name: "Family Membership", expected_method: null, arrangement_id: "arr-gc", provider_type: "gocardless", provider_authority_state: "active", collection_status: "ready", collection_control: "external", covered_people: 4 },
  { membership_id: "setup", customer_id: "payer-setup", member_name: "Cal Member", membership_name: "Standard Monthly", arrangement_id: "arr-setup", provider_type: "stripe", provider_authority_state: "pending", collection_status: "blocked", latest_setup_state: "method_authorized" },
  { membership_id: "review", customer_id: "payer-review", member_name: "Dev Member", membership_name: "Off Peak", arrangement_id: "arr-review", provider_type: "stripe", provider_authority_state: "expired", collection_status: "blocked" },
];

test("payment setup queue separates active collection, setup, missing arrangement, manual method and review", () => {
  assert.equal(clubPaymentSetupQueueStatus(rows[1]!), "active");
  assert.equal(clubPaymentSetupQueueStatus(rows[2]!), "setup_in_progress");
  assert.equal(clubPaymentSetupQueueStatus(rows[0]!), "no_arrangement");
  assert.equal(clubPaymentSetupQueueStatus(rows[3]!), "review");
  assert.deepEqual(filterClubPaymentSetupQueue(rows, "", "no_arrangement").map(row => row.membership_id), ["cash"]);
  assert.deepEqual(filterClubPaymentSetupQueue(rows, "", "manual").map(row => row.membership_id), ["cash"]);
  assert.deepEqual(filterClubPaymentSetupQueue(rows, "", "setup_in_progress").map(row => row.membership_id), ["setup"]);
  assert.deepEqual(filterClubPaymentSetupQueue(rows, "", "active").map(row => row.membership_id), ["gocardless"]);
});

test("payment setup search finds payer, email, membership and venue without changing arrangement ownership", () => {
  assert.deepEqual(filterClubPaymentSetupQueue([{ ...rows[1]!, venue: "Carlton" }], "beth@example.test", "all").map(row => row.membership_id), ["gocardless"]);
  assert.deepEqual(filterClubPaymentSetupQueue([{ ...rows[1]!, venue: "Carlton" }], "carlton", "all").map(row => row.membership_id), ["gocardless"]);
  assert.equal(rows[1]?.collection_control, "external");
});
