import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("member linking keeps exact verified-email claim flow and provides Madhouse support for unresolved matches", () => {
  const page = read("app/member-hub/link/page.tsx");
  const claim = read("components/club-member-claim.tsx");
  assert.match(page, /member-area-page member-link-page/);
  assert.doesNotMatch(page, /eyebrow=/);
  assert.match(page, /organisation\.slug === "madhouse-gym" \? "mailto:contact@madhousegym\.online"/);
  assert.match(claim, /claim\.state !== "ready" \|\| !claim\.customer_id/);
  assert.match(claim, /claimExistingMemberAction\(organisationId, claim\.customer_id!/);
  assert.match(claim, /supportHref\}>Contact Madhouse Gym/);
  assert.match(claim, /More than one membership record uses this email/);
});

test("invitation presentation is searchable and filterable while counting only actual review exceptions", () => {
  const component = read("components/club-member-activation-invitations.tsx");
  const styles = read("components/club-desktop-shell.global.css");
  assert.match(component, /const sendable = rows\.filter\(row => row\.sendable\)/);
  assert.match(component, /customerIds: sendable\.map\(row => row\.id\)/);
  assert.match(component, /type="search"/);
  assert.match(component, /aria-label="Invitation counts"/);
  assert.match(component, /Show<select/);
  assert.doesNotMatch(component, /Resolve member record/);
  assert.match(component, /rows\.filter\(needsStaffReview\)/);
  assert.match(component, /reviewExceptionStatuses/);
  assert.match(component, /settledInvitationStates\.has\(row\.state\)/);
  assert.match(component, /statusCount\("already_linked"\)/);
  assert.match(component, /Invitation is queued for delivery/);
  assert.match(component, /Add a verified member email address/);
  assert.match(component, /duplicate or shared address/);
  assert.match(component, /madhouse-invitation-table-wrap/);
  for (const className of ["madhouse-invitation-metrics", "madhouse-invitation-toolbar", "madhouse-invitation-table-wrap", "member-link-page", "club-system-admin-grid"]) assert.match(styles, new RegExp(`\\.${className}`));
});
