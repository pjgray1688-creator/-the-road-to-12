import test from "node:test";
import assert from "node:assert/strict";
import { memberNotificationInboxHref } from "../lib/member-notification-navigation";

test("the installed R12 TWA notification inbox stays inside the /training scope", () => {
  assert.equal(memberNotificationInboxHref("/training"), "/training/notifications");
  assert.equal(memberNotificationInboxHref("/training/edit"), "/training/notifications");
  assert.equal(memberNotificationInboxHref("/member-hub/shop"), "/member-hub/notifications");
});
