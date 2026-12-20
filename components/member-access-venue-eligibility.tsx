import { serverSupabase } from "@/lib/supabase-server";
import { Surface } from "@/components/ui";

type LocationAccessStatus = { locationName: string; membershipEligible: boolean; doorAccessState: "disabled" | "checkin_only" | "device_not_registered" | "device_registered" };
type RestrictedAccess = { locationName: string; reason: string; nextStep: string };

function restriction(location: LocationAccessStatus): RestrictedAccess | undefined {
  if (!location.membershipEligible) return { locationName: location.locationName, reason: "Your current membership does not include this venue.", nextStep: "Ask Madhouse reception to check your membership and venue entitlement." };
  if (location.doorAccessState === "disabled") return { locationName: location.locationName, reason: "Electronic door entry is disabled at this venue.", nextStep: "Use the staffed check-in process and show your QR pass." };
  if (location.doorAccessState === "checkin_only") return { locationName: location.locationName, reason: "This venue is currently check-in only; electronic door entry is not enabled.", nextStep: "Show your QR pass to staff at check-in." };
  if (location.doorAccessState === "device_not_registered") return { locationName: location.locationName, reason: "Electronic entry is not connected to a registered R12 device at this venue.", nextStep: "Show your QR pass to staff. A manager must complete venue device setup." };
  return undefined;
}

export async function MemberAccessVenueEligibility({ organisationId }: { organisationId: string }) {
  const supabase = await serverSupabase();
  const { data, error } = await supabase.rpc("club_get_my_venue_access_status", { p_organisation_id: organisationId });
  if (error || !Array.isArray(data)) return null;
  const restricted = (data as LocationAccessStatus[]).map(restriction).filter((item): item is RestrictedAccess => Boolean(item));
  if (!restricted.length) return null;
  return <Surface className="member-hub-section" aria-label="Venue entry restrictions"><h2>Venue entry information</h2>{restricted.map(item => <div key={item.locationName} style={{ display: "grid", gap: 5, paddingBlock: 10, borderBottom: "1px solid #ffffff14" }}><strong>{item.locationName}</strong><p role="status" className="muted" style={{ margin: 0 }}>{item.reason}</p><p className="muted" style={{ margin: 0 }}><strong>What to do:</strong> {item.nextStep}</p></div>)}</Surface>;
}
