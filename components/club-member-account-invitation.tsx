"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendMadhouseMemberInvitationsAction } from "@/app/club/members/activation/actions";
import styles from "./club-member-account-invitation.module.css";

type Invitation = {
  state: string;
  eligibility: string;
  maskedEmail?: string;
  sendable: boolean;
  expiresAt?: string;
};

const stateLabels: Record<string, string> = {
  queued: "Queued for delivery",
  sent: "Sent · awaiting account link",
  completed: "Account linked",
  redeemed: "Account linked",
  already_linked: "Account linked",
  expired: "Invitation expired",
  failed: "Delivery failed",
  revoked: "Invitation revoked",
};

export function ClubMemberAccountInvitation({ organisationId, customerId, invitation, deliveryReady }: {
  organisationId: string;
  customerId: string;
  invitation?: Invitation;
  deliveryReady: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string>();
  const label = stateLabels[invitation?.state ?? ""] ??
    (invitation?.eligibility === "already_linked" ? "Account linked" : invitation?.eligibility.replaceAll("_", " ") ?? "Invitation status unavailable");
  const canSend = deliveryReady && invitation?.sendable === true;

  return <section className={styles.invitation} aria-label="R12 account invitation">
    <div className={styles.copy}>
      <strong>R12 account</strong>
      <span>{invitation?.maskedEmail ? `${invitation.maskedEmail} · ` : ""}{label}</span>
      {invitation?.expiresAt && invitation.state !== "completed" && invitation.state !== "redeemed"
        ? <small>Invitation expires {new Date(invitation.expiresAt).toLocaleDateString("en-GB", { timeZone: "Europe/London" })}</small>
        : null}
    </div>
    {canSend ? <button type="button" className={`secondary ${styles.button}`} disabled={pending} onClick={() => {
      if (!window.confirm("Queue one secure R12 invitation for this member? Their membership and gym access will not change.")) return;
      startTransition(async () => {
        setMessage(undefined);
        const result = await sendMadhouseMemberInvitationsAction({ organisationId, customerIds: [customerId] });
        setMessage(result.ok
          ? result.queued ? "Invitation queued. Delivery status will update when the email worker processes it." : "No invitation was queued; an active invitation may already exist."
          : result.error);
        router.refresh();
      });
    }}>{pending ? "Queueing…" : invitation?.state === "expired" || invitation?.state === "failed" || invitation?.state === "revoked" ? "Send again" : "Send invitation"}</button> : null}
    {!deliveryReady ? <small>Invitation delivery is not configured. No email was sent.</small> : null}
    {message ? <p className={styles.message} role="status">{message}</p> : null}
  </section>;
}
