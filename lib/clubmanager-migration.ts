import { parseCsvRecords } from "./club-csv";

export type ClubManagerLocalFile = { name: string; contents: string };
export type ClubManagerSourceSummary = {
  source: string; type: "active_index" | "arrangements" | "schedules" | "payment_methods" | "backup" | "payment_history" | "future_payments" | "unknown";
  venue: "Rotherham" | "Carlton" | "unknown"; branchId: string | null; rows: number; sha256: string;
  extractedAt: string | null; complete: boolean | null; errors: number;
};
export type ClubManagerMigrationPreview = {
  sources: ClubManagerSourceSummary[];
  summary: {
    memberRows: number; distinctLegacyIdentities: number; rotherhamRows: number; carltonRows: number;
    activeIndexRows: number; operatorConfirmedActiveFilterRows: number | null; outsideActiveRows: number | null; activeFilterIdentityCoverageGap: number | null; activeInstructionsOutsideFilter: number; activeInstructionsFilterStatusUnknown: number; backupRows: number;
    scheduleRows: number; activeInstructions: number; cancelledOrEndedInstructions: number;
    paymentMethodRows: number; feeCapableMethods: number; usableClaimedMethods: number;
    historicalPaymentEvidenceRows: number; historicalRowsWithReference: number; futurePaymentRows: number; futureRowsWithReference: number;
    uniqueHistoricalSourceReferences: number; uniqueFutureSourceReferences: number;
    zeroValueInstructions: number; scheduleDateDisagreements: number; membersWithMultipleActiveInstructions: number;
    activeInstructionsForExpiredMemberships: number;
    activeInstructionsForCancelledMemberships: number; activeInstructionsWithUnmappedMembershipState: number;
    membersWithMultipleFeeMethods: number; membersWithBothProviders: number;
    duplicateMembershipNumbers: number; duplicateSourceIdentities: number;
    missingEvidenceSources: string[]; errors: number;
  };
  membershipTypes: Array<{ label: string; count: number }>;
  structuredMemberTypes: Array<{ label: string; count: number }>;
  backupMemberTypes: Array<{ label: string; count: number }>;
  membershipStates: Array<{ label: string; count: number }>;
  scheduleStatuses: Array<{ label: string; count: number }>;
  scheduleCadences: Array<{ label: string; count: number }>;
  methodGateways: Array<{ label: string; count: number }>;
  methodPurposes: Array<{ label: string; count: number }>;
  exceptions: Array<{ code: string; count: number; action: string }>;
  safeReport: { generatedAt: string; sources: ClubManagerSourceSummary[]; summary: ClubManagerMigrationPreview["summary"]; membershipTypes: ClubManagerMigrationPreview["membershipTypes"]; structuredMemberTypes: ClubManagerMigrationPreview["structuredMemberTypes"]; backupMemberTypes: ClubManagerMigrationPreview["backupMemberTypes"]; membershipStates: ClubManagerMigrationPreview["membershipStates"]; scheduleStatuses: ClubManagerMigrationPreview["scheduleStatuses"]; scheduleCadences: ClubManagerMigrationPreview["scheduleCadences"]; methodGateways: ClubManagerMigrationPreview["methodGateways"]; methodPurposes: ClubManagerMigrationPreview["methodPurposes"]; exceptions: ClubManagerMigrationPreview["exceptions"] };
};

