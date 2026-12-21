# R12 Club performance baseline and profile read changes

## Production baseline

- Environment: Production, `app.r12.live`.
- Verified Vercel deployment: `dpl_6isbfV4n8SrmMhXkZbULnV5zr68U`, commit `4af61f047071bdfbf9f652ff00045dfc5cec3461`, confirmed `READY` and `production` through the Vercel deployment API on 2026-12-21.
- Read-only runtime-log window: 2026-12-20 16:24:47Z to 2026-12-21 16:24:47Z. Vercel grouped route log-entry counts were `/club/members` 3,699, `/club` 2,020, and `/club/operational-alerts` 127. These are log-entry counts, not unique visits.
- A sampled `/club/members` request on 2026-12-21 at 16:03Z recorded `list_organisations` at 679 ms, `list_members` at 280 ms, and repeated `club_capability_allowed` calls between 286 and 900 ms. Runtime warnings only contain operation names and durations; this report does not retain member identifiers or personal data.

The logs expose individual slow Supabase call timings but not complete route TTFB, authenticated browser timings, payload byte counts, or result row counts. No authenticated Production staff browser session or representative database read connection was available for this task. Production was not exercised with synthetic searches or load.

## Reproducible query baseline and after state

The prior member profile path called `listOrders(organisationId)`, materialised every order and line item for the tenant, filtered orders in application code, then rendered at most five orders. The after path performs one organisation-scoped query with a user/customer identity filter, newest-first order, and `limit(5)`. The visible five-row history is unchanged. Actual Production order counts and elapsed after timings remain unmeasured; use the new `list_member_orders` slow-query log operation on an approved Preview or next release to record them.

The prior imported-customer route loaded every organisation customer and searched in application code to resolve one route ID. The after path performs one organisation-and-customer-ID lookup. The prior household selector received full customer records; it now selects only `id,display_name`, which are the fields used by the selector. Both remain organisation-scoped under the same authenticated repository/RLS boundary.

The member directory and both profile routes also reused the `members.view` result already loaded in `ClubOrganisationContext` instead of repeating the same RPC. No new capability is inferred from role, and protected database RPCs retain their own checks.

Focused repository tests assert organisation and identity filters, the five-order bound, and the narrow household projection. These tests validate query shape and behaviour with a fake Supabase client, not live database latency or result counts.

## Deployment notes

No database migration is included. The repository contains a same-day membership-selection migration and ledger-registration artifacts, but the Production migration ledger and live RPC definitions were not accessible through the available read-only Vercel connection; a new migration therefore was not proposed or applied. No invitations, charges, provider collection changes, refunds, or member data changes were made.
