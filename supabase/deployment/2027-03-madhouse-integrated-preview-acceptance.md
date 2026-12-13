# Madhouse integrated Preview acceptance manifest

This manifest is for the isolated Preview only. It is not a Production release
plan and must never be used to apply schema to Production. Target project:
`cpfmddinellyohjcyefu`; organisation: `59a3cef9-13ce-4ce3-b231-8011d3c678d4`.

Before any schema deployment, compare every candidate below with the isolated
project's `public.r12_schema_migrations` ledger and verify the exact SHA-256.
Apply only missing migrations in dependency order; stop on any checksum drift.
No database connection or migration was run while preparing this manifest.

## Isolated schema candidates

| Order | Migration | SHA-256 |
| ---: | --- | --- |
| 1 | `supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql` | `9fec86a8e942094fcb52b78ec02e4808fc5c0348ee16b847741d2500a3c259cc` |
| 2 | `supabase/migrations/2027-03-13-glow-zone-stripe-customer-purchases.sql` | `cf456fa3333cdf6a13b0783bf44130313c854e2566a5eb43f81c4c1bc70fa84c` |
| 3 | `supabase/migrations/2027-03-14-madhouse-membership-join-rowtype-fix.sql` | `ee9d11ce1dc1bfabf4fb88f1da499f70400af1417dbc1cd58e23881c09f45e40` |
| 4 | `supabase/migrations/2027-03-15-madhouse-stripe-acceptance-corrections.sql` | `616c204ee9a5b00ae32d5ab7a0aeeca009c507f32877ee88f3ed5c77c0264576` |
| 5 | `supabase/migrations/2027-03-16-stripe-membership-webhook-audit-context.sql` | `633753eb101dcbb6cedd2c780086f5d36ab12ea9056b796d681e3478a96e6875` |
| 6 | `supabase/migrations/2027-03-17-stripe-initial-period-boundary-recovery.sql` | `cf27c8d4c8831d76df94063f7ec29bfb7b3d2df6d9ebb0bcb00377f9eab48057` |
| 7 | `supabase/migrations/2027-03-18-madhouse-canonical-replay-reconciliation.sql` | `8a26211303de4d08d782c0462b60367fd2acf98ac1c1764aaac666c5767167ea` |
| 8 | `supabase/migrations/2027-03-19-isolated-acceptance-ledger-checksum.sql` | `6217981bc701688bffa64037d23ed5e52904890411c8132f3e48b833714f6160` |
| 9 | `supabase/migrations/2027-03-20-madhouse-membership-agreement-acceptance.sql` | `f642bacdb8ae22ca9367eb8833f5cc796dbdb7b80a74c061fc0ea0fbbd5c1a00` |
| 10 | `supabase/migrations/2027-03-20-member-self-service-identity-resolution.sql` | `11a399bbcff01c2597a0e7cdf63922cac250cd24f3d75e258f3071b850d5e593` |
| 11 | `supabase/migrations/2027-03-21-member-identity-authorization-order.sql` | `0082ce4199c2701626a2c53ebf8a3e041e29781f8a403d65ab5ae4ef295c837e` |
| 12 | `supabase/migrations/2027-03-22-member-venue-access-status.sql` | `7012f563a6f1cb00a0636e65f919242eccc579747cba7ce01b8a8702b6132b2a` |
| 13 | `supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql` | `dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de` |
| 14 | `supabase/migrations/2026-12-13-stripe-webhook-connect-event-context.sql` | `178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7` |
| 15 | `supabase/migrations/2027-03-18-existing-member-stripe-payment-management.sql` | `315eeca2bf67c3e15af95fc78c7dc7f6ab3ef188f418d7e717ed6f23fa7e5f82` |

The six-digit PIN migration `supabase/migrations/2027-02-08-club-six-digit-door-access-pins.sql`
and isolated schedule materialization migration
`supabase/migrations/2027-03-06-membership-schedule-materialization.sql` are
acceptance prerequisites, not instructions to reapply them. Existing member
import, notification, commerce, and merchant-routing migrations remain
prerequisites from the isolated schema baseline. Confirm their ledger entries
before considering any candidate.
Apply rows 13–14 only when absent from the Launch Testing migration ledger and
only in this order: classification ledger, then Connect event-context
correction. Stop on checksum mismatch, including any supplemental migration row
whose checksum is not
`178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7`.
The complete read-only comparison for this release, Preview candidates and
explicit prerequisites is
`supabase/deployment/2027-03-launch-testing-migration-ledger-readonly.sql`.
Generate an apply script only after reviewing its returned ABSENT rows and
confirming their dependencies; do not apply migrations from the manifest alone.

