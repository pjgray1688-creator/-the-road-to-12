import { createHash } from "node:crypto";

export type MadhouseMembershipAgreement = { version: string; url: string; content: string; contentSha256: string; testOnly: boolean; privacyNoticeUrl: string | null };

type AgreementEnvironment = Partial<Pick<NodeJS.ProcessEnv, "MADHOUSE_MEMBERSHIP_TERMS_VERSION" | "MADHOUSE_MEMBERSHIP_TERMS_URL" | "MADHOUSE_MEMBERSHIP_TERMS_CONTENT" | "MADHOUSE_PRIVACY_NOTICE_URL" | "VERCEL_ENV" | "VERCEL_URL" | "R12_APP_BASE_URL" | "NODE_ENV" | "MADHOUSE_PUBLIC_JOINING_ENABLED">>;

export function readMadhousePrivacyNoticeUrl(env: AgreementEnvironment = process.env): string | null {
  const rawUrl = env.MADHOUSE_PRIVACY_NOTICE_URL?.trim() ?? "";
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}

export function readMadhouseMembershipAgreement(env: AgreementEnvironment = process.env): MadhouseMembershipAgreement | null {
  const version = env.MADHOUSE_MEMBERSHIP_TERMS_VERSION?.trim() ?? "";
  const rawUrl = env.MADHOUSE_MEMBERSHIP_TERMS_URL?.trim() ?? "";
  const content = env.MADHOUSE_MEMBERSHIP_TERMS_CONTENT ?? "";
  const contentBytes = Buffer.byteLength(content, "utf8");
  if (version && version.length <= 100 && rawUrl && content.trim() && contentBytes <= 60_000) {
    try {
      const url = new URL(rawUrl);
      const isTestAgreement = version === "TEST-ONLY-1" || url.pathname === "/join/madhouse-test-agreement";
      if (url.protocol === "https:" && url.hostname && !url.username && !url.password && !(isTestAgreement && env.VERCEL_ENV !== "preview")) return {
        version, url: url.toString(), content, contentSha256: createHash("sha256").update(content, "utf8").digest("hex"),
        testOnly: isTestAgreement, privacyNoticeUrl: readMadhousePrivacyNoticeUrl(env),
      };
    } catch { /* Fall through to the isolated test-only agreement. */ }
  }
  // Never synthesize a test agreement. Joining stays closed until version, URL,
  // complete agreement text and the Madhouse privacy notice are all configured.
  return null;
}
