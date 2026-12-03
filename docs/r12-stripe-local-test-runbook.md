# Isolated R12 Stripe test-mode joining

This path uses a fresh local Supabase stack (real GoTrue Auth, `auth.users`, PostgREST, PostgreSQL and RLS), the local R12 app, and Stripe CLI's authenticated event relay. It does not require another Supabase project/subscription, link either hosted project, pull Vercel env, register a dashboard webhook, or use a Vercel Preview database. Stripe CLI relays signed test events to loopback and supplies a local-only `whsec_` value; do not use the Preview webhook secret here.

## One-time Mac prerequisites

Install and start Docker Desktop, then install the CLIs:

```sh
brew install --cask docker
open -a Docker
brew install supabase/tap/supabase stripe/stripe-cli libpq
export PATH="$(brew --prefix libpq)/bin:$PATH"
```

Wait for Docker Desktop to report ready. Authenticate Stripe CLI to the Madhouse Franchise Stripe account that owns the configured test key:

```sh
stripe login
```

The CLI login is only used to relay test events. No production Stripe endpoint is registered or changed.

## Start the authenticated local receiver

In Terminal 1, start the Franchise membership event relay:

```sh
stripe listen \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.payment_failed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed,invoice.payment_action_required,charge.refunded,charge.updated,charge.dispute.created,charge.dispute.closed \
  --forward-to http://127.0.0.1:3000/api/webhooks/stripe
```

Stripe CLI prints a temporary signing secret for this listener. Put that value in a private, untracked shell file outside the repo along with the Franchise *test* secret and expected `acct_...` ID:

```sh
umask 077
mkdir -p "$HOME/.config/r12"
${EDITOR:-vi} "$HOME/.config/r12/stripe-franchise-test.env"
```

The file must define `STRIPE_FRANCHISE_SECRET_KEY=sk_test_...`, `STRIPE_FRANCHISE_ACCOUNT_ID=acct_...`, `STRIPE_FRANCHISE_WEBHOOK_SECRET=whsec_...` (from this `stripe listen` process), and `STRIPE_FRANCHISE_MODE=test`. Copy the test key/account ID securely from the already configured Vercel Preview settings and confirm the account belongs to Madhouse Franchise Limited (17383077); do not run `vercel env pull`. Do not paste values into chat, commit them, or use the Preview webhook secret. Keep Terminal 1 running.

## Build the isolated local schema and launch R12

In Terminal 2, from the integration branch checkout:

```sh
cd /path/to/the-road-to-12
export R12_STRIPE_TEST_ENV_FILE="$HOME/.config/r12/stripe-franchise-test.env"
bash scripts/stripe-test-local.sh
```

The helper creates a uniquely named Supabase project in the OS temporary directory, does not `supabase link`, confirms the database/API URLs are loopback, and verifies the test Stripe key's account with a read-only `/v1/account` request. It loads the same PostgreSQL final-state baseline used by isolated migration CI plus every migration after that baseline in the reviewed launch manifest. It uses local Supabase's real Auth schema rather than the CI-only `auth.users` shim. The local stack is retained after the app exits; stop it without deleting its data with `supabase stop --workdir <printed-temporary-project-directory>`.

Create a local owner account at `http://127.0.0.1:3000`, then use the reviewed [first-organisation bootstrap](manual-sql/madhouse-first-organisation-bootstrap.sql) only against the local Studio SQL editor. In that same local-only editor, set `member_joinable=true` for `slug='madhouse-gym'`; the reviewed first-organisation bootstrap intentionally leaves public joining disabled. Add Carlton in Club → Locations. As the local owner, create one monthly Madhouse plan and its joining fee through the normal Club UI. Do not copy production member/customer rows or use a production dump. Create a separate local test member account and start joining; choose either or neither home location. Both sites must be shown as included.

Use Stripe's test card `4242 4242 4242 4242` with any future expiry and CVC. Verify the hosted Checkout shows the joining fee plus first monthly amount due now and the recurring amount/interval. Leave Terminal 1 running until the signed webhook is accepted. Confirm access is absent before payment and after browser return alone; after signed Checkout/subscription events, confirm exactly one membership and organisation-wide `gym_access`. Evaluate Rotherham and Carlton independently and confirm existing age, induction, suspension, and safety restrictions still apply regardless of the optional home preference.

This helper only supports local test-mode Franchise membership. It does not set Products & Services credentials, PayPal, GoCardless, production values, or a live activation path. An actual test purchase is an operator action and should be explicitly scheduled; the helper itself never creates a Checkout Session or payment.

