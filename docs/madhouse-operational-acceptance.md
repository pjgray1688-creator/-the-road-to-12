# Madhouse operational acceptance guide

This guide is for the verified Production project `the-road-to-12` (`app.r12.live`). Run first in a staff test account. Do not enable payment collection or use a real customer without the controlled acceptance owner approving the exact test and refund path. Existing-member recurring collections stay on the existing arrangements until the January handover.

## Active Sports: Tuesday order and website synchronisation

### Tuesday ordering list

1. Sign in as Peter or Keenan and open [Supplier Orders](https://app.r12.live/club/shop/supplier-orders?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb).
2. Review **Current weekly ordering cycle** first. Active Sports' cutoff is Tuesday 12:00 Europe/London and the order date is Tuesday. Before noon, paid demand maps to today's cycle; after noon new demand maps to the next cycle. Prepared batches for today's order stay in today's section after the cutoff. The page separates later-cycle demand and earlier supplier batches.
3. Check each line's exact product, flavour/variant, size, pack quantity, supplier SKU, available status, supplier cost ex VAT, VAT rate, and estimated order total against its customer/order lines. Export the order CSV for portal entry. Do not include any product with missing/ambiguous identity, missing supplier cost, or unclear availability without confirming it directly with Active Sports.
4. Select **Prepare this Tuesday order** once. R12 groups paid/fulfilled, outstanding, unbatched customer demand by exact supplier variant. If a new paid order arrives while the weekly order is still an open draft, **Add new demand to this draft order** adds only the rows not already on that batch. Existing order rows are not duplicated. A placed or closed cycle will refuse late demand; the page tells staff to arrange any supplier-approved addition manually rather than create a second weekly order.
5. Place the order yourself through the existing Active Sports supplier process. Enter the supplier confirmation reference in R12 before **Mark supplier order placed**. The reference locks the batch as ordered, and that demand moves out of the outstanding purchase list. R12 never places supplier orders.
5. In the Vercel project `the-road-to-12`, inspect Functions logs for `/api/internal/active-sports-cycle-worker` at Tuesday 12:00 London. Its current response explicitly says supplier fetch is unconfigured: the cycle may roll over, but it does not fetch new data from Active Sports. Inspect the resulting list in the app before placing the evening order.

### Website integration authorization and minimum Peter configuration

Public Active Sports Trade category/product pages expose availability and product/variant labels. The public pages use category routes and preview links containing a numeric product ID (for example `popups/preview.asp?id=4543`); the rendered text reviewed did not expose a stable variant ID/SKU for every flavour. Trade prices are hidden behind sign-in (“Login to see prices”). The site has product sorting/category navigation, special-offer listings, and VAT is added for applicable items in the cart. The exact trade pack-size basis and whether displayed trade prices are VAT-inclusive must be confirmed against a logged-in account and an invoice before margins are recalculated.

The website terms and public material available to this audit do not expressly grant or prohibit scheduled automated access; no robots policy was confirmed. Do not automate authenticated or public requests until Peter obtains written supplier confirmation that scheduled read-only catalogue access is permitted, including the proposed twice-daily plus Tuesday/Saturday refresh schedule and request rate. Ask the supplier to confirm:

- Whether a standard trade account may be used by a server-side scheduled integration, and any rate limits, login/session rules, IP restrictions, or MFA/CAPTCHA requirements.
- The supported login/session flow and permission to retain the account credentials in Vercel Production secrets. Session cookies should be short-lived and memory-only; never log credentials, cookies, or authenticated HTML.
- Stable product and variant identifiers (or a reference crosswalk), pack quantity/unit, case vs each pricing, VAT basis, and how offers, price breaks, out-of-stock items and discontinued products are represented.
- Whether category pagination is complete and how to discover newly listed products/categories.
- A supplier contact for integration incidents. Active Sports lists `trade@activesportsnutrition.co.uk` and `01484 353588` on its public contact page.

After written authorization and one verified authenticated sample, configure only the named Production secrets through Vercel **Project → Settings → Environment Variables**. Keep the authenticated session ephemeral. Use the existing catalogue importer/mapping and Active Sports scheduled workers; do not introduce an independent catalogue or scrape product pages through an intermediary. Until authorization, account access, stable variant identity, price/VAT rules and parser fixtures are confirmed, the safe state is last-known-good supplier data plus CSV fallback. A failed login, timeout, changed markup, empty page, or parser error must be a failed sync (retain prior values), never an out-of-stock update. The new callback interface for failure notification is not yet connected to the homepage Actions feed.

### Worker and exception acceptance

1. Check Production env presence for `CRON_SECRET` without revealing its value. Call each route without the secret and confirm 401; do not copy the secret into a ticket or chat. Vercel currently shows no Active Sports invocation logs in the reviewed 24-hour window, and the Tuesday 12:00 London run had not yet occurred at the time checked.
2. On Saturday after the scheduled 08:00 London refresh, inspect the worker result and freshness timestamp. Confirm a failed fetch leaves all last-good stock/cost values and emits a staff notification.
3. Use an existing open exception or a non-customer test fixture. Confirm the exception shows customer, order, product, exact variant and quantity; inspect alternatives and audit history. Acknowledge as Peter/Keenan and confirm it remains open. Resolve only after a human has confirmed the supplier outcome and agreed action; confirm both events appear in audit history.
4. Confirm there was no customer contact, substitution, refund, purchase or agreed-price change.

## Acceptance runs

Use a named staff test account and test data. For any paid path, use the controlled payment workstream's one-off low-value test plan, test card or explicitly approved live test transaction, and refund immediately only if its plan says so. Never toggle broad payment collection as part of this checklist.

## Direct Production acceptance URLs

Use a Peter/Keenan or authorized staff account for Club operations and a separate member test account for member journeys. The `org` query is the Madhouse organisation context.

- Staff supplier ordering: [Supplier Orders](https://app.r12.live/club/shop/supplier-orders?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Staff timetable and booking controls: [Classes](https://app.r12.live/club/classes?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Member timetable and booking: [Member Classes](https://app.r12.live/member-hub/classes)
- Staff price-match review: [Price Matches](https://app.r12.live/club/price-matches?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Staff till and retail checkout: [Shop / Till](https://app.r12.live/club/shop?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb&view=sell)
- Member product browsing and apparel: [Member Shop](https://app.r12.live/member-hub/shop)
- Staff Balance review: [Balance](https://app.r12.live/club/shop/balance?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Member Balance top-up: [Member Balance](https://app.r12.live/member-hub/shop)
- Member Glow Zone: [Glow Zone](https://app.r12.live/glow-zone)
- Staff Glow Zone operations: [Sunbeds](https://app.r12.live/club/sunbeds?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Staff customer order history: [Customer Orders](https://app.r12.live/club/orders?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Staff assignments/access: [Staff Operations](https://app.r12.live/club/staff-operations?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)
- Technical permissions: [System Administration](https://app.r12.live/club/management/system-administration?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb)

For every paid flow, open and verify the selected merchant before payment, then wait for the matching signed webhook to record the completed transaction. A success redirect alone is not acceptance. Use test mode or the payment workstream's one-time owner test only. Do not use a member's card, enable general collections, or test physical Glow Zone/door activation.

### Classes and paid bookings

1. In staff timetable management, verify the published timetable, rolling and recurring definitions, next six available occurrences, venue, instructor, capacity and remaining places. Confirm public/member display uses **Girls and Gains** exactly.
2. Book one free occurrence as a member. Confirm one booking, confirmation email, customer history entry and capacity decrement. Submit the same booking twice and confirm the second is rejected/idempotently returns the existing booking.
3. Book the final place simultaneously from two separate member sessions; exactly one succeeds. Confirm capacity never falls below zero.
4. Cancel the first booking. Confirm capacity restores once, cancellation history is recorded and any cancellation email matches policy. Retry cancellation and confirm no second restoration/refund.
5. For a paid class, verify the checkout goes through the Products & Services Stripe account, then with the controlled test transaction confirm webhook signature/idempotency, booking issuance, receipt/email, Finance classification and customer history. Simulate declined/abandoned payment in test mode: no booking/entitlement and no paid receipt should remain.
6. As staff, create/cancel a staff-assisted booking and record attendance/no-show. Confirm actor and timestamps in the audit trail and capacity updates once.

### Price match

1. As a member submit retailer name, product URL and total price including delivery. Confirm it appears in homepage **Actions** for authorized staff and retains previously approved customer-facing wording.
2. Open the request. Confirm supplier cost, normal selling price and computed margin are visible to staff. Approve a personal price, counteroffer another, and decline a third test request; verify member scoping and audit history for each.
3. As the approved member, purchase the eligible item. Confirm only that member can use the offer, checkout uses the correct Products & Services merchant, price equals the approved amount, and coupon/other discounts cannot stack. Verify order, receipt, customer history and Finance allocation. Test declined/countered offers cannot be redeemed.

### Retail, apparel and Member Balance

1. Browse the member shop as an ordinary member; test physical-stock and supplier-held items, apparel size/variant selection, out-of-stock rejection and order confirmation.
2. Place a staff test order with physical stock. Verify reservation/deduction exactly once, VAT, supplier cost, stock valuation and margin. Cancel before fulfilment and confirm reservation reversal; fulfill another and confirm stock decrement.
3. Exercise cash, card, Member Balance and split tenders using the controlled acceptance data. Check card is Products & Services, cash is staff-attributed, Balance debit is atomic, split amounts equal order total, and no negative balance is possible. Verify a failed card leg rolls back or leaves an explicit recoverable state without silently consuming balance/stock.
4. Test staff-created order, partial/full refund and cancellation. Verify correct stock restoration, refund eligibility, provider webhook idempotency, Finance treatment, receipt/customer notification and order history.

### Glow Zone

1. Use the existing eligible account and normal booking/purchase screens. Confirm the configured Products & Services route, paid receipt, customer history, and one-time credit/session debit and refund behavior.
2. Verify eligibility and existing safety controls remain enforced; test a blocked/ineligible account and an expired/insufficient credit. Do not test unattended physical operation, defeat an interlock, or issue a real door/bed activation.

### Staff and access

1. Sign in as a staff member assigned to each gym. Verify assigned-location access and only the expected customer lookup, booking, attendance, order, refund and operational tools.
2. Confirm staff can manage both gyms only where explicitly assigned/authorized; test a staff user without the other location and confirm denial.
3. Confirm only Peter and Keenan can access technical System Administration and supplier exception actions. Verify a normal staff and customer account are denied. Preserve all existing door activation restrictions; do not activate a physical door during acceptance.

## Stripe enablement inventory and safe acceptance boundary

The verified Production environment contains the two merchant account bindings, signing/binding controls, modes, Stripe account IDs, API secrets and webhook secrets for the Franchise and Products & Services scopes. Secret values are not displayed here. The remaining controls have distinct scopes:

- `STRIPE_FRANCHISE_LIVE_ENABLED` — Franchise scope: membership joins, joining fees, passes and any other Franchise Checkout path.
- `STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED` — Products & Services scope: retail/apparel, paid classes, configured personal training, Glow Zone, Member Balance top-ups and price-matched retail.
- `R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED` — existing-member recurring collection; leave disabled until the January handover plan.
- `R12_EXISTING_MEMBER_STRIPE_PAYMENT_EMAILS_ENABLED` — existing-member collection email controls; leave unchanged until that handover.
- `R12_GOCARDLESS_COLLECTIONS_ENABLED` — separate GoCardless collection scope; leave unchanged unless its owner authorizes it.
- `R12_PAYPAL_PAY_IN_3_ENABLED` — separate PayPal Pay in 3 checkout scope; requires credentials, webhook configuration, and merchant readiness/accountant approval.
- `R12_MEMBER_ACTIVATION_EMAILS_ENABLED` — bulk imported-member activation email release, not a payment switch; keep off until recipients and message content are explicitly approved.
- `STRIPE_FRANCHISE_LIVE_TEST_APPROVAL` plus `_SIGNATURE`, and `STRIPE_PRODUCTS_SERVICES_LIVE_TEST_APPROVAL` plus `_SIGNATURE` — separately signed, one-use £1 GBP owner tests; these do not enable ordinary Checkout. Verify their signatures/status in the owner-only launch-readiness screen.
- `STRIPE_ACCOUNT_BINDING_PUBLIC_KEY`, plus per-merchant `*_ACCOUNT_BINDING` and `*_ACCOUNT_BINDING_SIGNATURE` — signed account/key binding evidence; this is configuration integrity evidence, not collection approval.
- `STRIPE_FRANCHISE_MODE` and `STRIPE_PRODUCTS_SERVICES_MODE` — select each merchant's configured key mode. They must match the respective restricted keys and independently verified account IDs.
- `STRIPE_BULK_APPROVAL_ENABLED` is hard-coded false in the Stripe reconciliation action; it is not a Vercel environment toggle.

At the time of inventory, the two merchant bindings, signing controls, mode/account/key/webhook fields, and controlled-test approval fields were present in Production (only presence was checked; values and approval validity were not inspected). The broad live collection flags were not present in the visible Production inventory; Peter must verify their exact state in Vercel's full untruncated Production environment list before acceptance. Account binding/ownership approval and valid webhook secrets are configuration prerequisites, not authorization to collect. The `r12-payment-acceptance` worktree is preparing the controlled live acceptance flow; its £1 page keeps the two broad live Checkout gates off and permits at most one transaction per merchant. Peter should use that flow only after confirming the one-use approvals and Stripe-hosted destination. Do not enable broad gates for these tests. Capture webhook reconciliation and Finance evidence, then follow the acceptance flow's stop/refund instructions. Existing-member recurring collections remain with current arrangements.

## Evidence and limitation

The acknowledgement change is on a release branch based on the verified Production commit. Apply its migration only through the normal reviewed release/migration process; for manual SQL, apply the migration, run the pinned postflight, then run the pinned ledger-registration SQL. No Production database mutation, supplier purchase, customer contact or payment was made by this audit.
