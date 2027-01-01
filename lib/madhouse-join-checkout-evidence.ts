import type { SupabaseClient } from "@supabase/supabase-js";

/** Select the newest completed screening matching this exact application and
 * active declaration pair. Retries can legitimately create multiple records;
 * completed_at, created_at, then UUID provide a stable tie-break order. */
export function latestMadhouseJoinScreeningEvidence(
  admin: SupabaseClient,
  input: {
    organisationId: string;
    joinRequestId: string;
    userId: string;
    screeningVersionId: string;
    declarationVersionId: string;
  },
) {
  return admin.from("club_madhouse_health_screening_records")
    .select("id,user_id,screening_version_id,declaration_version_id,completed_at")
    .eq("organisation_id", input.organisationId)
    .eq("join_request_id", input.joinRequestId)
    .eq("user_id", input.userId)
    .eq("screening_version_id", input.screeningVersionId)
    .eq("declaration_version_id", input.declarationVersionId)
    .not("completed_at", "is", null)
    .order("completed_at", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
}
