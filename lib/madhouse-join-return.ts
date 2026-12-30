export type VerifiedJoinAccount = { email: string; firstName: string; lastName: string };

const reusableDetailFields = new Set(["phone", "dateOfBirth", "addressLine1", "addressLine2", "townCity", "postcode", "emergencyName", "emergencyPhone"]);

export function madhouseJoinReturnPath(productId?: string, programmeContinuation = false) {
  const params = new URLSearchParams();
  if (productId) params.set("product", productId);
  if (programmeContinuation) params.set("programme", "transformation-2027");
  const query = params.toString();
  return `/join/madhouse-gym${query ? `?${query}` : ""}`;
}

/** Keep saved application details only when they belong to the verified account. */
export function verifiedMadhouseJoinFields(account: VerifiedJoinAccount, saved?: Record<string, string>) {
  const sameAccount = saved?.email?.trim().toLowerCase() === account.email.trim().toLowerCase();
  const reusable = sameAccount && saved
    ? Object.fromEntries(Object.entries(saved).filter(([key]) => reusableDetailFields.has(key)))
    : {};
  return {
    ...reusable,
    email: account.email,
    emailConfirm: account.email,
    firstName: account.firstName,
    lastName: account.lastName,
  };
}
