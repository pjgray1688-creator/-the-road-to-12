import { createHmac, randomInt } from "node:crypto";

export const MEMBER_LINK_CODE_LIFETIME_MS = 10 * 60_000;
export const MEMBER_LINK_CODE_MAX_ATTEMPTS = 5;

export function normalizeMemberLinkEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function createMemberLinkCode() {
  return randomInt(0, 100_000_000).toString().padStart(8, "0");
}

export function memberLinkDigest(secret: string, scope: "email" | "ip" | "code", value: string) {
  return createHmac("sha256", secret).update(`madhouse-member-link:${scope}:${value}`).digest("hex");
}

export function memberLinkCodeDigest(secret: string, userId: string, email: string, code: string) {
  return memberLinkDigest(secret, "code", `${userId}:${email}:${code}`);
}
