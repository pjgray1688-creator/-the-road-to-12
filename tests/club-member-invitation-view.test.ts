import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { memberInvitationView } from "../lib/club-member-invitation-view";

test("profile invitation view only selects the exact customer and never enables an ineligible invitation", () => {
  const rows = [
    { customer_id: "one", state: "sent", eligibility: "ready", masked_email: "a••@example.test", sendable: false, invite_expires_at: "2027-01-08T00:00:00Z" },
    { customer_id: "two", state: "failed", eligibility: "ready", sendable: true },
  ];
  assert.deepEqual(memberInvitationView(rows, "two"), { state: "failed", eligibility: "ready", sendable: true });
  assert.deepEqual(memberInvitationView(rows, "absent"), { state: "not_eligible", eligibility: "not eligible for invitation", sendable: false });
});

test("profile invitation action is capability gated and reuses the existing server invitation path", () => {
  const page = readFileSync("app/club/members/[userId]/page.tsx", "utf8");
  const component = readFileSync("components/club-member-account-invitation.tsx", "utf8");
  const action = readFileSync("app/club/members/activation/actions.ts", "utf8");
  assert.match(page, /context\.hasCapability\("members\.link_account"\)/);
  assert.match(page, /club_preview_madhouse_member_activation_invitations/);
  assert.match(component, /sendMadhouseMemberInvitationsAction\(\{ organisationId, customerIds: \[customerId\] \}\)/);
  assert.match(action, /club_preview_madhouse_member_activation_invitations/);
  assert.match(action, /club_queue_madhouse_member_activation_invitations/);
  assert.match(action, /No invitations were queued/);
});

test("account invitation navigation is restricted to the authorised Madhouse manager context", () => {
  const context = readFileSync("lib/club-server-context.ts", "utf8");
  const nav = readFileSync("components/club-shell.tsx", "utf8");
  assert.match(context, /cachedClubCapability\(client, organisation\.id, userId, "members\.link_account"\)/);
  assert.match(nav, /navigation\?\.memberInvitations && organisation\.slug === "madhouse-gym" && \["owner", "gym_admin"\]\.includes\(role\)/);
  assert.match(nav, /\/club\/members\/activation/);
});
