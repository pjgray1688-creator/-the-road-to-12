"use server";

import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";

export async function saveHistoricalStripeClassification(input: {
  organisationId: string;
  providerTransactionId: string;
  category: "franchise_membership" | "products_services" | "glow_zone" | "unclassified";
  reason: string;
}) {
  if (!/^[0-9a-f-]{36}$/i.test(input.organisationId) || !/^[0-9a-f-]{36}$/i.test(input.providerTransactionId)
    || !["franchise_membership", "products_services", "glow_zone", "unclassified"].includes(input.category)
    || typeof input.reason !== "string" || input.reason.trim().length < 10 || input.reason.trim().length > 500) {
    return { ok: false as const, error: "Choose a category and enter a review note of 10–500 characters." };
  }
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { ok: false as const, error: "Sign in with an authorised Madhouse management account." };
  const context = await resolveClubOrganisationContext(client, user.id, input.organisationId);
  if (!context || context.organisation.slug !== "madhouse-gym" || !["owner", "gym_admin"].includes(context.role)) {
    return { ok: false as const, error: "Only Madhouse owners and authorised managers can review historical classifications." };
  }
  const { data, error } = await client.rpc("club_set_provider_finance_classification_override", {
    p_organisation_id: input.organisationId,
    p_provider_transaction_id: input.providerTransactionId,
    p_category: input.category,
    p_reason: input.reason.trim(),
  });
  if (error) {
    console.error("Historical provider classification update failed", { code: error.code ?? "UNKNOWN" });
    return { ok: false as const, error: error.code === "42501" ? "The database did not authorise this finance correction." : "The audited classification could not be saved. Refresh and try again." };
  }
  return { ok: true as const, data };
}
