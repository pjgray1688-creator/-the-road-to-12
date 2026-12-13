export const MADHOUSE_PUBLIC_JOINING_TEST_PROJECT_REF = "cpfmddinellyohjcyefu";
export const MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";
export const MADHOUSE_PRODUCTION_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";

type JoiningEnvironment = Partial<Pick<NodeJS.ProcessEnv, "MADHOUSE_PUBLIC_JOINING_ENABLED" | "MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS" | "NODE_ENV" | "VERCEL_ENV" | "NEXT_PUBLIC_SUPABASE_URL">>;

export function madhousePublicJoiningRequested(env: JoiningEnvironment = process.env) {
  return env.MADHOUSE_PUBLIC_JOINING_ENABLED === "true";
}

export function madhousePublicJoiningMode(env: JoiningEnvironment = process.env): "preview" | "production" | "local" | null {
  if (env.VERCEL_ENV === "preview") return "preview";
  if (env.VERCEL_ENV === "production" || env.NODE_ENV === "production") return "production";
  return "local";
}

export function madhousePublicJoiningOrganisationId(env: JoiningEnvironment = process.env) {
  return madhousePublicJoiningMode(env) === "preview"
    ? MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID
    : madhousePublicJoiningMode(env) === "production" ? MADHOUSE_PRODUCTION_ORGANISATION_ID : null;
}

export function madhousePublicJoiningEnabled(env: JoiningEnvironment = process.env) {
  if (!madhousePublicJoiningRequested(env)) return false;
  try {
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) return false;
    const hostname = url.hostname.toLowerCase();
    if (madhousePublicJoiningMode(env) === "production") {
      return hostname.endsWith(".supabase.co") && hostname !== `${MADHOUSE_PUBLIC_JOINING_TEST_PROJECT_REF}.supabase.co`;
    }
    return hostname === `${MADHOUSE_PUBLIC_JOINING_TEST_PROJECT_REF}.supabase.co`;
  } catch { return false; }
}

export function isMadhousePublicJoiningTestRecipient(email: string, env: JoiningEnvironment = process.env) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return new Set((env.MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean)).has(normalized);
}
