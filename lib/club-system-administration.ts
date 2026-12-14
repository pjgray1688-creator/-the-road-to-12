import type { SupabaseClient, User } from "@supabase/supabase-js";
import { resolveClubOrganisationContext } from "./club-server-context";

export const MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID = "fa44592a-1593-4ad3-a621-63a4a4bcbceb";
export const MADHOUSE_SYSTEM_ADMIN_USER_IDS = [
  "db8c0932-ec65-40c7-b054-05b820078e5c", // Peter Gray
  "97e7b69f-ce77-4256-8f4c-5ed77b4a7e84", // Keenan Freer
] as const;

export function isMadhouseSystemAdministrator(userId: string, organisationId: string) {
  return organisationId === MADHOUSE_SYSTEM_ADMIN_ORGANISATION_ID
    && MADHOUSE_SYSTEM_ADMIN_USER_IDS.includes(userId as (typeof MADHOUSE_SYSTEM_ADMIN_USER_IDS)[number]);
}

/**
 * System administration requires an explicitly identified person with an
 * active membership in the exact Madhouse organisation selected by the user.
 * A gym role alone never grants this access.
 */
export async function resolveMadhouseSystemAdministratorContext(client: SupabaseClient, user: Pick<User, "id">, organisationId?: string) {
  if (!organisationId || !isMadhouseSystemAdministrator(user.id, organisationId)) return undefined;
  const context = await resolveClubOrganisationContext(client, user.id, organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin", "gym_staff", "trainer"].includes(context.role)) return undefined;
  return context;
}
