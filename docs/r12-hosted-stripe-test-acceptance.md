# Hosted Madhouse membership checkout acceptance

This is the operator route for accepting the existing Madhouse membership checkout on a Vercel Preview. It needs no Docker, Homebrew, local Supabase, or new paid infrastructure. The acceptance scenarios were first committed in `c65d208042ac3f060544eba1468bd9c6ef02da33`; this runbook adapts them to the existing hosted Preview setup.

## Existing Preview configuration and safe database target

The Vercel project `the-road-to-12` currently has two branch-specific Preview Supabase URLs:

- `https://cpfmddinellyohjcyefu.supabase.co` is pinned to `launch/r12-stripe-android-integration`, alongside Preview Franchise Stripe key, mode, publishable key, and webhook-secret variables. This is the existing hosted payment-test candidate.
- `https://fesbwmpmxeqvkqkhigod.supabase.co` is pinned to `integration/r12-club-privacy-ios-review` and is also the Production Supabase URL. Do not use this URL or any key from that environment for test Checkout.

The first URL is a separate Supabase project and the branch-scoped Stripe settings show it was the previous hosted payment-test path. Before reuse, an operator with Supabase dashboard access must confirm project `cpfmddinellyohjcyefu` is non-production, has no copied Production member/payment records, has the expected current schema, and is retained/available. Vercel metadata cannot establish the contents or current health of the Supabase database. If that check fails, stop; do not repoint Preview to Production. Use a new Supabase Free-plan project only if the existing isolated project is unavailable, then configure it from reviewed migrations and test-only records.

Hosted execution is currently deferred: the isolated Supabase project has not been dashboard-verified, and the Vercel Preview variables are attached to a different Git branch. No Preview deployment for `launch/madhouse-final` is available to test. Operator action is limited to verifying the isolated project and adding the branch-scoped values below; no Production credentials or database are needed.

The existing Preview variables are pinned to the old branch rather than this release branch. Do not use `vercel env pull`, copy Production variables, or read/print secret values. In Vercel → `the-road-to-12` → Settings → Environment Variables, add or update **Preview-only, Git branch `launch/madhouse-final`** variables. Use the Supabase project URL and its own anon/service-role keys from `cpfmddinellyohjcyefu`; values remain in Vercel and must not be pasted into logs, chat, or source control.

Required branch-scoped values:

| Variable | Preview value/requirement |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://cpfmddinellyohjcyefu.supabase.co`, after the isolation check above |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon/publishable key from that same isolated project |
| `SUPABASE_SERVICE_ROLE_KEY` | service-role key from that same isolated project; server-only |
| `R12_CLUB_SCHEMA_ENABLED` | `true` for this Preview branch only |
| `STRIPE_FRANCHISE_MODE` | `test` |
| `STRIPE_FRANCHISE_SECRET_KEY` | `sk_test_...` for Madhouse Franchise Limited (17383077) |
| `STRIPE_FRANCHISE_ACCOUNT_ID` | matching `acct_...` from that same test account |
| `STRIPE_FRANCHISE_PUBLISHABLE_KEY` | matching test-mode `pk_test_...` if required by the current Preview UI |
| `STRIPE_FRANCHISE_WEBHOOK_SECRET` | `whsec_...` for the test-mode endpoint below |
| `STRIPE_FRANCHISE_LIVE_ENABLED` | unset or `false` |
| `STRIPE_PRODUCTS_SERVICES_LIVE_ENABLED` | unset or `false` |
| `R12_MEMBER_ACTIVATION_EMAILS_ENABLED` | `false`; use operator-created disposable test identities, no invitations |
| `R12_GOCARDLESS_COLLECTIONS_ENABLED` | unset or `false` |

Keep all other payment providers unavailable for this acceptance. Set Preview variables before deployment, then create a Vercel Preview from the exact integration commit. Do not assign a Production domain or promote it. Confirm the deployment reports Preview and the expected commit SHA before testing.

Apply the reviewed migrations to the isolated test project, including `2027-03-06-membership-schedule-materialization.sql`, only after verifying the project identity. Run the accompanying postflight SQL there. Do not run either against the Production project. The checkout lifecycle scenarios below should use disposable identities and provider test mode only.

## Configure signed test webhooks

In Stripe Dashboard, switch to **test mode** for the Madhouse Franchise account, then add one endpoint for the stable branch Preview URL:

`https://<current-branch-preview-alias>/api/webhooks/stripe`

Use the exact branch alias Vercel displays for `launch/madhouse-final`. Subscribe to:

