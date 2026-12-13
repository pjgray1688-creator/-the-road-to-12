export type MemberAccessCredentialData = {
  pin?: string | null;
  qrToken?: string | null;
  accessAllowed: boolean;
};

export function memberAccessCredentialState(pass: MemberAccessCredentialData) {
  const pinAvailable = pass.accessAllowed && /^\d{6}$/.test(pass.pin ?? "");
  const qrAvailable = pass.accessAllowed && /^R12-[A-F0-9]{32}$/i.test(pass.qrToken ?? "");
  return { pinAvailable, qrAvailable, anyAvailable: pinAvailable || qrAvailable };
}
