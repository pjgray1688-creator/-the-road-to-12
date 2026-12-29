# Madhouse PayPal Pay in 3 isolated acceptance

Do not run this against Production. Use a dedicated Supabase test project and a Preview deployment wired only to that project. Never use a real member, Stripe/PayPal credentials, or a production SMTP host.

## Test fixture

- Apply the normal schema through migration `2027-04-42-madhouse-pt-paypal-requests.sql` in the isolated project.
- Seed two confirmed synthetic auth users (`member-acceptance@example.test` and `staff-acceptance@example.test`), one active Madhouse gym member for the first user, one staff user with `payments.take`, the authoritative transformation intake/product, and one eligible PT package.
- Use a local Mailpit/MailHog SMTP sink for `MADHOUSE_APPAREL_SMTP_HOST` and credentials. Configure Preview email allowlisting to include `contact@madhousegym.online`; the sink must capture that recipient and must not relay externally. Set the verified sender fields to the approved Madhouse sender values only inside this test environment.
- Keep Stripe and PayPal provider actions disabled. Exercise card purchase with a stubbed provider response or skip it; PayPal tests are request-only and staff confirmation uses a synthetic reference.

## Acceptance sequence

1. Sign in as the synthetic member. Submit the transformation PayPal request twice with the same request key. Verify one request, one pending commerce order at the server quote, `awaiting_paypal`, and one queued outbox entry addressed to `contact@madhousegym.online`. No transformation client or PT credit exists yet.
2. Run the notification worker against the test sink. Verify exactly one captured message with the request reference, quoted intake and price. Re-run the worker and verify no second delivery after the outbox is sent.
3. Sign in as the synthetic staff user in Club. Verify the request and pending payment are visible. Confirm with a synthetic PayPal reference. Verify the order and request are paid, one payment and one transformation client exist, and the client has 20 PT and 10 class credits.
4. Confirm the same request again. Verify the RPC reports a duplicate and counts of payments, client and credits remain unchanged. Attempt confirmation with a different request using the same synthetic provider reference; it must be rejected.
5. Submit one PT package request. Verify the email/outbox names the PT product (not the transformation programme), then confirm in Club. Verify only the expected PT package entitlements are finalized once; repeat confirmation and verify no duplicate credits.
6. Attempt requests for a non-Madhouse product, inactive/offline product, mixed basket, quantity above one, or ineligible product; verify the request control is absent and the server rejects direct calls.

Record the isolated project ID, Preview deployment, captured sink message IDs, request/order IDs, before/after entitlement counts, and the duplicate-confirmation responses. Delete only these synthetic fixtures using the test project's reset procedure.

## Gate

Production acceptance remains incomplete until every step passes in that isolated project. This checkout has no configured isolated Supabase endpoint, SMTP sink, or browser test runner; no request, email, payment, staff confirmation, or member data was exercised here.
