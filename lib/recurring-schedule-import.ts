import { createHash } from "node:crypto";
import { parseCsvRecords } from "./club-csv";

export type RecurringScheduleRow = {
  sourceScheduleId: string;
  organisationId: string;
  venue: "Rotherham" | "Carlton";
  memberReference: string;
  payerReference: string;
  membershipReference: string;
  productReference: string;
  provider: "gocardless" | "stripe";
  merchantAccount: string;
  mandateOrPaymentMethodReference: string;
  amountMinor: number;
  currency: string;
  cadence: "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual";
  lastSuccessfulPayment: string | null;
  nextVerifiedCollection: string;
  pendingProviderPaymentReferences: string[];
  outstandingObligationReferences: string[];
  instruction: "active" | "cancelled" | "suspended" | "frozen";
  collectionAuthorityEvidence: string;
  consentEvidence: string;
  stripeMigrationOrReauthorisationEvidence: string;
  schedulingOwner: string;
};

export type ScheduleImportResult = {
  rows: Array<{ row: RecurringScheduleRow; fingerprint: string; duplicateOf: number | null; actionable: false; issues: string[]; blockingIssues: string[] }>;
  errors: string[];
  fingerprint: string;
  readyForManagerApproval: boolean;
};

function list(value: string | undefined) { return (value ?? "").split(/[;|]/).map(item => item.trim()).filter(Boolean); }

/** Parse the documented, lossless CSV schema. Amounts must be supplied as minor units. */
export function parseRecurringScheduleCsv(csv: string): RecurringScheduleRow[] {
  const records = parseCsvRecords(csv, true);
  const read = (record: Record<string, string>, ...keys: string[]) => {
    for (const key of keys) { const value = record[key.toLowerCase()]; if (value) return value.trim(); }
    return "";
  };
  return records.map(record => {
    const amountText = read(record, "amountMinor", "amount minor units");
    const provider = read(record, "provider").toLowerCase();
    const cadence = read(record, "cadence").toLowerCase();
    const instruction = read(record, "instruction", "membership instruction").toLowerCase();
    return {
      sourceScheduleId: read(record, "sourceScheduleId", "source schedule id"),
      organisationId: read(record, "organisationId", "organisation id"),
      venue: (read(record, "venue").toLowerCase() === "rotherham" ? "Rotherham" : read(record, "venue").toLowerCase() === "carlton" ? "Carlton" : "") as RecurringScheduleRow["venue"],
      memberReference: read(record, "memberReference", "member reference"),
      payerReference: read(record, "payerReference", "payer reference"),
      membershipReference: read(record, "membershipReference", "membership reference"),
      productReference: read(record, "productReference", "product reference"),
      provider: provider as RecurringScheduleRow["provider"],
      merchantAccount: read(record, "merchantAccount", "merchant account"),
      mandateOrPaymentMethodReference: read(record, "mandateOrPaymentMethodReference", "mandate or payment method reference"),
      amountMinor: /^\d+$/.test(amountText) ? Number(amountText) : Number.NaN,
      currency: read(record, "currency").toUpperCase(),
      cadence: cadence as RecurringScheduleRow["cadence"],
      lastSuccessfulPayment: read(record, "lastSuccessfulPayment", "last successful payment") || null,
      nextVerifiedCollection: read(record, "nextVerifiedCollection", "next verified collection"),
      pendingProviderPaymentReferences: list(read(record, "pendingProviderPaymentReferences", "pending provider payment references")),
      outstandingObligationReferences: list(read(record, "outstandingObligationReferences", "outstanding obligation references")),
      instruction: instruction as RecurringScheduleRow["instruction"],
      collectionAuthorityEvidence: read(record, "collectionAuthorityEvidence", "collection authority evidence"),
      consentEvidence: read(record, "consentEvidence", "consent evidence"),
      stripeMigrationOrReauthorisationEvidence: read(record, "stripeMigrationOrReauthorisationEvidence", "stripe migration or reauthorisation evidence"),
      schedulingOwner: read(record, "schedulingOwner", "scheduling owner"),
    };
  });
}

const isoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const fields: Array<keyof RecurringScheduleRow> = [
  "sourceScheduleId", "organisationId", "venue", "memberReference", "payerReference", "membershipReference", "productReference",
  "provider", "merchantAccount", "mandateOrPaymentMethodReference", "amountMinor", "currency", "cadence", "lastSuccessfulPayment",
  "nextVerifiedCollection", "pendingProviderPaymentReferences", "outstandingObligationReferences", "instruction", "collectionAuthorityEvidence",
  "consentEvidence", "stripeMigrationOrReauthorisationEvidence", "schedulingOwner",
];

function rowFingerprint(row: RecurringScheduleRow) {
  return hash(JSON.stringify(fields.map(field => row[field])));
}

