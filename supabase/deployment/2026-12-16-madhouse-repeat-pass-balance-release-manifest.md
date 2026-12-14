# Madhouse repeat pass and Balance completion

Forward migration: `supabase/migrations/2026-12-16-madhouse-repeat-passes-and-card-balance.sql`

SHA-256: `7ed875cbf0da2369d7ebffd4ad760872721f3cd8c3a265f0ba0c042135e045f8`

Registration: `supabase/deployment/2026-12-16-madhouse-repeat-pass-balance-ledger-registration.sql`

Apply the forward migration first in a transaction-capable Supabase SQL Editor. Verify its postflight succeeds, then run the registration transaction. Do not register the migration if its SQL transaction rolled back or the checksum differs.

## Functionality

- Authenticated Madhouse members with historic or current Day/Week Passes, or expired full membership, can see approved £5 Day Pass and £12 Week Pass options. Active full membership, active pass access, pending purchase, suspension/banning, unrelated accounts, incorrect prices, joining fees, or invalid gym-access definitions block the purchase.
- The purchase is prepared as a normal one-off Madhouse membership join request, screened privately without storing answers, and paid through Madhouse Franchise Checkout. Signed Stripe confirmation drives canonical activation, entitlements and credentials. Repeated access cannot overlap an active paid pass.
- The existing exercise readiness questionnaire renews at 365 days and asks about changed circumstances. Answers are processed privately and are not stored. The daily 06:30 UTC retention worker remains configured in `vercel.json`; its deployed invocation still requires post-deployment confirmation.
- Member and authorised staff card top-ups use Products & Services, add a separate Balance liability entry only after signed paid confirmation, and do not create an order or sales revenue. Failed, expired, refund, and dispute events are idempotently recorded. Dispute state suspends Balance use and a winning resolution only restores an account suspended by that dispute.
- Authorised Club staff can open Products & Services Checkout for a member card or Balance/card split. Balance is held before Checkout and the existing signed commerce event reconciler captures it only after verified provider success; existing expiration/failure handling releases the hold. Existing cash, Balance and refund workflows remain in place.

## Safeguards

No live gate, production configuration, membership collection authority, existing terms acceptance, or physical door state is changed by this code. The migration does not insert member or purchase fixtures. Apply and ledger registration are separate from app deployment. Keep Stripe card gates disabled until the target environment has its test credentials and acceptance is approved.
