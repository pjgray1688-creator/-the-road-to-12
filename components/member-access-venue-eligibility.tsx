import { serverSupabase } from "@/lib/supabase-server";
import { Surface } from "@/components/ui";

type LocationAccessStatus = { locationName: string; membershipEligible: boolean; doorAccessState: "disabled" | "checkin_only" | "device_not_registered" | "device_registered" };

function doorAccessLabel(state: LocationAccessStatus["doorAccessState"]) {
  return ({
    disabled: "Electronic door access disabled",
    checkin_only: "Check-in only · electronic door access not enabled",
    device_not_registered: "Door access not connected to an R12 device",
    device_registered: "R12 device registered · entry checked live",
  } as const)[state];
}

export async function MemberAccessVenueEligibility({ organisationId }: { organisationId: string }) {
  const supabase = await serverSupabase();
  const { data, error } = await supabase.rpc("club_get_my_venue_access_status", { p_organisation_id: organisationId });
  if (error || !Array.isArray(data)) return <Surface className="member-hub-section"><h2>Venue access status</h2><p role="status" className="muted">Venue access status could not be refreshed. Membership credentials and electronic door entry are separate; entry is checked live at the venue.</p></Surface>;
  const locations = data as LocationAccessStatus[];
  if (!locations.length) return null;
  return <Surface className="member-hub-section"><h2>Venue access status</h2>{locations.map((location) => <div key={location.locationName} style={{ display: "grid", gap: 6, paddingBlock: 10, borderBottom: "1px solid #ffffff14" }}><strong>{location.locationName}</strong><div className="club-detail-row"><span>Membership eligibility</span><strong>{location.membershipEligible ? "Eligible" : "Not eligible"}</strong></div><div className="club-detail-row"><span>Electronic entry</span><strong>{doorAccessLabel(location.doorAccessState)}</strong></div></div>)}<p className="muted">Membership eligibility does not activate a venue’s door system.</p></Surface>;
}