`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `charge.refunded`, `charge.updated`, `charge.dispute.created`, and `charge.dispute.closed`.

Copy only this endpoint's test-mode signing secret into the Preview-only `STRIPE_FRANCHISE_WEBHOOK_SECRET`. Do not use a Stripe CLI listener secret or a Production webhook secret. After updating Vercel variables, redeploy the Preview and verify a test-mode signed delivery receives a 2xx. Never send test events to `app.r12.live`.

## Acceptance workflow

1. Confirm the Vercel Preview SHA/URL, the isolated Supabase project URL, the Franchise test account, and `STRIPE_FRANCHISE_MODE=test`. Verify the Preview Stripe secret begins `sk_test_`; do not reveal it. Keep the Production URL, secret keys, webhook endpoints, and collection flags untouched.
2. In the isolated Preview, create a disposable adult test account using an `@example.test` address and create one monthly Madhouse plan with a joining fee through the normal Club UI. Add disposable one-day and seven-day membership passes. Do not import Production members or payment records.
3. For monthly checkout, verify hosted Stripe Checkout shows the joining fee plus the first monthly amount due now, with the recurring monthly amount and interval. Verify the Franchise test merchant is selected. Before completing payment, confirm there is no active membership or `gym_access` entitlement.
4. Pay with Stripe test card `4242 4242 4242 4242`, any future expiry, and any CVC. Confirm browser return alone does not activate access. Wait for the signed Checkout/subscription/invoice events, then verify exactly one customer, subscription, membership, billing arrangement, and organisation-wide `gym_access` for both Rotherham and Carlton. The next billing obligation must agree with the Stripe invoice period.
5. Repeat monthly checkout with home gym blank and then with the other location selected. The price, merchant, subscription scope, and both-site entitlement must remain the same; home gym is only a preference.
6. For one-day and seven-day passes, verify Checkout uses `mode=payment`, has no recurring item or subscription, grants no access before the signed success event, and creates exactly one membership with the configured 1-day or 7-day end date and both venue entitlements after the event.
7. Exercise duplicate prevention: retry the same open join and revisit its Checkout URL; confirm it resumes the same open session and does not create another customer, session generation, charge, membership, billing arrangement, or entitlement. Separately resend a successfully handled Stripe event from the test endpoint and verify the event is acknowledged without duplicating financial or membership state.
8. Exercise abandonment, decline, asynchronous failure where supported, expiry, and retry. Unpaid states must grant no access; a retry must create the expected new generation and an event from an older generation must not activate it. Send a request with a missing/invalid signature and verify it is rejected (HTTP 400).
9. Where Stripe test clocks are available, verify renewal creates one payment/obligation update, failed renewal enters the documented grace/attention state without extending paid coverage, and recovery advances coverage once. Verify cancellation ends at the paid-through time and refunds/disputes follow the documented membership access policy.
10. Confirm test events from Products & Services cannot create/update a membership. Confirm another test user cannot read or change this user's join. Do not exercise invitation delivery, GoCardless collection, door access, or live-payment paths.

## Evidence and cleanup

Record Preview deployment ID/SHA, test date, Supabase project reference, Stripe test account suffix, scenario result, event type/ID, sanitized membership state, and the membership/entitlement counts before and after. Do not record secrets, full customer IDs, or real member details. Mark a scenario unverified when the test account does not support it; unit tests and signed fixtures do not prove a hosted payment completed.

After acceptance, expire any open test Checkout sessions and remove disposable users/test rows only through the approved isolated-project process. Keep the isolated Supabase project available until coordinated Production acceptance is complete. No Production migration, data edit, payment, invitation, collection-control change, deployment promotion, or door-access activation is part of this workflow.

## Production Stripe identity bulk approval

The owner/admin workflow is enabled in release commit `d9daa60f04cbd510692136df69ff65363078fdd4`. It refreshes the selected merchant's provider customer directory for each bounded batch, rechecks exact identity and transaction-allocation evidence, and saves only through `club_link_verified_stripe_customer`. Each server batch is capped at 25; the screen advances through all selected batches and retains only failures for retry. It links the verified customer and imported provider transactions; it does not create memberships, access, PaymentIntents, subscriptions, mandates, charges, or collection instructions.

Before using the Production workflow, execute the narrowly scoped read-only diagnostic `supabase/diagnostics/2026-12-13-stripe-bulk-approval-prerequisites-readonly.sql`. Confirm the existing identity-link table and exact RPC signature are installed, its definition retains Madhouse tenant, owner/admin, account/reference, conflict, and audit checks, and only `service_role` can execute it. A committed migration is not evidence that Production has the object; if a prerequisite is absent, stop and review its exact applied schema history before proposing any SQL. Stripe customer reads require the existing server-side credentials for each distinct merchant, but use GET only and do not depend on public joining, invitation, or recurring-collection switches.

Regression coverage exercises 25-item bounds, automatic chunking of 204 selected identities, current merchant evidence, exact matching, changed provider evidence, cross-merchant evidence, conflicts, failed-record retry, and `dp_`/`du_` targeted dispute reads. No Production customer identity was used in these tests.
