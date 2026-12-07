import { accessQrMatrix } from "@/lib/qr-code";
import { memberAccessCredentialState } from "@/lib/member-access-credential-state";

export type MemberAccessPassData = {
  pin: string;
  qrToken: string;
  accessAllowed: boolean;
  accessState: string;
  reason: string;
  validFrom?: string;
  validUntil?: string;
  graceState?: string;
  lastRecalculated?: string;
};

const accessStateLabel: Record<string, string> = {
  active: "Active",
  grace: "Grace period",
  action_required: "Action required",
  not_started: "Not started",
  expired: "Expired",
  cancelled: "Cancelled",
  inactive: "Inactive",
  no_access: "No access",
};

export function MemberAccessPass({ pass }: { pass: MemberAccessPassData }) {
  const credentials = memberAccessCredentialState(pass);
  const matrix = credentials.qrAvailable ? accessQrMatrix(pass.qrToken) : [];
  const quietZone = 4;
  const size = matrix.length + quietZone * 2;
  const modules = matrix.flatMap((row, y) => row.map((dark, x) => dark ? `M${x + quietZone} ${y + quietZone}h1v1h-1z` : "")).join("");
  const statusLabel = !pass.accessAllowed ? "ACCESS NOT CURRENT"
    : credentials.qrAvailable && credentials.pinAvailable ? "QR AND PIN AVAILABLE"
      : credentials.qrAvailable ? "QR AVAILABLE"
        : credentials.pinAvailable ? "PIN AVAILABLE" : "CREDENTIAL ISSUE";
  return <div className="member-access-pass">
    <div className="section-heading-row">
      <div><span className="eyebrow">MEMBERSHIP ACCESS</span><h2>{pass.accessAllowed ? accessStateLabel[pass.accessState] ?? "Active" : accessStateLabel[pass.accessState] ?? "No access"}</h2></div>
      <strong>{statusLabel}</strong>
    </div>
    {pass.accessAllowed ? <>
    {credentials.qrAvailable ? <><div style={{ display: "grid", placeItems: "center", padding: "16px 0" }}>
      <svg aria-label="Your Madhouse QR access pass" role="img" viewBox={`0 0 ${size} ${size}`} width={320} height={320} shapeRendering="crispEdges" style={{ background: "white", borderRadius: 12, width: "min(78vw, 320px)", height: "auto" }}>
        <rect width={size} height={size} fill="white"/>
        <path d={modules} fill="black"/>
      </svg>
    </div>
    <p className="muted">Show this QR at check-in. Membership access is confirmed live.</p></> : null}
    {credentials.pinAvailable ? <div className="club-detail-row"><span>Six-digit gym-entry PIN</span><strong style={{ fontSize: "1.7rem", letterSpacing: "0.18em" }}>{pass.pin}</strong></div> : null}
    {!credentials.anyAvailable ? <p role="status" className="muted">Your membership access is active, but R12 could not return a valid access credential. Please contact your gym.</p> : null}
    {credentials.qrAvailable && !credentials.pinAvailable ? <p role="status" className="muted">Your QR pass is available. A valid six-digit PIN is not available for this account.</p> : null}
    </> : <p role="status" className="muted">Your credentials are hidden because membership access is not currently valid. {accessReason(pass.reason)}</p>}
    {pass.accessState === "grace" ? <p className="muted">Access remains active during the current payment grace or retry period.</p> : null}
    {pass.validUntil ? <p className="muted">Current access valid until {new Date(pass.validUntil).toLocaleString("en-GB")}.</p> : null}
    <p className="muted">Your credentials stay the same when your membership or preferred gym changes. Membership eligibility and credential availability do not mean a venue’s electronic door system is enabled. Entry is checked live at the venue.</p>
  </div>;
}

function accessReason(reason: string) {
  const labels: Record<string, string> = {
    membership_expired: "Your membership has expired.",
    membership_paused: "Your membership is paused.",
    membership_inactive: "Your membership is not active.",
    membership_cancelled: "Your membership has ended.",
    payment_action_required: "Please contact the gym about your membership payment.",
    induction_incomplete: "Complete the required induction before using gym access.",
    identity_unverified: "Verify your R12 account before viewing access credentials.",
    no_membership: "Link or activate a gym membership to use this pass.",
  };
  return labels[reason] ?? "Check your membership or contact your gym.";
}
