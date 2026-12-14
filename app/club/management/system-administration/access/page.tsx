import { notFound, redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import Link from "next/link";
import { ClubAkuvoxDeviceAdmin } from "@/components/club-akuvox-device-admin";
import { ClubSectionNav } from "@/components/club-shell";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { serverSupabase } from "@/lib/supabase-server";

export default async function MadhouseAccessAdministrationPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn&next=%2Fclub%2Fmanagement%2Fsystem-administration%2Faccess");
  const context = await resolveMadhouseSystemAdministratorContext(client, user, (await searchParams)?.org);
  if (!context) notFound();

  const [{ data: raw }, { data: durationRaw }] = await Promise.all([
    client.rpc("club_list_rotherham_akuvox_devices", { p_organisation_id: context.organisation.id }),
    client.rpc("club_get_rotherham_door_duration_request", { p_organisation_id: context.organisation.id }),
  ]);
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const locationValue = value.location && typeof value.location === "object" ? value.location as Record<string, unknown> : null;
  const location = locationValue && typeof locationValue.id === "string" && typeof locationValue.name === "string"
    ? { id: locationValue.id, name: locationValue.name, active: locationValue.active === true, accessMode: typeof locationValue.accessMode === "string" ? locationValue.accessMode : "UNKNOWN" }
    : null;
  const devices = (Array.isArray(value.devices) ? value.devices : []).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const device = item as Record<string, unknown>;
    if (typeof device.id !== "string" || typeof device.name !== "string" || (device.status !== "active" && device.status !== "disabled") || typeof device.locationId !== "string") return [];
    return [{ id: device.id, name: device.name, status: device.status as "active" | "disabled", locationId: device.locationId, createdAt: typeof device.createdAt === "string" ? device.createdAt : "", lastSeenAt: typeof device.lastSeenAt === "string" ? device.lastSeenAt : null }];
  });
  const durationValue = durationRaw && typeof durationRaw === "object" ? durationRaw as Record<string, unknown> : null;
  const durationSetting = durationValue && typeof durationValue.requestedSeconds === "number" && durationValue.requestedSeconds >= 3 && durationValue.requestedSeconds <= 10
    ? { requestedSeconds: durationValue.requestedSeconds, saved: durationValue.saved === true, hardwareVerified: durationValue.hardwareVerified === true, hardwareVerifiedAt: typeof durationValue.hardwareVerifiedAt === "string" ? durationValue.hardwareVerifiedAt : null, hardwareReadbackSeconds: typeof durationValue.hardwareReadbackSeconds === "number" ? durationValue.hardwareReadbackSeconds : null }
    : null;
  const q = `?org=${encodeURIComponent(context.organisation.id)}`;

  const canManageHardware = context.role === "owner" || context.role === "gym_admin";
  return <AppShell className="module-page club-page"><PageHeader title="Access hardware" description="Rotherham gateway configuration and device status."/><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator/><Surface>{!canManageHardware ? <EmptyState title="Hardware changes require owner or manager access">Your System Administration access is available, but the existing access-device controls require the organisation’s owner or gym administrator role.</EmptyState> : raw && typeof raw === "object" ? <ClubAkuvoxDeviceAdmin organisationId={context.organisation.id} location={location} devices={devices} durationSetting={durationSetting}/> : <EmptyState title="Device administration unavailable">The authorised device list could not be loaded. No device was changed.</EmptyState>}</Surface><Link className="secondary" href={`/club/management/system-administration${q}`}>Back to System Administration</Link><AppNav/></AppShell>;
}
