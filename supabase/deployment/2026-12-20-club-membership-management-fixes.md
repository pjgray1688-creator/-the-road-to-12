# Club Membership Management Corrections

**Base:** Production commit `b3f7271b3ad9e8cdaede70dabbcfd91589c1084d`  
**Branch:** `fix/club-membership-management-2026-12-20`

The following forward migrations are required, in order. None has been applied by this change. Verify the Production ledger before applying; do not replay an already registered matching migration. Stop on a name/checksum conflict.

| Order | Migration | SHA-256 | Effect |
|---:|---|---|---|
| 1 | `2026-12-20-club-operational-alert-filtering.sql` | `03e551fd129fcacb6e83140e77015e23873c410f7fe384c7e27e7af697626905` | Separates recent arrears from unresolved failures, limits expiry alerts to 30 days, and excludes imported customers from new-registration alerts while retaining capability and venue filters. |
| 2 | `2026-12-20-club-membership-provider-payment-history.sql` | `a7bbfb1b9b870fdc4cb03adf6d0e90fb2ab9e183ab9bf81c0adaeb9bbe434d3d` | Returns membership association with existing Stripe and GoCardless provider records; no payment allocation or financial mutation. |
| 3 | `2026-12-20-club-membership-household-conversion.sql` | `42d2e1f93736bfe96c26067a07e0047ed043f0ec2c5881b6fc13d0be1b155859` | Adds an audited Couples/Family conversion RPC using the existing household writer; preserves payer, amount, arrangement, and paid-through date, rejects ambiguous or used-entitlement cases, and excludes synthetic acceptance members. |
| 4 | `2026-12-20-club-member-self-identity-resolution-hotfix.sql` | `09945fe77a2cff4e19c7f0dcef03e7d61fb439617878ff11c28572d2e0beb547` | Allows an authenticated active member to resolve only their own Member Hub identity; cross-member lookup remains active-staff-only. |

Application code must be deployed only after these dependencies are reviewed and applied. No migration initiates payment, changes a collection amount, grants hardware access, sends invitations, or alters existing payment records.

The manual membership RPC remains intentionally restrictive for provider-managed contracts. The new conversion RPC is limited to one existing holder/responsible payer plus one existing additional person and requires both `memberships.manage` and `memberships.assign`.
