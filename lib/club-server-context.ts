import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { clubRepository, type ClubRepository } from "./club-repository";
import type { ClubRole, Organisation, OrganisationMember } from "./club";
import type { ClubCapability } from "./club-capabilities";

const operationalRoles: ClubRole[] = ["trainer", "gym_staff", "gym_admin", "owner"];

export type ClubOrganisationContext = {
  repository: ClubRepository;
  organisation: Organisation;
  members: OrganisationMember[];
  member: OrganisationMember;
  role: ClubRole;
  hasCapability(capability: ClubCapability): Promise<boolean>;
  navigation: { members: boolean; memberMessages?: boolean; memberInvitations?: boolean; paymentSetup?: boolean; payments: boolean; management?: boolean; finance?: boolean; cashControls?: boolean; cashTill?: boolean; balanceTopUp?: boolean; collections?: boolean; classSetup?: boolean; memberships?: boolean; programmes?: boolean; memberImports?: boolean; promotions?: boolean; suppliers?: boolean; supplierOrders?: boolean; staff?: boolean; stationAdmin?: boolean; venues?: boolean; reports?: boolean; services?: boolean; workSubmit?: boolean; workReview?: boolean; dailyChecks?: boolean; classReports?: boolean; coachDiary?: boolean; induction?: boolean; doorAccess?: boolean };
  availableContexts?: Array<Pick<ClubOrganisationContext, "organisation" | "role" | "navigation">>;
};

/** Only serialisable organisation/role data may cross into client navigation. */
export function toClubNavContexts(contexts: ClubOrganisationContext[]) { return contexts.map(context => ({ organisation: context.organisation, role: context.role, navigation: context.navigation })); }

// Permission decisions are memoized only for one React server request and are
// keyed by the authenticated Supabase client plus organisation, user and grant.
const cachedClubCapability = cache((client: SupabaseClient, organisationId: string, userId: string, capability: ClubCapability) =>
  clubRepository(client).hasCapability(organisationId, userId, capability));

export function checkClubCapability(client: SupabaseClient, organisationId: string, userId: string, capability: ClubCapability) {
  return cachedClubCapability(client, organisationId, userId, capability);
}

