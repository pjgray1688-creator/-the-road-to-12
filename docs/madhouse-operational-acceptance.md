# Madhouse operational acceptance guide

This guide is for the verified Production project `the-road-to-12` (`app.r12.live`). Run first in a staff test account. Do not enable payment collection or use a real customer without the controlled acceptance owner approving the exact test and refund path. Existing-member recurring collections stay on the existing arrangements until the January handover.

## Active Sports: Tuesday order and website synchronisation

### Tuesday ordering list

1. Sign in as Peter or Keenan and open **Club → Shop → Supplier Orders**.
2. The cycle rollover closes cycles whose cutoff is at or before the invocation and opens the next cycle with a cutoff the following Tuesday at 12:00 Europe/London. The order page itself shows all supplier demand and existing batches, rather than a cycle-filtered list. Batch creation groups outstanding, unbatched demand by supplier product, and includes only customer orders in `paid` or `fulfilled` state; the order status trigger cancels demand when a customer order is cancelled/refunded. Confirm the displayed cycle row and batch breakdown match that rule before ordering.
3. Compare each row's product, flavour/variant/size, supplier SKU (when present), and aggregated quantity with the customer orders shown by opening the row. Do not order from an ambiguous or unmapped variant; export the list and resolve the mapping first.
4. Existing `ordered`/`awaiting_delivery` demand and its batches remain visible as previously placed supplier orders; do not order them again. For each batch candidate, verify exact flavour/variant, size, supplier SKU and quantity. Quantity is the sum of each eligible outstanding customer demand row's `quantity_required`; received units are not subtracted until allocation changes its status. R12 does not place supplier orders. Record the supplier order reference against the batch in the app using its normal staff action.
5. In the Vercel project `the-road-to-12`, inspect Functions logs for `/api/internal/active-sports-cycle-worker` at Tuesday 12:00 London. Its current response explicitly says supplier fetch is unconfigured: the cycle may roll over, but it does not fetch new data from Active Sports. Inspect the resulting list in the app before placing the evening order.

### Website integration authorization and minimum Peter configuration

Public Active Sports Trade category/product pages expose availability and product/variant labels. The public pages use category routes and preview links containing a numeric product ID (for example `popups/preview.asp?id=4543`); the rendered text reviewed did not expose a stable variant ID/SKU for every flavour. Trade prices are hidden behind sign-in (“Login to see prices”). The site has product sorting/category navigation, special-offer listings, and VAT is added for applicable items in the cart. The exact trade pack-size basis and whether displayed trade prices are VAT-inclusive must be confirmed against a logged-in account and an invoice before margins are recalculated.

The website terms and public material available to this audit do not expressly grant or prohibit scheduled automated access; no robots policy was confirmed. Do not automate authenticated or public requests until Peter obtains written supplier confirmation that scheduled read-only catalogue access is permitted, including the proposed twice-daily plus Tuesday/Saturday refresh schedule and request rate. Ask the supplier to confirm:

- Whether a standard trade account may be used by a server-side scheduled integration, and any rate limits, login/session rules, IP restrictions, or MFA/CAPTCHA requirements.
- The supported login/session flow and permission to retain the account credentials in Vercel Production secrets. Session cookies should be short-lived and memory-only; never log credentials, cookies, or authenticated HTML.
- Stable product and variant identifiers (or a reference crosswalk), pack quantity/unit, case vs each pricing, VAT basis, and how offers, price breaks, out-of-stock items and discontinued products are represented.
- Whether category pagination is complete and how to discover newly listed products/categories.
- A supplier contact for integration incidents. Active Sports lists `trade@activesportsnutrition.co.uk` and `01484 353588` on its public contact page.

After written authorization and one verified authenticated sample, configure only the named Production secrets through Vercel **Project → Settings → Environment Variables**. Keep the authenticated session ephemeral. Use the existing catalogue importer/mapping and Active Sports scheduled workers; do not introduce an independent catalogue or scrape product pages through an intermediary. Until authorization, account access, stable variant identity, price/VAT rules and parser fixtures are confirmed, the safe state is last-known-good supplier data plus CSV fallback. A failed login, timeout, changed markup, empty page, or parser error must be a failed sync (retain prior values and raise a staff Action), never an out-of-stock update.

### Worker and exception acceptance

1. Check Production env presence for `CRON_SECRET` without revealing its value. Call each route without the secret and confirm 401; do not copy the secret into a ticket or chat. Vercel currently shows no Active Sports invocation logs in the reviewed 24-hour window, and the Tuesday 12:00 London run had not yet occurred at the time checked.
2. On Saturday after the scheduled 08:00 London refresh, inspect the worker result and freshness timestamp. Confirm a failed fetch leaves all last-good stock/cost values and emits a staff notification.
3. Use an existing open exception or a non-customer test fixture. Confirm the exception shows customer, order, product, exact variant and quantity; inspect alternatives and audit history. Acknowledge as Peter/Keenan and confirm it remains open. Resolve only after a human has confirmed the supplier outcome and agreed action; confirm both events appear in audit history.
4. Confirm there was no customer contact, substitution, refund, purchase or agreed-price change.

## Acceptance runs

Use a named staff test account and test data. For any paid path, use the controlled payment workstream's one-off low-value test plan, test card or explicitly approved live test transaction, and refund immediately only if its plan says so. Never toggle broad payment collection as part of this checklist.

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
- `R12_EXISTING_MEMBER_STRIPE_PAYMENTS_ENABLED` — existing-member recurring activation and one-off obligation recovery; leave disabled until the January handover plan. Setup-only card authorisation is separate and does not collect a payment.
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
