import { createHash } from "node:crypto";

type SourceFile = { name: string; contents: string };
type StageRow = { sourceScheduleId: string; fingerprint: string; schedule: Record<string, unknown>; validationIssues: string[]; reviewExclusions: string[] };
const branchVenue = new Map([["29650", "Rotherham"], ["42925", "Carlton"]]);
const acceptedSources = new Set([
  "carlton-recurring-payment-schedules.json", "rotherham-recurring-payment-schedules.json",
  "carlton-remaining-member-arrangements.json", "rotherham-remaining-member-arrangements.json",
  "carlton-payment-methods.json", "rotherham-payment-methods.json",
]);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const cleanText = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const safeLabel = (value: string) => value.replace(/<[^>]*>/g, " ").replace(/&(?:lt|gt|amp|nbsp);/gi, " ").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
const minor = (value: unknown) => {
  const amount = cleanText(value).replace(/^£\s*/, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) return null;
  const pennies = Math.round(Number(amount) * 100);
  return Number.isSafeInteger(pennies) && pennies > 0 ? pennies : null;
};

/** Convert only validated legacy recurrence and method evidence into the existing blocked schedule review queue. */
export function prepareClubManagerScheduleEvidence(files: SourceFile[], organisationId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(organisationId) || !files.length || files.length > 20) throw new Error("Invalid import request");
  let totalBytes = 0;
  const manifest: Array<{ source: string; branchId: string; venue: string; sha256: string; extractedAt: string; rows: number }> = [];
  const methodEvidence = new Map<string, Array<Record<string, unknown>>>();
  const recurrenceRows: Array<{ source: SourceFile; branchId: string; venue: string; extractedAt: string; memberId: string; member: Record<string, unknown>; recurrence: Record<string, unknown> }> = [];
  const seenFiles = new Set<string>();
  for (const file of files) {
    totalBytes += file.contents.length;
    const sourceName = file.name.split(/[\\/]/).pop() ?? "";
    const normalizedName = sourceName.toLocaleLowerCase("en-GB");
    if (totalBytes > 12_000_000 || seenFiles.has(normalizedName) || !acceptedSources.has(normalizedName)) throw new Error("Invalid or duplicate source file");
    seenFiles.add(normalizedName);
    const root: unknown = JSON.parse(file.contents);
    if (!root || typeof root !== "object" || Array.isArray(root)) throw new Error("Invalid source schema");
    const record = root as Record<string, unknown>;
    const venue = cleanText(record.venue), branchId = cleanText(record.branchId), extractedAt = cleanText(record.extractedAt);
    if (branchVenue.get(branchId) !== venue || record.completed !== true || !Array.isArray(record.errors) || record.errors.length || !Number.isFinite(Date.parse(extractedAt)) || !Array.isArray(record.members)) throw new Error("Source provenance is incomplete or conflicting");
    const members = record.members;
    if (!members.every(member => member && typeof member === "object" && !Array.isArray(member))) throw new Error("Invalid member rows");
    let sourceRows = 0;
    for (const rawMember of members as Record<string, unknown>[]) {
      const memberId = cleanText(rawMember.MemberId);
      if (!memberId || cleanText(rawMember.BranchId) !== branchId) throw new Error("Member identity does not match the source branch");
      const identity = `${branchId}:${memberId}`;
      if (normalizedName.includes("payment-methods")) {
        const methods = Array.isArray(rawMember.paymentMethods) ? rawMember.paymentMethods : [];
        for (const raw of methods) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid payment method row");
          const method = raw as Record<string, unknown>;
          if (cleanText(method.BranchId) !== branchId || cleanText(method.MemberId) !== memberId || !cleanText(method.PaymentMethodId)) throw new Error("Payment method ownership does not match source member");
          const evidence = {
            paymentMethodId: cleanText(method.PaymentMethodId), provider: safeLabel(cleanText(method.PaymentGateway)),
            purpose: safeLabel(cleanText(method.PaymentMethodUse)), purposeValue: cleanText(method.PaymentMethodUseValue) || null,
            gatewayConfigurationId: cleanText(method.PaymentGatewayId) || null, gatewayType: safeLabel(cleanText(method.GatewayType)),
            mandateReference: cleanText(method.MandateReference) || null, hasReference: method.HasReference === true,
            isCreditCard: method.IsCreditCard === true, isAdhoc: method.IsAdhoc === true,
            cancelled: method.IsCancelled === true, cancelledSourceFlag: method.Cancelled === true, expired: method.IsExpired === true,
            disabled: method.Disabled === true, deleted: method.IsDeleted === true, deletedSourceFlag: method.Deleted === true,
            failures: Number.isSafeInteger(Number(method.Failures)) ? Number(method.Failures) : null,
            created: cleanText(method.Created) || null, sourceUsableClaim: method.CanSupplyPayments === true,
          };
          const list = methodEvidence.get(identity) ?? []; list.push(evidence); methodEvidence.set(identity, list);
        }
      } else {
        const schedules = Array.isArray(rawMember.schedules) ? rawMember.schedules : [];
        if (!Array.isArray(rawMember.schedules)) throw new Error("Schedule source is missing schedules array");
        for (const raw of schedules) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid recurrence row");
          const recurrence = raw as Record<string, unknown>;
          if (!cleanText(recurrence.PaymentRecurrenceId) || cleanText(recurrence.MemberId) !== memberId || cleanText(recurrence.BranchId) !== branchId) throw new Error("Recurrence identity does not match its member");
          const required = ["CheckDate", "NextDate", "EndDate", "Amount", "Recurrence", "RecurrenceValue", "RecurrenceStatus", "Deleted", "Disabled", "ScheduledAfterEnd", "ChargePerLicense", "LastDayOfMonth", "EnrolmentId", "MembershipStartDate", "MembershipEndDate", "MembershipTypeName"];
          if (required.some(field => !(field in recurrence))) throw new Error("Recurrence schema is incomplete");
          recurrenceRows.push({ source: file, branchId, venue, extractedAt, memberId, member: rawMember, recurrence }); sourceRows++;
        }
      }
    }
    manifest.push({ source: sourceName.slice(0, 180), branchId, venue, sha256: hash(file.contents), extractedAt, rows: sourceRows || members.length });
  }
  if (!recurrenceRows.length) throw new Error("No recurring schedule rows were supplied");
  const out: StageRow[] = [];
  const seenSchedules = new Map<string, string>();
  recurrenceRows.forEach(({ source, branchId, venue, extractedAt, memberId, member, recurrence }) => {
    const legacyId = cleanText(recurrence.PaymentRecurrenceId);
    const sourceScheduleId = `clubmanager:${branchId}:${legacyId}`;
    const identity = `${branchId}:${memberId}`;
    const identityFingerprint = hash(`${sourceScheduleId}:${JSON.stringify(recurrence)}`);
    const prior = seenSchedules.get(sourceScheduleId);
    if (prior) { if (prior !== identityFingerprint) throw new Error("Conflicting duplicate legacy recurrence IDs require source reconciliation"); return; }
    seenSchedules.set(sourceScheduleId, identityFingerprint);
    const amountMinor = minor(recurrence.Amount);
    const parsedSourceAmount = Number(cleanText(recurrence.Amount).replace(/^£\s*/, "").replace(/,/g, ""));
    const zeroValue = Number.isFinite(parsedSourceAmount) && parsedSourceAmount === 0;
    const status = safeLabel(cleanText(recurrence.RecurrenceStatus));
    const recurringName = safeLabel(cleanText(recurrence.RecurrenceName) || cleanText(recurrence.Recurrence));
    const cadence = /week/i.test(recurringName) ? "weekly" : /fortnight/i.test(recurringName) ? "fortnightly" : /quarter/i.test(recurringName) ? "quarterly" : /annual|year/i.test(recurringName) ? "annual" : /month/i.test(recurringName) ? "monthly" : "other";
    const issues = [
      "Legacy recurrence is evidence only; provider, merchant account and current authority require exact reconciliation.",
      "Match BranchId and MemberId to the existing R12 member and membership; do not match on name or membership number.",
      "Payer identity, consent, generated obligations and pending provider payments are unresolved.",
      "CheckDate and NextDate are preserved separately; neither is treated as a verified next collection date.",
      ...(zeroValue ? ["Legacy instruction has zero value and must never be materialized as a recurring collection."] : amountMinor === null ? ["Legacy amount is missing or invalid."] : []),
      ...(cadence === "other" ? ["Legacy cadence could not be mapped to a supported billing interval."] : []),
    ];
    const ended = !/^active$/i.test(status) || recurrence.Deleted === true || recurrence.Disabled === true;
    const schedule: Record<string, unknown> = {
      sourceScheduleId, organisationId, venue, memberReference: `clubmanager:${branchId}:${memberId}`, displayMemberReference: `Legacy member · ${venue}`, payerReference: "", membershipReference: "", productReference: safeLabel(cleanText(recurrence.MembershipTypeName)) || "Not recorded",
      provider: "unknown", merchantAccount: "unknown", stripeMerchantEntity: "unknown", providerCustomerReference: "", providerSubscriptionReference: "", mandateOrPaymentMethodReference: "",
      amountMinor, currency: "GBP", cadence, lastSuccessfulPayment: null, nextVerifiedCollection: "", pendingProviderPaymentReferences: [], outstandingObligationReferences: [], pendingRetryStatus: "unknown",
      providerNotificationRequirement: "unverified", providerNotificationLeadDays: null, providerNotificationEvidence: "", instruction: ended ? "cancelled" : "active",
      collectionAuthorityEvidence: "", consentEvidence: "", stripeMigrationOrReauthorisationEvidence: "", stripeAuthorityState: "unknown", schedulingOwner: "Club Manager · legacy source",
      legacyIdentity: { branchId, memberId, venue }, sourceProvenance: { source: source.name, sha256: hash(source.contents), extractedAt },
      sourceEvidence: {
        PaymentRecurrenceId: legacyId, CheckDate: cleanText(recurrence.CheckDate), NextDate: cleanText(recurrence.NextDate), EndDate: cleanText(recurrence.EndDate),
        Amount: cleanText(recurrence.Amount), Recurrence: cleanText(recurrence.Recurrence), RecurrenceValue: cleanText(recurrence.RecurrenceValue), RecurrenceStatus: status,
        Deleted: recurrence.Deleted === true, Disabled: recurrence.Disabled === true, ScheduledAfterEnd: recurrence.ScheduledAfterEnd === true,
        ChargePerLicense: recurrence.ChargePerLicense === true, LastDayOfMonth: recurrence.LastDayOfMonth === true,
        EnrolmentId: cleanText(recurrence.EnrolmentId), MembershipStartDate: cleanText(recurrence.MembershipStartDate), MembershipEndDate: cleanText(recurrence.MembershipEndDate),
        MembershipTypeName: safeLabel(cleanText(recurrence.MembershipTypeName)), MembershipType: safeLabel(cleanText(member.MembershipType)), MemberType: safeLabel(cleanText(member.MemberType)), MembershipState: safeLabel(cleanText(member.MembershipState)),
        paymentMethods: methodEvidence.get(identity) ?? [],
      },
    };
    out.push({ sourceScheduleId, fingerprint: hash(JSON.stringify(schedule)), schedule, validationIssues: issues, reviewExclusions: ended ? [`Legacy recurrence status: ${status || "unknown"}; never materialize without separate review.`] : ["Source instruction state is not current provider authority and is never auto-collected."] });
  });
  const aggregateFingerprint = hash(manifest.map(item => `${item.source}:${item.sha256}`).sort().join("\n"));
  return { rows: out, manifest, aggregateFingerprint };
}
