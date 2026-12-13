export const MADHOUSE_LAUNCH_TESTING_SUPABASE_PROJECT = "cpfmddinellyohjcyefu";
export const MADHOUSE_LAUNCH_TESTING_ORGANISATION = "59a3cef9-13ce-4ce3-b231-8011d3c678d4";
export const MADHOUSE_PRODUCTION_SUPABASE_PROJECT = "fesbwmpmxeqvkqkhigod";
export const MADHOUSE_PRODUCTION_ORGANISATION = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";

type InvitationTenantEnvironment = { VERCEL_ENV?: string; NEXT_PUBLIC_SUPABASE_URL?: string };

function projectRef(env: InvitationTenantEnvironment): string | null {
  try {
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) return null;
    const match = url.hostname.toLowerCase().match(/^([a-z0-9-]+)\.supabase\.co$/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Resolve the Madhouse tenant exclusively from trusted server deployment configuration. */
export function madhouseInvitationOrganisationId(env: InvitationTenantEnvironment = process.env as InvitationTenantEnvironment): string | null {
  const ref = projectRef(env);
  if (env.VERCEL_ENV === "preview") {
    return ref === MADHOUSE_LAUNCH_TESTING_SUPABASE_PROJECT ? MADHOUSE_LAUNCH_TESTING_ORGANISATION : null;
  }
  if (env.VERCEL_ENV === "production") {
    return ref === MADHOUSE_PRODUCTION_SUPABASE_PROJECT ? MADHOUSE_PRODUCTION_ORGANISATION : null;
  }
  return null;
}

export function isMadhouseInvitationOrganisationAllowed(requestedOrganisationId: string, env: InvitationTenantEnvironment = process.env as InvitationTenantEnvironment): boolean {
  const configured = madhouseInvitationOrganisationId(env);
  return configured !== null && requestedOrganisationId === configured;
}
