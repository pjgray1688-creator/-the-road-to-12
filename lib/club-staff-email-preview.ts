import { renderNotification, type NotificationTemplateKey } from "./notification-templates";
import { siteUrl } from "./site-url";

export const CLUB_STAFF_EMAIL_PREVIEW_KEYS = [
  "staff_owner",
  "staff_coach",
  "member_activation",
  "madhouse_member_invitation",
  "madhouse_join_welcome",
] as const;

export type ClubStaffEmailPreviewKey = typeof CLUB_STAFF_EMAIL_PREVIEW_KEYS[number];

const samples: Record<ClubStaffEmailPreviewKey, { templateKey: NotificationTemplateKey; payload: Record<string, unknown> }> = {
  staff_owner: { templateKey: "staff_invitation", payload: { name: "Keenan", email: "keenan@example.test", role: "owner", coachEnabled: true, organisationName: "Madhouse", venueNames: ["Rotherham", "Carlton"], expiresAt: "2026-11-14T12:00:00Z", grantId: "example-only" } },
  staff_coach: { templateKey: "staff_invitation", payload: { name: "Luke", email: "luke@example.test", role: "trainer", coachEnabled: true, organisationName: "Madhouse", venueNames: ["Rotherham", "Carlton"], expiresAt: "2026-11-14T12:00:00Z", grantId: "example-only" } },
  member_activation: { templateKey: "member_activation", payload: { name: "Alex Member", organisationName: "Madhouse", testMode: true } },
  madhouse_member_invitation: { templateKey: "madhouse_member_invitation", payload: { name: "Alex Member", maskedEmail: "a••••@example.test", activationUrl: `${siteUrl()}/member-hub/activate?invitation=d7d19286-9eec-4bb5-b7bf-1df5df2ebc09&token=${"a".repeat(64)}`, testMode: true } },
  madhouse_join_welcome: { templateKey: "madhouse_join_welcome", payload: { name: "Alex", productName: "Preview membership", amountMinor: 4900, joiningFeeMinor: 2200, firstPeriodMinor: 2700, currency: "GBP", checkoutKind: "monthly_recurring", termsVersion: "Approval pending", termsAcceptedAt: "2026-12-13T12:00:00Z", privacyNoticeUrl: "https://madhousegym.online/privacy", testMode: true } },
};

/** The exact sample rendering shared by Club's preview and allowlisted test sender. */
export function renderClubStaffEmailPreview(key: ClubStaffEmailPreviewKey, organisationName = "Madhouse") {
  const sample = samples[key];
  if (!sample) throw new Error("Unsupported staff email preview sample");
  const payload = key === "staff_owner" || key === "staff_coach" || key === "member_activation"
    ? { ...sample.payload, organisationName }
    : sample.payload;
  return renderNotification({ templateKey: sample.templateKey, payload: { ...payload, testMode: true } });
}