const BRANCH = { Rotherham: "29650", Carlton: "42925" } as const;
const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))).map(byte => byte.toString(16).padStart(2, "0")).join("");
const normalized = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("en-GB");
const countLabels = (counts: Map<string, number>) => [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => a.label.localeCompare(b.label));
const safeLabel = (value: string) => value.replace(/<\/(div|p|li|br|span|section|article)[^>]*>/gi, " · ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/[\u0000-\u001f]/g, " ").replace(/\s*·\s*(?:·\s*)+/g, " · ").replace(/\s+/g, " ").trim().replace(/^·\s*|\s*·$/g, "").slice(0, 100) || "Not recorded";

function sourceType(name: string): ClubManagerSourceSummary["type"] {
  const file = normalized(name).replace(/[^a-z0-9]/g, "");
  if (file.includes("activememberindex")) return "active_index";
  if (file.includes("remainingmemberarrangements")) return "arrangements";
  if (file.includes("recurringpaymentschedules")) return "schedules";
  if (file.includes("paymentmethods") && file.endsWith("json")) return "payment_methods";
  if (file.startsWith("backup")) return "backup";
  if (file.includes("paymentmethods") && /2026(12|06).*2027(01|1)/.test(file)) return "future_payments";
  if (file.includes("paymentmethods") && file.endsWith("csv")) return "payment_history";
  return "unknown";
}

function venueFrom(name: string, rowCount = 0): ClubManagerSourceSummary["venue"] {
  const file = normalized(name);
  if (file.includes("rotherham")) return "Rotherham";
  if (file.includes("carlton")) return "Carlton";
  // The supplied original backups are named only Backup.csv. Their independently
  // parsed row counts uniquely distinguish the two expected complete exports.
  if (file.startsWith("backup") && rowCount === 509) return "Rotherham";
  if (file.startsWith("backup") && rowCount === 204) return "Carlton";
  return "unknown";
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function legacyDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : "";
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!match) return "";
  const day = Number(match[1]), month = Number(match[2]), year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : "";
}

/** Strict, read-only parser for the currently supplied Club Manager JSON/CSV exports.
 * It deliberately returns aggregate evidence only; source identities and payment
 * references never leave this function.
 */