/** Resolve only organisations where the signed-in user has an active membership. */
async function loadClubOrganisationContexts(client: SupabaseClient, userId: string) {
  const startedAt = performance.now();
  let organisationCount = 0;
  let capabilityChecks = 0;
  const repository = clubRepository(client);
  try {
    const organisations = await repository.listOrganisations();
    organisationCount = organisations.length;
    const contexts = await Promise.all(organisations.map(async (organisation): Promise<ClubOrganisationContext | undefined> => {
      const members = await repository.listMembers(organisation.id);
      const member = members.find(item => item.userId === userId && item.active);
      if (!member) return undefined;
      const isOperational = ["trainer", "gym_staff", "gym_admin", "owner"].includes(member.role);
      capabilityChecks += isOperational ? 22 : 21;
      const [canViewMembers, finance, cashControls, memberships, memberImports, promotions, suppliers, supplierOrders, supplierReceive, staff, venues, reports, services, workSubmit, workReview, classManagement, cashTaking, induction, coachDiary, memberMessages, paymentManagement, memberInvitations] = await Promise.all([
        cachedClubCapability(client, organisation.id, userId, "members.view"),
        cachedClubCapability(client, organisation.id, userId, "finance.view"),
        cachedClubCapability(client, organisation.id, userId, "cash.reconcile"),
        cachedClubCapability(client, organisation.id, userId, "memberships.manage"),
        cachedClubCapability(client, organisation.id, userId, "members.import"),
        cachedClubCapability(client, organisation.id, userId, "commerce.pricing_manage"),
        cachedClubCapability(client, organisation.id, userId, "supplier.catalogue_manage"),
        cachedClubCapability(client, organisation.id, userId, "supplier.orders_manage"),
        cachedClubCapability(client, organisation.id, userId, "supplier.receive"),
        cachedClubCapability(client, organisation.id, userId, "staff.permissions_manage"),
        cachedClubCapability(client, organisation.id, userId, "induction.manage_policy"),
        cachedClubCapability(client, organisation.id, userId, "finance.export"),
        cachedClubCapability(client, organisation.id, userId, "services.manage"),
        cachedClubCapability(client, organisation.id, userId, "staff.work_submit"),
        cachedClubCapability(client, organisation.id, userId, "staff.work_review"),
        cachedClubCapability(client, organisation.id, userId, "classes.manage"),
        cachedClubCapability(client, organisation.id, userId, "payments.record_cash"),
        cachedClubCapability(client, organisation.id, userId, "induction.perform"),
        isOperational
          ? client.rpc("coach_has_access", { p_client_user_id: null }).then(result => !result.error && result.data === true)
          : Promise.resolve(false),
        cachedClubCapability(client, organisation.id, userId, "members.communicate"),
        cachedClubCapability(client, organisation.id, userId, "payments.take"),
        cachedClubCapability(client, organisation.id, userId, "members.link_account"),
      ]);
      const classSetup = member.role === "gym_admin" || member.role === "owner";
      const classReports = classManagement && (cashTaking || cashControls);
      const navigation = { members: canViewMembers, memberMessages, memberInvitations, paymentSetup: paymentManagement, doorAccess: canViewMembers, payments: finance, finance, cashControls, cashTill: canViewMembers, balanceTopUp: cashTaking, collections: supplierReceive, classSetup, memberships, programmes: memberships, memberImports, promotions, suppliers, supplierOrders, staff, stationAdmin: staff, venues, reports, services, workSubmit, workReview, dailyChecks: workSubmit || workReview, classReports, coachDiary, induction, management: finance || cashControls || classSetup || memberships || memberImports || promotions || suppliers || staff || venues || reports || workReview };
      return { repository, organisation, members, member, role: member.role, navigation, hasCapability: (capability: ClubCapability) => cachedClubCapability(client, organisation.id, userId, capability) } satisfies ClubOrganisationContext;
    }));
    const result = contexts.filter((context): context is ClubOrganisationContext => Boolean(context));
    const durationMs = Math.round(performance.now() - startedAt);
    if (durationMs >= 500) console.warn("[club-context] slow organisation context load", { durationMs, organisationCount, memberListQueries: organisationCount, capabilityChecks, estimatedSupabaseCalls: 1 + organisationCount + capabilityChecks });
    return result;
  } catch (error) {
    const durationMs = Math.round(performance.now() - startedAt);
    if (durationMs >= 500) {
      const failure = error as { operation?: unknown; supabaseCode?: unknown; code?: unknown };
      console.warn("[club-context] organisation context load failed", { durationMs, organisationCount, memberListQueries: organisationCount, capabilityChecks, operation: typeof failure.operation === "string" ? failure.operation : "unknown", supabaseCode: typeof failure.supabaseCode === "string" ? failure.supabaseCode : undefined, failureCode: typeof failure.code === "string" ? failure.code : undefined });
    }
    throw error;
  }
}

// React cache is request scoped, so layout, metadata and page share the same
// authorisation reads during one render without retaining permissions across requests.
export const listClubOrganisationContexts = cache(loadClubOrganisationContexts);

/** An explicit organisation is required when a user belongs to more than one. */
export async function resolveClubOrganisationContext(client: SupabaseClient, userId: string, organisationId?: string) {
  const contexts = await listClubOrganisationContexts(client, userId);
  const selected = organisationId ? contexts.find(context => context.organisation.id === organisationId) : contexts.length === 1 ? contexts[0] : undefined;
  return selected ? { ...selected, availableContexts: toClubNavContexts(contexts) } : undefined;
}

export async function resolveClubOperationalContext(client: SupabaseClient, userId: string, organisationId?: string) {
  const context = await resolveClubOrganisationContext(client, userId, organisationId);
  return context && operationalRoles.includes(context.role) ? context : undefined;
}

export function isClubOperationalRole(role: ClubRole) { return operationalRoles.includes(role); }
export function isClubStaffRole(role: ClubRole) { return operationalRoles.includes(role); }