## Preview-only configuration keys

- Existing isolated database and test Franchise account settings remain
  unchanged. Verify `NEXT_PUBLIC_SUPABASE_URL` identifies only the project
  above, `STRIPE_FRANCHISE_MODE=test`, and the Franchise live gate is false.
- Public joining is enabled in this isolated Preview for controlled acceptance
  only while `MADHOUSE_PUBLIC_JOINING_TEST_RECIPIENTS` contains the existing
  authorised test recipient(s). The OTP endpoint and server action reject all
  other emails; Production joining remains off. Keep
  `MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED=false` until actual sender delivery
  is confirmed. Verify it first with the fixed-recipient staff email test,
  which sends only to `contact@madhousegym.online` and does not require enabling
  OTP delivery. Then enable the sender gate in Preview to test OTP and welcome
  delivery to the allowlist. Also configure
  `MADHOUSE_PRIVACY_NOTICE_URL=https://madhousegym.online/privacy` and stable
  Preview `R12_APP_BASE_URL`. The allowlist was copied from the existing
  protected `R12_EMAIL_TEST_RECIPIENTS` setting into this Preview branch only;
  never put recipient addresses in source control or chat. Do not configure
  this allowlist or the joining gate for Production.
- Public joining OTP, existing-member invitation, and paid welcome messages use
  the already verified Madhouse SMTP profile rather than changing R12-wide
  sender defaults. Required Preview keys are
  `R12_EMAIL_PROVIDER=smtp`, `MADHOUSE_APPAREL_SMTP_HOST=mail.spacemail.com`,
  `MADHOUSE_APPAREL_SMTP_PORT=465`, `MADHOUSE_APPAREL_SMTP_SECURE=true`,
  `MADHOUSE_APPAREL_SMTP_USERNAME`, `MADHOUSE_APPAREL_SMTP_PASSWORD`,
  `MADHOUSE_APPAREL_EMAIL_FROM=contact@madhousegym.online` and
  `MADHOUSE_APPAREL_EMAIL_FROM_NAME=Madhouse Gym`. The
  `MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED` gate must remain unset or `false`
  until the fixed-recipient test email has been received and confirmed; set it
  to `true` only after that verification. The username/password must
  come from the existing verified Madhouse profile through Vercel secret
  management; never copy them into chat or source control. The protected
  notification worker also requires the existing R12 SMTP transport keys
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USERNAME`, and
  `SMTP_PASSWORD`; reuse the existing R12 SpaceMail profile where worker
  delivery uses it. Verify every required Preview credential is present
  without copying secrets into source control or chat.
- Current controlled-acceptance Preview state: the join feature flag is on for
  `preview/madhouse-payment-acceptance`, and its recipient allowlist is copied
  from the existing authorised R12 list. The sender-verification gate remains
  false. The Vercel Preview branch is missing
  `MADHOUSE_APPAREL_SMTP_PASSWORD`, `SMTP_USERNAME`, and `SMTP_PASSWORD`; set
  these from the existing SpaceMail profile using Vercel secret management.
  Run the fixed-recipient sender test, confirm delivery, and only then set the
  sender-verification gate true. Do not enable invitations or Production
  joining as part of this procedure.
- The published Madhouse privacy notice at
  `https://madhousegym.online/privacy`. The notice is Madhouse-specific but its
  published source confirms the legal operators and shared privacy contact but
  explicitly leaves controller responsibility for all processing, verified
  retention periods, and supplier roles in the membership journey outstanding.
  It must not be treated as the final business privacy notice until those three
  items are confirmed. Do not substitute the R12 Club or Glow Zone notice.
- `MADHOUSE_MEMBERSHIP_TERMS_VERSION` and
  `MADHOUSE_MEMBERSHIP_TERMS_URL` remain unset until Keenan supplies and
  approves the actual terms. Preview may use only the clearly marked
  test-only agreement route; never enable public Production joining with it.
- Products & Services Stripe acceptance and the separate Madhouse apparel
  checkout use the existing Products & Services merchant and webhook. Do not
  copy Production credentials into Preview. Use the existing Preview test
  merchant configuration once the provider owner confirms it is present.
- GoCardless collection submission remains disabled unless the existing
  venue-specific sandbox credentials and test webhook configuration are
  independently verified for Preview. Existing live accounts are out of
  scope for this manifest.

Configuration values and credentials are managed in the existing Vercel
project; this file intentionally records key names and safety constraints
only. It contains no secrets, sender authorization, or migration execution
approval.