export async function previewClubManagerMigration(files: ClubManagerLocalFile[], generatedAt = new Date().toISOString(), operatorConfirmedActiveCounts?: { Rotherham: number; Carlton: number }): Promise<ClubManagerMigrationPreview> {
  const sources: ClubManagerSourceSummary[] = [];
  const identities = new Map<string, { venue: string; memberType: string; state: string; membershipNumber: string }>();
  const memberNumbers = new Map<string, Set<string>>();
  const typeCounts = new Map<string, number>();
  const structuredMemberTypeCounts = new Map<string, number>();
  const identityProductLabels = new Map<string, Set<string>>();
  const identityMemberTypes = new Map<string, Set<string>>();
  const backupMemberTypeCounts = new Map<string, number>();
  const stateCounts = new Map<string, number>();
  const scheduleStatusCounts = new Map<string, number>();
  const scheduleCadenceCounts = new Map<string, number>();
  const methodGatewayCounts = new Map<string, number>();
  const methodPurposeCounts = new Map<string, number>();
  const activeFilterIdentities = new Set<string>();
  const activeInstructionByIdentity = new Map<string, number>();
  const feeMethodsByIdentity = new Map<string, Array<{ gateway: string; usable: boolean }>>();
  const membershipFacts = new Map<string, { expiry: string; state: string }>();
  const historicalReferences = new Set<string>(); const futureReferences = new Set<string>();
  const sourceSeen = new Set<string>();
  let scheduleRows = 0, activeInstructions = 0, endedInstructions = 0;
  let paymentMethodRows = 0, feeCapableMethods = 0, usableClaimedMethods = 0;
  let historicalPaymentEvidenceRows = 0, historicalRowsWithReference = 0, futurePaymentRows = 0, futureRowsWithReference = 0, backupRows = 0, activeIndexRows = 0;
  let zeroValueInstructions = 0, scheduleDateDisagreements = 0;
  let errors = 0;

  for (const file of files) {
    const kind = sourceType(file.name);
    const key = normalized(file.name);
    if (!file.name || sourceSeen.has(key) || file.contents.length > 8_000_000) {
      errors += 1;
      sources.push({ source: safeLabel(file.name), type: kind, venue: "unknown", branchId: null, rows: 0, sha256: await hash(file.contents), extractedAt: null, complete: null, errors: 1 });
      continue;
    }
    sourceSeen.add(key);
    let venue: ClubManagerSourceSummary["venue"] = venueFrom(file.name);
    let rows = 0, sourceErrors = 0, extractedAt: string | null = null, complete: boolean | null = null, branchId: string | null = null;
    const acceptMember = (row: Record<string, unknown>, expectedVenue: string): boolean => {
      const memberId = text(row.MemberId), rowBranch = text(row.BranchId), memberVenue = expectedVenue || venue;
      if (!memberId || !rowBranch || ![BRANCH.Rotherham, BRANCH.Carlton].includes(rowBranch as never) || (memberVenue !== "unknown" && rowBranch !== BRANCH[memberVenue as keyof typeof BRANCH])) { sourceErrors += 1; return false; }
      const actualVenue = rowBranch === BRANCH.Rotherham ? "Rotherham" : "Carlton";
      if (venue === "unknown") venue = actualVenue;
      const membershipNumber = text(row.MembershipNumber);
      const identity = `${rowBranch}:${memberId}`;
      // Only the actual Active index establishes identity-level filter membership.
      // Rotherham's 120-row count was operator-confirmed, but its standalone
      // identity index is absent; recurrence exports must not stand in for it.
      if (kind === "active_index") activeFilterIdentities.add(identity);
      const productLabel = safeLabel(text(row.MembershipType));
      if (productLabel !== "Not recorded") { const labels = identityProductLabels.get(identity) ?? new Set<string>(); labels.add(productLabel); identityProductLabels.set(identity, labels); }
      const memberTypeLabel = safeLabel(text(row.MemberType));
      if (memberTypeLabel !== "Not recorded") { const labels = identityMemberTypes.get(identity) ?? new Set<string>(); labels.add(memberTypeLabel); identityMemberTypes.set(identity, labels); }
      const priorFacts = membershipFacts.get(identity) ?? { expiry: "", state: "" };
      membershipFacts.set(identity, { expiry: text(row.Expires) || text(row.ContractEndDate) || priorFacts.expiry, state: text(row.MembershipState) || priorFacts.state });
      const prior = identities.get(identity);
      // Identical source identity in an index plus an arrangements export is one
      // person; inconsistent branch identity is always retained as a conflict.
      if (prior && prior.venue !== actualVenue) sourceErrors += 1;
      else if (!prior) {
        identities.set(identity, { venue: actualVenue, memberType: safeLabel(text(row.MemberType)), state: safeLabel(text(row.MembershipState)), membershipNumber });
        stateCounts.set(safeLabel(text(row.MembershipState)), (stateCounts.get(safeLabel(text(row.MembershipState))) ?? 0) + 1);
        const numbers = memberNumbers.get(actualVenue) ?? new Set<string>(); if (membershipNumber) numbers.add(`${membershipNumber}:${identity}`); memberNumbers.set(actualVenue, numbers);
      }
      return true;
    };
    try {
      if (file.name.toLocaleLowerCase("en-GB").endsWith(".json")) {
        const parsedJson: unknown = JSON.parse(file.contents);
        const root = object(parsedJson);
        if (kind !== "active_index" && (!root || !Array.isArray(root.members))) throw new Error("invalid root");
        const members = kind === "active_index" ? parsedJson as unknown[] : root!.members as unknown[];
        if (!Array.isArray(members) || !members.every(item => object(item))) throw new Error("invalid member rows");
        if (kind !== "active_index") {
          const metadata = root!;
          const declaredVenue = text(metadata.venue);
          const declaredBranch = text(metadata.branchId);
          if (!(["Rotherham", "Carlton"].includes(declaredVenue)) || declaredBranch !== BRANCH[declaredVenue as keyof typeof BRANCH] || venue !== "unknown" && venue !== declaredVenue) throw new Error("venue or branch mismatch");
          venue = declaredVenue as "Rotherham" | "Carlton"; branchId = declaredBranch;
          extractedAt = text(metadata.extractedAt) || null; complete = metadata.completed === true;
          if (!extractedAt || !Number.isFinite(Date.parse(extractedAt)) || metadata.completed !== true || !Array.isArray(metadata.errors) || metadata.errors.length) sourceErrors += 1;
        }
        for (const item of members) {
          const row = item as Record<string, unknown>; rows += 1; acceptMember(row, venue);
          if (kind === "schedules" || kind === "arrangements") {
            const schedules = Array.isArray(row.schedules) ? row.schedules : [];
            if (!Array.isArray(row.schedules)) sourceErrors += 1;
            for (const value of schedules) {
              const schedule = object(value);
              if (!schedule || !text(schedule.PaymentRecurrenceId) || !text(schedule.MemberId) || !text(schedule.BranchId) || text(schedule.MemberId) !== text(row.MemberId) || text(schedule.BranchId) !== text(row.BranchId)) { sourceErrors += 1; continue; }
              const required = ["CheckDate", "NextDate", "EndDate", "Amount", "Recurrence", "RecurrenceValue", "RecurrenceStatus", "Deleted", "Disabled", "ScheduledAfterEnd", "ChargePerLicense", "LastDayOfMonth", "EnrolmentId", "MembershipStartDate", "MembershipEndDate", "MembershipTypeName"];
              if (required.some(field => !(field in schedule))) sourceErrors += 1;
              scheduleRows += 1;
              const state = normalized(text(schedule.RecurrenceStatus));
              if (state === "active") activeInstructions += 1; else endedInstructions += 1;
              if (state === "active") { const identity = `${text(row.BranchId)}:${text(row.MemberId)}`; activeInstructionByIdentity.set(identity, (activeInstructionByIdentity.get(identity) ?? 0) + 1); }
              const sourceAmount = Number(text(schedule.Amount).replace(/^£\s*/, "").replace(/,/g, ""));
              if (Number.isFinite(sourceAmount) && sourceAmount === 0) zeroValueInstructions += 1;
              if (text(schedule.CheckDate) && text(schedule.NextDate) && text(schedule.CheckDate) !== text(schedule.NextDate)) scheduleDateDisagreements += 1;
              const statusLabel = safeLabel(text(schedule.RecurrenceStatus)); scheduleStatusCounts.set(statusLabel, (scheduleStatusCounts.get(statusLabel) ?? 0) + 1);
              const cadence = safeLabel(text(schedule.RecurrenceName) || text(schedule.Recurrence)); scheduleCadenceCounts.set(cadence, (scheduleCadenceCounts.get(cadence) ?? 0) + 1);
            }
          }
          if (kind === "payment_methods" || kind === "arrangements") {
            const methods = Array.isArray(row.paymentMethods) ? row.paymentMethods : [];
            for (const value of methods) {
              const method = object(value);
              if (!method || !text(method.PaymentMethodId) || text(method.MemberId) !== text(row.MemberId) || text(method.BranchId) !== text(row.BranchId)) { sourceErrors += 1; continue; }
              paymentMethodRows += 1;
              const use = normalized(text(method.PaymentMethodUse));
              const required = ["PaymentGatewayId", "PaymentGateway", "GatewayType", "PaymentMethodUse", "IsAdhoc", "Disabled", "IsCancelled", "IsDeleted", "IsExpired", "Failures", "Created", "CanSupplyPayments", "HasReference"];
              if (required.some(field => !(field in method))) sourceErrors += 1;
              if (["fees", "fees and purchases"].includes(use)) feeCapableMethods += 1;
              const claimedUsable = method.CanSupplyPayments === true && method.Disabled !== true && method.IsCancelled !== true && method.IsDeleted !== true && method.IsExpired !== true;
              if (claimedUsable) usableClaimedMethods += 1;
              if (["fees", "fees and purchases"].includes(use)) {
                const identity = `${text(row.BranchId)}:${text(row.MemberId)}`;
                feeMethodsByIdentity.set(identity, [...(feeMethodsByIdentity.get(identity) ?? []), { gateway: safeLabel(text(method.PaymentGateway)), usable: claimedUsable }]);
              }
              const gateway = safeLabel(text(method.PaymentGateway)); methodGatewayCounts.set(gateway, (methodGatewayCounts.get(gateway) ?? 0) + 1);
              const purpose = safeLabel(text(method.PaymentMethodUse)); methodPurposeCounts.set(purpose, (methodPurposeCounts.get(purpose) ?? 0) + 1);
            }
          }
        }
      } else if (file.name.toLocaleLowerCase("en-GB").endsWith(".csv")) {
        const parsed = parseCsvRecords(file.contents, true); rows = parsed.length;
        if (kind === "backup") {
          backupRows += rows; if (venue === "unknown") venue = venueFrom(file.name, rows);
          const required = ["membertype", "forenames", "surname", "membershipnumber", "emailaddress", "joineddate"];
          const headers = new Set(parsed.length ? Object.keys(parsed[0]).map(header => header.replace(/[^a-z0-9]/g, "")) : []);
          if (required.some(header => !headers.has(header))) sourceErrors += 1;
          for (const row of parsed) {
            const memberType = safeLabel(text(row.membertype));
            backupMemberTypeCounts.set(memberType, (backupMemberTypeCounts.get(memberType) ?? 0) + 1);
          }
        }
        else if (kind === "payment_history" || kind === "future_payments") {
          const required = ["payment reference", "membership number", "payment method", "due date", "amount"];
          const columns = new Set(parsed.length ? Object.keys(parsed[0]) : []);
          if (required.some(header => !columns.has(header))) sourceErrors += 1;
          const refs = new Set<string>();
          for (const row of parsed) {
            const reference = text(row["payment reference"]);
            if (reference) refs.add(reference);
            if (kind === "future_payments") { futurePaymentRows += 1; if (reference) { futureRowsWithReference += 1; futureReferences.add(reference); } }
            else { historicalPaymentEvidenceRows += 1; if (reference) { historicalRowsWithReference += 1; historicalReferences.add(reference); } }
          }
        } else sourceErrors += 1;
      } else throw new Error("unsupported format");
    } catch {
      sourceErrors += 1;
    }
    errors += sourceErrors;
    sources.push({ source: safeLabel(file.name), type: kind, venue, branchId: branchId ?? (venue === "unknown" ? null : BRANCH[venue]), rows, sha256: await hash(file.contents), extractedAt, complete, errors: sourceErrors });
  }

  activeIndexRows = activeFilterIdentities.size;
  const idsByMemberNumber = new Map<string, Set<string>>();
  for (const [identity, data] of identities) if (data.membershipNumber) {
    const key = `${data.venue}:${normalized(data.membershipNumber)}`;
    const ids = idsByMemberNumber.get(key) ?? new Set<string>(); ids.add(identity); idsByMemberNumber.set(key, ids);
  }
  const duplicateMembershipNumbers = [...idsByMemberNumber.values()].filter(ids => ids.size > 1).reduce((sum, ids) => sum + ids.size, 0);
  for (const labels of identityProductLabels.values()) for (const label of labels) typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1);
  for (const labels of identityMemberTypes.values()) for (const label of labels) structuredMemberTypeCounts.set(label, (structuredMemberTypeCounts.get(label) ?? 0) + 1);
  const conflictingProductLabelIdentities = [...identityProductLabels.values()].filter(labels => labels.size > 1).length;
  const activeSchedules = [...activeInstructionByIdentity];
  const membersWithMultipleActiveInstructions = activeSchedules.filter(([, count]) => count > 1).length;
  const carltonFilterIndexPresent = sources.some(source => source.type === "active_index" && source.venue === "Carlton" && source.errors === 0);
  const activeInstructionsOutsideFilter = carltonFilterIndexPresent ? activeSchedules.filter(([identity]) => identity.startsWith(`${BRANCH.Carlton}:`) && !activeFilterIdentities.has(identity)).length : 0;
  const activeInstructionsFilterStatusUnknown = activeSchedules.filter(([identity]) => identity.startsWith(`${BRANCH.Rotherham}:`) || identity.startsWith(`${BRANCH.Carlton}:`) && !carltonFilterIndexPresent).length;
  const parseExpiry = legacyDate;
  const asOf = generatedAt.slice(0, 10);
  const activeInstructionsForExpiredMemberships = activeSchedules.filter(([identity]) => { const expiry = parseExpiry(membershipFacts.get(identity)?.expiry ?? ""); return Boolean(expiry && expiry < asOf); }).length;
  const activeInstructionsForCancelledMemberships = activeSchedules.filter(([identity]) => /^(cancelled|canceled|terminated|expired|inactive)$/i.test(membershipFacts.get(identity)?.state ?? "")).length;
  const activeInstructionsWithUnmappedMembershipState = activeSchedules.filter(([identity]) => /^\d+$/.test(membershipFacts.get(identity)?.state ?? "")).length;
  const feeMethodGroups = [...feeMethodsByIdentity.values()];
  const membersWithMultipleFeeMethods = feeMethodGroups.filter(methods => methods.filter(method => method.usable).length > 1).length;
  const membersWithBothProviders = feeMethodGroups.filter(methods => new Set(methods.filter(method => method.usable).map(method => method.gateway)).size > 1).length;
  const rotherhamIdentityCount = [...identities.values()].filter(row => row.venue === "Rotherham").length;
  const carltonIdentityCount = [...identities.values()].filter(row => row.venue === "Carlton").length;
  const populationComplete = rotherhamIdentityCount === 509 && carltonIdentityCount === 204;
  const operatorConfirmedActiveFilterRows = operatorConfirmedActiveCounts ? operatorConfirmedActiveCounts.Rotherham + operatorConfirmedActiveCounts.Carlton : null;
  const outsideActiveRows = populationComplete && operatorConfirmedActiveFilterRows !== null ? Math.max(0, identities.size - operatorConfirmedActiveFilterRows) : null;
  const rotherhamActiveIdentityRows = [...activeFilterIdentities].filter(identity => identity.startsWith(`${BRANCH.Rotherham}:`)).length;
  const activeFilterIdentityCoverageGap = populationComplete && operatorConfirmedActiveCounts ? Math.max(0, operatorConfirmedActiveCounts.Rotherham - rotherhamActiveIdentityRows) : null;
  const counts = { memberRows: identities.size, distinctLegacyIdentities: identities.size, rotherhamRows: rotherhamIdentityCount, carltonRows: carltonIdentityCount, activeIndexRows, operatorConfirmedActiveFilterRows, outsideActiveRows, activeFilterIdentityCoverageGap, activeInstructionsOutsideFilter, activeInstructionsFilterStatusUnknown, backupRows, scheduleRows, activeInstructions, cancelledOrEndedInstructions: endedInstructions, paymentMethodRows, feeCapableMethods, usableClaimedMethods, historicalPaymentEvidenceRows, historicalRowsWithReference, futurePaymentRows, futureRowsWithReference, uniqueHistoricalSourceReferences: historicalReferences.size, uniqueFutureSourceReferences: futureReferences.size, zeroValueInstructions, scheduleDateDisagreements, membersWithMultipleActiveInstructions, activeInstructionsForExpiredMemberships, activeInstructionsForCancelledMemberships, activeInstructionsWithUnmappedMembershipState, membersWithMultipleFeeMethods, membersWithBothProviders, duplicateMembershipNumbers, duplicateSourceIdentities: 0, missingEvidenceSources: [] as string[], errors };
  const sourceNames = sources.map(source => normalized(source.source));
  const required = ["Backup (1).csv", "Backup.csv", "Carlton-Active-Member-Index.json", "Carlton-Recurring-Payment-Schedules.json", "Rotherham-Recurring-Payment-Schedules.json", "Carlton-Payment-Methods.json", "Rotherham-Payment-Methods.json", "Carlton-Remaining-Member-Arrangements.json", "Rotherham-Remaining-Member-Arrangements.json"];
  counts.missingEvidenceSources = required.filter(name => !sourceNames.includes(normalized(name)));
  for (const [name, present] of [
    ["Dedicated cash payer list", sourceNames.some(item => /cash|manualpayer/.test(item))],
    ["Annual/prepaid membership list", sourceNames.some(item => /annual|prepaid|fixedterm/.test(item))],
    ["Lifetime/Golden Ticket evidence list", sourceNames.some(item => /lifetime|goldenticket/.test(item))],
    ["Complimentary/staff entitlement list", sourceNames.some(item => /complimentary|staffmembership|staffentitlement/.test(item))],
    ["Household/special arrangement list", sourceNames.some(item => /household|family|couples|specialarrangement/.test(item))],
  ] as Array<[string, boolean]>) if (!present) counts.missingEvidenceSources.push(name);
  const exceptions = [
    { code: "SOURCE_SCHEMA_OR_PROVENANCE", count: errors, action: "Correct malformed rows, branch provenance, or incomplete extraction metadata before staging." },
    { code: "DUPLICATE_MEMBERSHIP_NUMBER", count: duplicateMembershipNumbers, action: "Keep MemberId and BranchId as identity; resolve each repeated membership number manually." },
    { code: "CONFLICTING_MEMBERSHIP_PRODUCT_LABELS", count: conflictingProductLabelIdentities, action: "Review differing membership product labels across source extracts; do not select a product or entitlement automatically." },
    { code: "ACTIVE_INDEX_COVERAGE_GAP", count: counts.activeFilterIdentityCoverageGap ?? 0, action: "Rotherham's Active-filter member identities are not present in the supplied standalone index. The operator-confirmed 120-row count is preserved separately; supply the index before identity-level reconciliation." },
    { code: "RECURRING_INSTRUCTION_REVIEW", count: activeInstructions, action: "An Active legacy instruction is evidence only. Reconcile generated obligations, provider authority, membership status and cutoff before any separate approval." },
    { code: "MULTIPLE_ACTIVE_INSTRUCTIONS", count: membersWithMultipleActiveInstructions, action: "Select no instruction automatically; reconcile source history, existing R12 obligations and the external scheduler." },
    { code: "ACTIVE_INSTRUCTION_OUTSIDE_FILTER", count: activeInstructionsOutsideFilter, action: "Review recurrence separately from live Active membership state; do not infer collection eligibility." },
    { code: "ACTIVE_INSTRUCTION_FILTER_STATUS_UNKNOWN", count: activeInstructionsFilterStatusUnknown, action: "Rotherham's live Active-filter identities are unavailable in the source files; do not infer filter membership from schedules, methods or state codes." },
    { code: "EXPIRED_MEMBERSHIP_WITH_ACTIVE_INSTRUCTION", count: activeInstructionsForExpiredMemberships, action: "Confirm genuine paid-through coverage and stop/cutoff evidence before any separate billing decision." },
    { code: "CANCELLED_MEMBERSHIP_WITH_ACTIVE_INSTRUCTION", count: activeInstructionsForCancelledMemberships, action: "Resolve cancellation evidence against the external scheduler before any billing handover." },
    { code: "UNMAPPED_MEMBERSHIP_STATE_WITH_ACTIVE_INSTRUCTION", count: activeInstructionsWithUnmappedMembershipState, action: "The source uses numeric membership-state codes; obtain the Club Manager code legend before deciding whether these memberships are active, cancelled or expired." },
    { code: "MULTIPLE_FEE_METHODS", count: membersWithMultipleFeeMethods, action: "Do not choose a method automatically; verify exact provider customer, mandate/card authority and account ownership." },
    { code: "STRIPE_AND_GOCARDLESS_FEE_METHODS", count: membersWithBothProviders, action: "Resolve the current collection owner and overlapping attempts before creating any replacement arrangement." },
    { code: "ZERO_VALUE_INSTRUCTION", count: zeroValueInstructions, action: "Do not materialize zero-value schedules; verify whether each record is a cancellation or data error." },
    { code: "CHECKDATE_NEXTDATE_DIFFERENCE", count: scheduleDateDisagreements, action: "Preserve both source dates and reconcile with provider notices, generated obligations and pending payments." },
    { code: "FUTURE_PAYMENT_OVERLAP_REVIEW", count: futurePaymentRows, action: "Compare these overlapping exports with existing R12 obligations and provider events; do not create charges or import as revenue." },
    { code: "FEE_METHOD_AUTHORITY_UNVERIFIED", count: usableClaimedMethods, action: "A Club Manager method flag does not prove current provider authority or merchant-account ownership." },
    { code: "HISTORICAL_PAYMENTS_EVIDENCE_ONLY", count: historicalPaymentEvidenceRows, action: "Match exact provider references to existing R12 ledger evidence; never import these rows as new revenue." },
    { code: "MISSING_ARRANGEMENT_LISTS", count: counts.missingEvidenceSources.length, action: "Load the missing named evidence files before claiming full source coverage." },
  ];
  const sourceSummary = sources.map(({ source, type, venue, branchId, rows, sha256, extractedAt, complete, errors: sourceErrors }) => ({ source, type, venue, branchId, rows, sha256, extractedAt, complete, errors: sourceErrors }));
  const result = { sources: sourceSummary, summary: counts, membershipTypes: countLabels(typeCounts), structuredMemberTypes: countLabels(structuredMemberTypeCounts), backupMemberTypes: countLabels(backupMemberTypeCounts), membershipStates: countLabels(stateCounts), scheduleStatuses: countLabels(scheduleStatusCounts), scheduleCadences: countLabels(scheduleCadenceCounts), methodGateways: countLabels(methodGatewayCounts), methodPurposes: countLabels(methodPurposeCounts), exceptions, safeReport: { generatedAt, sources: sourceSummary, summary: counts, membershipTypes: countLabels(typeCounts), structuredMemberTypes: countLabels(structuredMemberTypeCounts), backupMemberTypes: countLabels(backupMemberTypeCounts), membershipStates: countLabels(stateCounts), scheduleStatuses: countLabels(scheduleStatusCounts), scheduleCadences: countLabels(scheduleCadenceCounts), methodGateways: countLabels(methodGatewayCounts), methodPurposes: countLabels(methodPurposeCounts), exceptions } };
  return result;
}
