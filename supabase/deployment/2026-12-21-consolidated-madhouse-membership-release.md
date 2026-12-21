# Consolidated Madhouse membership release — 21 December 2026

Application base: Production commit `4af61f047071bdfbf9f652ff00045dfc5cec3461`.

The Production baseline already contains the verified member-linking and Apple invitation fixes. Preserve their source migrations and existing registration files; do not replay them. The OAuth session persistence change is application-only.

## Forward database sequence

Apply each migration once, verify its in-transaction postflight, then run its matching ledger registration transaction.

1. `supabase/migrations/2026-12-21-00-madhouse-stripe-arrangement-binding-compat.sql`
   SHA-256 `79ed902400496166097f9b247f5cb91317aed5dacdd57caf78908f61d089e5c9`
   Adds arrangement binding columns, then fills them only from an exact organisation + membership + payer + subscription match in the canonical join-request or existing-member Stripe flow records. Conflicting or malformed evidence aborts the transaction; unmatched arrangements remain unbound. No collection state is changed.
   Registration: `supabase/deployment/2026-12-21-00-madhouse-stripe-arrangement-binding-ledger-registration.sql`
2. `supabase/migrations/2026-12-21-club-membership-household-management-search-role.sql`
   SHA-256 `7d52934c5c033a39def41ee4c9dc80df49be6fe2bf636900e690ac95ab99da9d`
   Registration: `supabase/deployment/2026-12-21-club-membership-household-management-ledger-registration.sql`
3. `supabase/migrations/2026-12-21-madhouse-current-membership-selection.sql`
   SHA-256 `b262aa62de30d6fa96b071f609682c35967ee64ba2b26d6015eb74474cbd0b3f`
   Registration: `supabase/deployment/2026-12-21-madhouse-current-membership-selection-ledger-registration.sql`

Both are forward changes. The selection migration changes only membership read projections and function grants; it does not edit customers, contracts, payment arrangements, payments, holders, entitlements, credentials, invitations or provider records.

The package does not include a Production database result. Static SQL checks and application tests pass. This session had no PostgreSQL executable, local server, or authorised Supabase SQL connection, so compilation against the deployed catalogue and ledger preflight remain part of the database operator's apply step.

## Follow-on Club household workflow

4. `supabase/migrations/2026-12-21-02-club-shared-membership-creation-and-conversion.sql`
   SHA-256 `94c48d792525248a8c9fc9fff249dc54779981f6d76d225c27fa96510e24c34e`
   Registration: `supabase/deployment/2026-12-21-02-club-shared-membership-creation-and-conversion-ledger-registration.sql`

This migration is a forward-only addition and depends on the already registered `2026-12-21-01-club-membership-edit-and-family-setup.sql` plus the installed household/product-rule and staff-assignment routines. It adds authenticated, capability-checked staff RPCs for new negotiated Family/Couples contracts, conversion in both directions, shared product changes and searchable customer selection. It reuses the canonical membership assignment and household-holder routines, restores the reviewed membership date after the legacy import expiry trigger, and records shared contract terms. It does not insert or alter billing arrangements, obligations, mandates, subscriptions, payments, or collection authority. Each covered R12-linked account receives the product entitlement through the canonical household routine; unlinked customers receive the entitlement on the existing verified account-link flow.

The migration and ledger registration have not been executed against Production in this work. No provider calls, payments, invitations or access credential creation are part of this release.
