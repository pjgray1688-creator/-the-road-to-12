"use server";

import { revalidatePath } from "next/cache";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { madhouseServerOrganisationId } from "@/lib/madhouse-server-tenant";
import { serverSupabase } from "@/lib/supabase-server";

export async function resolveMadhouseAccountLinkReview(input: { id: string; reason: string }) {
  const organisationId = madhouseServerOrganisationId();
  if (!organisationId || !/^[0-9a-f-]{36}$/i.test(input.id) || input.reason.trim().length < 8 || input.reason.length > 500) return { ok: false as const, error: "Enter a review note of at least eight characters." };
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised management account." };
  const context = await resolveClubOperationalContext(client, user.id, organisationId);
  if (!context || context.organisation.id !== organisationId || !(await context.repository.hasCapability(organisationId, user.id, "members.link_account"))) return { ok: false as const, error: "You do not have permission to resolve member account-link reviews." };
  const { error } = await client.rpc("club_resolve_madhouse_member_link_review", { p_organisation_id: organisationId, p_request_id: input.id, p_reason: input.reason.trim() });
  if (error) return { ok: false as const, error: error.code === "42501" ? "You do not have permission to resolve this request." : "The review could not be closed. Refresh the page and try again." };
  revalidatePath("/club/members/activation");
  return { ok: true as const };
}
