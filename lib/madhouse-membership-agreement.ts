export type MadhouseMembershipAgreement = { version: string; url: string; testOnly: boolean; privacyNoticeUrl: string | null };

type AgreementEnvironment = Partial<Pick<NodeJS.ProcessEnv, "MADHOUSE_MEMBERSHIP_TERMS_VERSION" | "MADHOUSE_MEMBERSHIP_TERMS_URL" | "MADHOUSE_PRIVACY_NOTICE_URL" | "VERCEL_ENV" | "VERCEL_URL" | "R12_APP_BASE_URL" | "NODE_ENV" | "MADHOUSE_PUBLIC_JOINING_ENABLED">>;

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
  if (version && version.length <= 100 && rawUrl) {
    try {
      const url = new URL(rawUrl);
      const isTestAgreement = version === "TEST-ONLY-1" || url.pathname === "/join/madhouse-test-agreement";
      if (url.protocol === "https:" && url.hostname && !url.username && !url.password && !(isTestAgreement && env.VERCEL_ENV !== "preview")) return { version, url: url.toString(), testOnly: isTestAgreement, privacyNoticeUrl: readMadhousePrivacyNoticeUrl(env) };
    } catch { /* Fall through to the isolated test-only agreement. */ }
  }
  if (env.MADHOUSE_PUBLIC_JOINING_ENABLED !== "true" || env.VERCEL_ENV !== "preview") return null;
  const configuredOrigin = env.R12_APP_BASE_URL?.trim();
  let origin: string | null = null;
  if (configuredOrigin) {
    try {
      const url = new URL(configuredOrigin);
      if (url.protocol === "https:" && url.hostname.endsWith(".vercel.app") && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) origin = url.origin;
    } catch { /* Use a deployment URL only when no stable preview origin is configured. */ }
    if (!origin) return null;
  } else {
    const host = env.VERCEL_URL?.trim();
    if (host && /^[A-Za-z0-9.-]+$/.test(host)) origin = `https://${host}`;
  }
  if (!origin) return null;
  return { version: "TEST-ONLY-1", url: `${origin}/join/madhouse-test-agreement`, testOnly: true, privacyNoticeUrl: readMadhousePrivacyNoticeUrl(env) };
}
