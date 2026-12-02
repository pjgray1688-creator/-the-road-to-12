# Madhouse Finance reporting release

## What the repository shows

The app calls five secure finance projections. The release manifest contained
Glow Zone and active-member-count migrations but omitted the Finance revenue
breakdown migration. The only source definition for
`club_list_finance_reconciliation` lived inside the broad
`2027-01-28-club-staff-data-access-expand.sql`, which is intentionally outside
the launch manifest because it changes unrelated staff reads and grants. The
app could therefore call Finance RPCs that were not installed by the reviewed
launch path. Venue selection cannot repair a missing function or a missing
reporting-column dependency.

This is a release-path diagnosis from repository evidence. It does not prove
which migrations or function definitions currently exist in Production. Run
[`2026-12-02-madhouse-finance-production.sql`](../supabase/diagnostics/2026-12-02-madhouse-finance-production.sql)
read-only against the exact Madhouse target and compare the returned ledger,
catalog and column data before applying anything.

## Finance migration checksums

| Migration | SHA-256 |
| --- | --- |
| `2026-11-13-club-finance-revenue-breakdowns.sql` | `c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a` |
| `2026-11-13-club-glow-finance-report-rpc.sql` | `201736f84475b9f57d330033f728224fb75ececbbac6dc1654aaba75477a3d93` |
| `2026-11-13-club-finance-member-counts-rpc.sql` | `40de399f0b96be10aaa479ae8627a39dec15c29033405a0fefc9a96589c45a81` |
| `2026-12-11-club-pos-line-refunds.sql` | `5bdcf405392811c4ab53fc8f60bd1bbe1a5c90a89950a3054abb8529cbb72aac` |
| `2027-03-03-madhouse-finance-reporting-rpcs.sql` | `4ec6023d2122bfee5bae8523399d166a5d74e8f845222759db038a3963f7acb3` |

The revenue breakdown migration depends on the refund-line allocation relation
created by `2026-12-11-club-pos-line-refunds.sql`; both are already in the
manifest, in dependency order. The new forward RPC migration installs only the
Finance reconciliation and Glow Zone projections instead of replaying the
broader staff-access migration. Use the deployment runner only after reviewing
the full target ledger as required by the Madhouse deployment runbook.

For a separately approved raw-SQL application, run the selected migration
files only after checking their prerequisites and exact existing ledger rows;
then run
[`2026-12-02-madhouse-finance-ledger-registration.sql`](../supabase/deployment/2026-12-02-madhouse-finance-ledger-registration.sql)
and the independent
[`2026-12-02-madhouse-finance-postflight.sql`](../supabase/verification/2026-12-02-madhouse-finance-postflight.sql).
The registration script refuses checksum conflicts and refuses to register
Finance markers until the reporting objects exist.

## Remaining source limitations

- Total business income and Franchise/membership income stay marked incomplete
  until Stripe history is imported and deduplicated against R12 payments.
- Joining fees and day/week passes have no complete historical source/category
  projection in this reporting contract; they stay incomplete rather than zero.
- GoCardless provider-paid amounts remain separate from R12 totals. Unmatched
  rows remain visible and unclassified. Provider-paid-out status does not prove
  bank settlement; processor fees and bank evidence are not present in the
  existing GoCardless projection.
- Commerce category totals exclude unclassified and membership-classified
  lines; refunds without an audited line allocation are reported as incomplete
  by the category RPC. Madhouse Balance liability has no venue attribution.
