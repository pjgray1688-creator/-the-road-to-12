export function normalizeStaffCustomerInput(input: { displayName: string; email?: string; phone?: string }) {
  const displayName = input.displayName.trim();
  const email = input.email?.trim().toLowerCase() || undefined;
  const phone = input.phone?.trim() || undefined;
  if (!displayName || displayName.length > 120
    || Boolean(email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    || Boolean(phone && phone.length > 40)) return { ok: false as const, error: "Check the name, email and telephone details." };
  return { ok: true as const, displayName, ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
}
