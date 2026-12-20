import { serverSupabase } from "@/lib/supabase-server";
import { privateJson } from "@/lib/private-response";

/** Minimal member-safe context for lightweight Today surfaces. */
export async function GET(request: Request) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return privateJson({ organisations: [] }, { status: 401 });
  const { data, error } = await client.rpc("club_list_my_memberships");
  if (error || !Array.isArray(data)) return privateJson({ organisations: [] });
  const organisations = data.flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const organisation = (value as { organisation?: unknown }).organisation;
    if (!organisation || typeof organisation !== "object") return [];
    const record = organisation as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.name !== "string") return [];
    return [{ id: record.id, name: record.name, slug: typeof record.slug === "string" ? record.slug : undefined }];
  }).filter((item, index, all) => all.findIndex(candidate => candidate.id === item.id) === index);
  const madhouse = organisations.find(item => item.slug === "madhouse-gym");
  let homeGym: { organisationId: string; currentLocationId?: string; locations: Array<{ id: string; name: string }> } | undefined;
  if (madhouse && new URL(request.url).searchParams.get("includeHomeGym") === "1") {
    const [profileResult, locationResult] = await Promise.all([
      client.rpc("club_get_member_operational_profile", { p_organisation_id: madhouse.id, p_user_id: user.id }),
      client.rpc("club_list_join_locations", { p_organisation_id: madhouse.id }),
    ]);
    const profile = profileResult.data && typeof profileResult.data === "object" ? profileResult.data as Record<string, unknown> : {};
    const home = profile.home_location && typeof profile.home_location === "object" ? profile.home_location as Record<string, unknown> : {};
    const locations = Array.isArray(locationResult.data) ? locationResult.data.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const row = value as Record<string, unknown>;
      return typeof row.id === "string" && typeof row.name === "string" ? [{ id: row.id, name: row.name }] : [];
    }) : [];
    if (!profileResult.error && !locationResult.error && locations.length) {
      homeGym = { organisationId: madhouse.id, currentLocationId: typeof home.id === "string" ? home.id : undefined, locations };
    }
  }
  return privateJson({ organisations, homeGym });
}
