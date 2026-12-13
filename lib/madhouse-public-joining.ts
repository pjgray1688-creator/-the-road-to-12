export const MADHOUSE_PUBLIC_JOINING_TEST_PROJECT_REF = "cpfmddinellyohjcyefu";
export const MADHOUSE_PUBLIC_JOINING_TEST_ORGANISATION_ID = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";

type JoiningEnvironment = Partial<Pick<NodeJS.ProcessEnv, "MADHOUSE_PUBLIC_JOINING_ENABLED" | "MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS" | "NODE_ENV" | "VERCEL_ENV" | "NEXT_PUBLIC_SUPABASE_URL">>;

export function madhousePublicJoiningRequested(env: JoiningEnvironment = process.env) {
  return env.MADHOUSE_PUBLIC_JOINING_ENABLED === "true" && (env.NODE_ENV !== "production" || env.VERCEL_ENV === "preview");
}

export function madhousePublicJoiningEnabled(env: JoiningEnvironment = process.env) {
  if (!madhousePublicJoiningRequested(env)) return false;
  try {
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && url.hostname.toLowerCase() === `${MADHOUSE_PUBLIC_JOINING_TEST_PROJECT_REF}.supabase.co`;
  } catch { return false; }
}

export function isMadhousePublicJoiningTestRecipient(email: string, env: JoiningEnvironment = process.env) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return new Set((env.MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean)).has(normalized);
}
