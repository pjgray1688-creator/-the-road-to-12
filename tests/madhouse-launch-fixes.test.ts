import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { boundedRetrySettlementDate, countDistinctMembershipSales, validateSecondCouplesApplicant, verifiedGoCardlessRetryDate } from "@/lib/madhouse-joining-safety";
import { MADHOUSE_READINESS_QUESTIONS } from "@/lib/madhouse-health-screening-content";

test("new member summary counts a shared membership once while its drill-down may list both holders", () => {
  const sales = [
    { membership_id: "couple-1", customer_id: "conor" },
    { membership_id: "couple-1", customer_id: "abi" },
    { membership_id: "single-2", customer_id: "jayden" },
    { customer_id: "no-activated-membership" },
  ];
  assert.equal(countDistinctMembershipSales(sales), 2);
});

test("second Couples applicant requires independent identity, all answers and advice acknowledgement", () => {
  const answers = Object.fromEntries(MADHOUSE_READINESS_QUESTIONS.map(question => [question.key, "no"]));
  const base = { firstName: "Abi", lastName: "Wright", email: "abi@example.test", payerEmail: "conor@example.test", phone: "07123456789", termsAccepted: true, answers, adviceAcknowledged: false };
  assert.equal(validateSecondCouplesApplicant(base), null);
  assert.match(validateSecondCouplesApplicant({ ...base, email: base.payerEmail }) ?? "", /own email/);
  assert.match(validateSecondCouplesApplicant({ ...base, answers: { ...answers, chest_discomfort: "yes" } }) ?? "", /acknowledge/);
  assert.match(validateSecondCouplesApplicant({ ...base, answers: { one: "no" } }) ?? "", /Complete every question/);
  assert.equal(validateSecondCouplesApplicant({ ...base, answers: { ...answers, chest_discomfort: "yes" }, adviceAcknowledged: true }), null);
});

test("GoCardless scheduled retry requires matching payment and mandate with active authority", () => {
  const valid = { eventRetryScheduled: true, paymentId: "PM123", currentPaymentId: "PM123", mandateId: "MD123", currentMandateId: "MD123", mandateStatus: "active", chargeDate: "2027-01-02" };
  assert.equal(verifiedGoCardlessRetryDate(valid), true);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, currentMandateId: "MDother" }), false);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, mandateStatus: "cancelled" }), false);
  assert.equal(verifiedGoCardlessRetryDate({ ...valid, chargeDate: undefined }), false);
  assert.equal(boundedRetrySettlementDate("2027-01-02"), "2027-01-07");
  assert.equal(boundedRetrySettlementDate("2027-02-31"), null);
});

test("paid Stripe and GoCardless Couple activation materializes only after the membership link is saved", () => {
  const migration = readFileSync(resolve("supabase/migrations/2027-04-18-madhouse-couples-checkout-second-holder.sql"), "utf8");
  const patchStart = migration.indexOf("do $activation_patch$");
  const patchEnd = migration.indexOf("$activation_patch$;", patchStart);
  const patch = migration.slice(patchStart, patchEnd);
  const stripe = patch.slice(patch.indexOf("club_activate_verified_stripe_join"), patch.indexOf("club_record_join_provider_event"));
  const gocardless = patch.slice(patch.indexOf("club_record_join_provider_event"));
  for (const definition of [stripe, gocardless]) {
    const activate = definition.indexOf("needle||$q$ if r.organisation_id=");
    assert.ok(activate >= 0);
    assert.ok(definition.indexOf("product.name='Couples Membership'", activate) > activate);
    assert.ok(definition.indexOf("perform public.club_madhouse_materialize_join_coparticipant(r.id,m.id)", activate) > activate);
    assert.match(definition.slice(activate), /r\.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid/);
    assert.match(definition.slice(activate), /product\.kind='membership'/);
    assert.match(definition.slice(activate), /rule\.shared_membership and rule\.maximum_holders=2/);
    assert.match(definition.slice(activate), /coalesce\(product\.duration_days,0\) not in \(1,7\)/);
  }
  assert.match(stripe, /needle:='update public\.club_membership_join_requests set membership_id=m\.id,status=''active'',payment_state=''confirmed''/);
  assert.match(gocardless, /needle:='update public\.club_membership_join_requests set membership_id=m\.id,status=''active'',payment_state=''confirmed''/);
});

test("All venues retains row-level staff venue authorization", () => {
  const migration = readFileSync(resolve("supabase/migrations/2027-04-17-madhouse-dashboard-all-venues-and-home-preference.sql"), "utf8");
  assert.match(migration, /p_location_id is null or coalesce\(j\.location_id,c\.preferred_location_id,staff_scope\.preferred_location_id\)=p_location_id/);
  assert.match(migration, /club_has_active_role\(p_organisation_id,array\['owner','gym_admin'\]\)/);
  assert.match(migration, /club_location_authorized\(p_organisation_id,coalesce\(j\.location_id,c\.preferred_location_id,staff_scope\.preferred_location_id\)\)/);
});

test("shared household projection retains fields and reads negotiated amount plus matching membership access", () => {
  const migration = readFileSync(resolve("supabase/migrations/2027-04-20-madhouse-couples-shared-household-readiness.sql"), "utf8");
  assert.match(migration, /arrangement\.amount_minor,arrangement\.currency,arrangement\.frequency/);
  assert.match(migration, /'email',c\.email,'dateOfBirth',c\.date_of_birth,'memberReference',refs\.member_reference/);
  assert.match(migration, /projection\.membership_id=h\.membership_id/);
});

test("cancelled GoCardless mandate revokes retry grace with or without an arrangement row", () => {
  const migration = readFileSync(resolve("supabase/migrations/2027-04-19-madhouse-gocardless-scheduled-retry-grace.sql"), "utf8");
  const revoke = migration.slice(migration.indexOf("create or replace function public.club_revoke_madhouse_gocardless_retry_grace"), migration.indexOf("alter function public.club_revoke_madhouse_gocardless_retry_grace"));
  assert.match(revoke, /evidence\.provider_mandate_reference=p_mandate_reference/);
  assert.match(revoke, /obligation\.arrangement_id/);
  assert.match(revoke, /evidence\.obligation_id=obligation\.id/);
  assert.match(revoke, /provider_retry_expected=exists/);
});

test("automatic member status changes are limited to confirmed Madhouse gym memberships", () => {
  const migration = readFileSync(resolve("supabase/migrations/2027-04-22-madhouse-activated-holder-sales.sql"), "utf8");
  assert.match(migration, /r\.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and r\.payment_state='confirmed'/);
  assert.match(migration, /product\.kind='membership'/);
  assert.match(migration, /product\.name\) not like ''%pass%''/);
  assert.match(migration, /coalesce\(product\.duration_days,0\) not in \(1,7\)/);
});