## Membership Checkout acceptance record

Run this checklist against the local Supabase project and Stripe test account only. Record the local project directory, test account ID suffix, test date, and result for each row. Do not record keys, webhook secrets, member email addresses, or full Stripe customer identifiers. Use unique `@example.test` member addresses and delete only local test data when finished.

| Scenario | Steps and acceptance evidence |
| --- | --- |
| Monthly joining | Create a disposable member and monthly plan in the local UI. Confirm checkout displays first monthly amount plus joining fee due now and monthly amount thereafter. In Stripe test mode confirm `mode=subscription`, both line items, and the Franchise test account. Before payment, verify no membership or gym access. Pay with Stripe's test card only; verify one customer, one subscription, one membership, one billing arrangement, and `gym_access` at both Rotherham and Carlton. |
| Existing identity | Retry the same open join and revisit the same Checkout URL. Confirm the same open Checkout is resumed, with one Stripe customer and no duplicate membership or charge. Separately verify an existing member account can view its membership without starting a new purchase. |
| Day/week passes | Purchase each pass using test mode. Confirm `mode=payment`, no recurring line item/subscription, no access before the signed event, then one membership with the configured 1 or 7 day end date and both venue entitlements. |
| Pending, failure, abandonment | Abandon Checkout; verify no access. Use Stripe test payment methods to produce a decline and an asynchronous outcome where supported. Verify no membership/access for unpaid outcomes, then verify retry starts a new generation and prior session events cannot activate it. |
| Signed event/replay | With Stripe CLI still running, confirm successful delivery for Checkout completion, subscription creation/update, and initial invoice. Resend a delivered event from Stripe CLI and verify no duplicate financial event, payment, membership, or entitlement. Confirm forged or stale signatures receive HTTP 400. |
| Renewal/failure/recovery | Use Stripe test clocks when available to advance a disposable subscription through renewal. Check paid invoice creates exactly one billing payment/obligation update; failed invoice records grace/attention state without extending paid coverage; successful recovery clears the matching suspension and advances coverage once. |
| Cancellation/refund | Cancel the disposable test subscription and verify the membership ends at Stripe's paid-through period end and access stops at expiry. Refund the initial test payment and verify reversal state prevents/withdraws access according to the membership access policy. |
| Isolation | Confirm the test Checkout and signed webhook use the Franchise test account. A Products & Services test account event/key must not create or update the membership. Verify a different local user cannot prepare, read, or modify the disposable user's join. |

Save the local Stripe event IDs and sanitized membership status as evidence. For failures, include the scenario, HTTP response, event type, and local join status only. Do not use Dashboard resend to a production endpoint; use Stripe CLI against `http://127.0.0.1:3000/api/webhooks/stripe`.

### Exact local environment inputs

The private file referenced by `R12_STRIPE_TEST_ENV_FILE` must define these four values and nothing from Production:

```sh
STRIPE_FRANCHISE_MODE=test
STRIPE_FRANCHISE_SECRET_KEY=sk_test_...
STRIPE_FRANCHISE_ACCOUNT_ID=acct_...
STRIPE_FRANCHISE_WEBHOOK_SECRET=whsec_...
```

`STRIPE_FRANCHISE_SECRET_KEY` and `STRIPE_FRANCHISE_ACCOUNT_ID` must belong to the same Madhouse Franchise test account. `STRIPE_FRANCHISE_WEBHOOK_SECRET` must be the temporary value printed by the currently running `stripe listen` command above. The runbook requires no Products & Services key, database credential, Vercel access, or paid service. The local runner supplies local Supabase URL/service credentials itself and explicitly disables other providers. Keep `STRIPE_FRANCHISE_LIVE_ENABLED=false` and `R12_GOCARDLESS_COLLECTIONS_ENABLED=false` in Production; neither is changed by this workflow.

At completion, attach this acceptance record to the release review and mark provider scenarios unverified if the corresponding test account capability (for example, Stripe test clocks) is unavailable. Unit tests and signed fixture coverage are not evidence of a completed Stripe-hosted payment.

## Why not the existing SQL CI harness?

`.github/workflows/validate-migrations-postgres.yml` uses a disposable PostgreSQL service and creates a minimal `auth.users` table plus JWT helper functions. It is appropriate for SQL/RLS fixtures but does not run GoTrue, PostgREST, browser Auth sessions, or a reachable Stripe receiver. The local stack plus Stripe CLI is the smallest no-subscription setup that tests those real boundaries together.
