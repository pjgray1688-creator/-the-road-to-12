import type { Metadata } from "next";
import { getServerUser } from "@/lib/supabase-server";
import { isClubStaffRole, listClubOrganisationContexts, resolveClubOperationalContext, toClubNavContexts } from "@/lib/club-server-context";
import { ClubIdentityControl } from "@/components/club-identity-control";
import { ClubDesktopShell, type DesktopClubLocation } from "@/components/club-desktop-shell";
import { resolveOrganisationTheme } from "@/lib/club";
import { ClubStationTimeout } from "@/components/club-station-lock";
import { cookies } from "next/headers";
import { CLUB_STATION_COOKIE, stationCookieValue, stationSessionTtlSeconds } from "@/lib/club-station";
import { headers } from "next/headers";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";
import { listLinkedInstructorIdentities } from "@/lib/club-instructor-name";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { safeLoadFailureFields } from "@/lib/club-load-state";
import "@/components/club-desktop-shell.global.css";

export async function generateMetadata(): Promise<Metadata> {
  try {
    const { client: supabase, user } = await getServerUser();
    if (hasPlayReviewerEntitlement(user)) return { title: "R12 Club · Google Play review", description: "Read-only synthetic Club demonstration.", manifest: "/club/manifest.webmanifest" };
    const context = user ? await resolveClubOperationalContext(supabase, user.id) : undefined;
    return { title: context?.organisation.name ? `R12 Club · ${context.organisation.name}` : "R12 Club", description: "Operational tools for R12 clubs.", manifest: "/club/manifest.webmanifest" };
  } catch {
    return { title: "R12 Club", description: "Operational tools for R12 clubs.", manifest: "/club/manifest.webmanifest" };
  }
}

export default async function ClubLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const { client, user } = await getServerUser();const cookieStore=await cookies();const station=stationCookieValue(cookieStore.get(CLUB_STATION_COOKIE)?.value);
  const reviewer=hasPlayReviewerEntitlement(user);
  const profile=user&&!reviewer?await client.from("profiles").select("first_name,last_name,display_name").eq("id",user.id).maybeSingle():{data:null};
  const lockRoute=(await headers()).get("x-r12-club-lock-route")==="1";
  const contexts=user&&!reviewer&&!(station&&lockRoute)?await listClubOrganisationContexts(client,user.id).catch(error=>{console.warn("[club-shell] organisation context unavailable",safeLoadFailureFields(error));return [];}):[];
  const staffContexts=contexts.filter(context=>isClubStaffRole(context.role));
  const linkedIdentities = user && staffContexts[0]
    ? await listLinkedInstructorIdentities(client, staffContexts[0].organisation.id).catch(() => [])
    : [];
  const linkedName = linkedIdentities.find(identity => identity.userId === user?.id)?.displayName?.trim();
  const profileName = [profile.data?.first_name, profile.data?.last_name].filter(Boolean).join(" ").trim();
  const firstName=reviewer?"Google Play reviewer":profile.data?.first_name||profile.data?.display_name?.trim().split(/\s+/)[0]||linkedName?.split(/\s+/)[0]||user?.user_metadata?.first_name||"Staff";
  const fullName=reviewer?"Google Play reviewer":profileName||profile.data?.display_name||linkedName||user?.user_metadata?.display_name||firstName;
  const locationsByOrganisation:Record<string,DesktopClubLocation[]>={};
  const glowZoneAccess = new Map<string, boolean>();
  await Promise.all(staffContexts.map(async context=>{
    const locations=await context.repository.listLocations(context.organisation.id).catch(error=>{console.warn("[club-shell] locations unavailable",safeLoadFailureFields(error));return [];});
    const authorised = await Promise.all(locations.filter(location=>location.active).map(async location=>{
      const result=await client.rpc("club_location_authorized",{p_organisation_id:context.organisation.id,p_location_id:location.id});
      return !result.error&&result.data===true?location.id:null;
    }));
    const permittedIds=new Set(authorised.filter((id):id is string=>Boolean(id)));
    locationsByOrganisation[context.organisation.id]=locations.map(location=>({id:location.id,name:location.name,active:location.active&&permittedIds.has(location.id)}));
    const authorisedLocationIds = new Set(permittedIds);
    const carlton=locations.find(location=>location.active&&location.name.toLocaleLowerCase("en-GB").includes("carlton"));
    if(context.organisation.slug==="madhouse-gym"&&context.navigation.services&&carlton){
      glowZoneAccess.set(context.organisation.id,authorisedLocationIds.has(carlton.id));
    }
  }));
  const navContexts=await Promise.all(toClubNavContexts(staffContexts).map(async context=>({ ...context, systemAdministrator: user ? Boolean(await resolveMadhouseSystemAdministratorContext(client,user,context.organisation.id)) : false, navigation:{...context.navigation,glowZone:glowZoneAccess.get(context.organisation.id)===true}, accent: resolveOrganisationTheme(context.organisation).primaryAccent })));
  const identity=user&&!(station&&lockRoute)?<ClubIdentityControl firstName={firstName} fullName={fullName} photoUrl={typeof user.user_metadata?.avatar_url==="string"?user.user_metadata.avatar_url:undefined}/>:null;
  const content=staffContexts.length&&!reviewer? <ClubDesktopShell contexts={navContexts} locationsByOrganisation={locationsByOrganisation} identityControl={identity}>{children}</ClubDesktopShell>:children;
  return <><div className="club-desktop-mobile-identity">{identity}</div><ClubStationTimeout enabled={Boolean(station&&user&&!lockRoute)} timeoutMinutes={stationSessionTtlSeconds()/60}/>{content}</>;
}
