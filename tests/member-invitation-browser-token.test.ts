import assert from "node:assert/strict";
import test from "node:test";
import { captureMemberInvitationToken, memberInvitationFragmentRedirect } from "../lib/member-invitation-browser-token";

const invitationId = "d7d19286-9eec-4bb5-b7bf-1df5df2ebc09";
const token = "a".repeat(64);

test("captures a valid email fragment even when sessionStorage writes are blocked", () => {
  const captured = captureMemberInvitationToken(invitationId, `#token=${token}`, () => { throw new Error("storage blocked"); }, () => { throw new Error("storage blocked"); });
  assert.equal(captured, token);
});

test("captures the delivered query token and accepts older fragment links", () => {
  assert.equal(captureMemberInvitationToken(invitationId, "", () => null, () => undefined, `?invitation=${invitationId}&token=${token}`), token);
  assert.equal(captureMemberInvitationToken(invitationId, `#token=${token}`, () => null, () => undefined, `?invitation=${invitationId}`), token);
});

test("edge redirect moves the email query bearer to a fragment before Next renders", () => {
  const target = memberInvitationFragmentRedirect(`https://app.r12.live/member-hub/activate?invitation=${invitationId}&token=${token}`);
  assert.ok(target);
  const url = new URL(target);
  assert.equal(url.searchParams.get("invitation"), invitationId);
  assert.equal(url.searchParams.has("token"), false);
  assert.equal(url.hash, `#token=${token}`);
  assert.equal(memberInvitationFragmentRedirect(`https://app.r12.live/member-hub/activate?invitation=${invitationId}&token=bad`), null);
});

test("reads the session token when the browser removed the email fragment", () => {
  const captured = captureMemberInvitationToken(invitationId, "", key => key === `r12-member-activation:${invitationId}` ? token : null, () => undefined);
  assert.equal(captured, token);
});

test("rejects malformed or absent bearer tokens without treating the invitation ID as proof", () => {
  const captured = captureMemberInvitationToken(invitationId, "#token=not-a-token", () => null, () => undefined);
  assert.equal(captured, "");
});
