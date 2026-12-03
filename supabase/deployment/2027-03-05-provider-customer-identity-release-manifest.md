# Provider customer identity reconciliation release

Apply only after confirming that the existing GoCardless identity-link migration (`2027-03-02-gocardless-provider-customer-identity-links.sql`), Stripe financial-history migration (`2027-03-03-stripe-provider-financial-history.sql`), and Stripe deduplication safety migration (`2027-03-04-stripe-financial-history-deduplication-safety.sql`) are already registered with their expected checksums in `public.r12_schema_migrations`.

| Order | Migration | SHA-256 | Purpose |
|---:|---|---|---|
| 1 | `supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql` | `f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7` | Allows multiple account-scoped GoCardless or Stripe customer identities to link to one R12 customer while preserving provider identity uniqueness and financial conflict checks. |

After applying, run `supabase/diagnostics/2027-03-05-provider-customer-identity-postflight.sql`. Register the migration only after that postflight succeeds by running `supabase/deployment/2027-03-05-provider-customer-identity-ledger-registration.sql`.

Set `R12_MIGRATION_MANIFEST=supabase/deployment/2027-03-05-provider-customer-identity-release-migrations.txt` when using `scripts/apply-madhouse-schema.sh`. Do not run this migration, postflight, or registration against Production as part of this repository task.