/** Validate an authoritative export without creating billing arrangements or obligations. */
export function previewRecurringScheduleImport(organisationId: string, rows: RecurringScheduleRow[], asOfDate = new Date().toISOString().slice(0, 10)): ScheduleImportResult {
  const errors: string[] = [];
  if (!organisationId.trim()) errors.push("An organisation is required.");
  if (!rows.length) errors.push("The schedule export contains no rows.");
  const seen = new Map<string, number>();
  const seenScheduleIds = new Map<string, number>();
  const preview = rows.map((row, index) => {
    const issues: string[] = [];
    const exclusions: string[] = [];
    const textFields: Array<keyof RecurringScheduleRow> = ["sourceScheduleId", "memberReference", "payerReference", "membershipReference", "productReference", "merchantAccount", "mandateOrPaymentMethodReference", "collectionAuthorityEvidence", "consentEvidence", "schedulingOwner"];
    for (const field of textFields) if (typeof row[field] !== "string" || !String(row[field]).trim()) issues.push(`Missing ${field}.`);
    if (row.organisationId !== organisationId) issues.push("Organisation does not match the selected organisation.");
    if (row.venue !== "Rotherham" && row.venue !== "Carlton") issues.push("Venue must be Rotherham or Carlton.");
    if (row.provider !== "gocardless" && row.provider !== "stripe") issues.push("Unsupported payment provider.");
    if (!Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) issues.push("Recurring amount must be a positive integer in minor units.");
    if (!/^[A-Z]{3}$/.test(row.currency)) issues.push("Currency must be a three-letter uppercase code.");
    if (!["weekly", "fortnightly", "monthly", "quarterly", "annual"].includes(row.cadence)) issues.push("Unsupported collection cadence.");
    if (row.lastSuccessfulPayment && !isoDate(row.lastSuccessfulPayment) || !isoDate(row.nextVerifiedCollection)) issues.push("Last successful payment, when present, and next verified collection must be explicit ISO dates.");
    else if (row.lastSuccessfulPayment && row.nextVerifiedCollection <= row.lastSuccessfulPayment) issues.push("Next verified collection must follow the last successful payment.");
    if (isoDate(row.nextVerifiedCollection) && row.nextVerifiedCollection <= asOfDate) issues.push("Next verified collection is not in the future; verify the current schedule and any pending payment.");
    if (["cancelled", "suspended", "frozen"].includes(row.instruction)) exclusions.push(`Collection instruction is ${row.instruction}.`);
    if (row.pendingProviderPaymentReferences.length || row.outstandingObligationReferences.length) exclusions.push("Pending provider payments or outstanding obligations require reconciliation before collection.");
    if (row.provider === "gocardless" && !row.mandateOrPaymentMethodReference.startsWith("MD")) issues.push("GoCardless requires the existing account-specific mandate reference.");
    if (row.provider === "stripe" && !row.mandateOrPaymentMethodReference.startsWith("cus_")) issues.push("Stripe requires an explicitly verified customer/payment-method reference.");
    if (row.provider === "stripe" && !row.stripeMigrationOrReauthorisationEvidence.trim()) issues.push("Stripe requires documented supported merchant migration or new member authorisation evidence.");
    const fingerprint = rowFingerprint(row);
    const scheduleKey = `${row.provider}:${row.merchantAccount}:${row.venue}:${row.sourceScheduleId}`;
    const duplicateOf = seen.get(fingerprint) ?? seenScheduleIds.get(scheduleKey) ?? null;
    if (duplicateOf !== null) issues.push(`Duplicate schedule row (first occurrence ${duplicateOf + 1}).`);
    else seen.set(fingerprint, index);
    if (!seenScheduleIds.has(scheduleKey)) seenScheduleIds.set(scheduleKey, index);
    issues.push(...exclusions);
    return { row, fingerprint, duplicateOf, actionable: false as const, issues, blockingIssues: issues.filter(issue => !exclusions.includes(issue)) };
  });
  const fingerprint = hash(preview.map(item => item.fingerprint).join("\n"));
  return { rows: preview, errors, fingerprint, readyForManagerApproval: errors.length === 0 && preview.every(item => item.blockingIssues.length === 0) };
}

export type HandoverEvidence = {
  currentSchedulingOwner: string;
  confirmedExternalCutoffAt: string | null;
  verifiedScheduleFingerprint: string | null;
  pendingProviderPaymentsReviewed: boolean;
  managerApprovalUserId: string | null;
  emergencySuspensionTested: boolean;
  firstCollectionVerified: boolean;
};

/** R12 activation remains blocked until explicit, auditable handover evidence exists. */
export function handoverReadiness(evidence: HandoverEvidence, importPreview: ScheduleImportResult) {
  const blockers: string[] = [];
  if (!evidence.currentSchedulingOwner.trim()) blockers.push("Current scheduling owner is unconfirmed.");
  if (!evidence.confirmedExternalCutoffAt || Number.isNaN(Date.parse(evidence.confirmedExternalCutoffAt))) blockers.push("Club Manager cutoff is not confirmed.");
  if (!importPreview.readyForManagerApproval || evidence.verifiedScheduleFingerprint !== importPreview.fingerprint) blockers.push("The verified schedule has not been approved in its current form.");
  if (!evidence.pendingProviderPaymentsReviewed) blockers.push("Pending provider payments have not been reconciled.");
  if (!evidence.managerApprovalUserId) blockers.push("An authorised manager has not approved the handover.");
  if (!evidence.emergencySuspensionTested) blockers.push("Emergency suspension has not been verified.");
  blockers.push("Approved schedules are not yet connected to verified billing arrangements and future payment obligations.");
  return { ready: blockers.length === 0, blockers, collectionActivationAllowed: false };
}
