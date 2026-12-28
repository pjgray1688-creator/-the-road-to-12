export type PassRecoveryState = { accessAllowed?: boolean; reason?: string };
export type JoinablePassProduct = { id: string; name: string; durationDays: number; priceMinor: number; promotionTitle?: string; promotionFirstPeriodMinor?: number; promotionStartsAt?: string; promotionEndsAt?: string; promotionAvailable?: boolean; billing?: string };

/** UI requires both the secure database decision and an explicitly expired pass. */
export function mayShowExpiredPassRecovery(pass: PassRecoveryState | undefined, serverAllows: boolean, publicJoiningEnabled: boolean) {
  return serverAllows && publicJoiningEnabled && pass?.accessAllowed === false && pass.reason === "membership_expired";
}

export function eligibleJoinablePasses(rows: readonly JoinablePassProduct[]) {
  return rows.filter(row => Boolean(row.id) && (row.durationDays === 1 || row.durationDays === 7)
    && Number.isSafeInteger(row.priceMinor) && row.priceMinor >= 0);
}
