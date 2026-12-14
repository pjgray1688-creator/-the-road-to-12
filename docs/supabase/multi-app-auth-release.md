# Multi-app authentication release actions

These are reviewed configuration actions. They are not performed by the web deployment or a database migration.

## Supabase URL configuration

- Set **Site URL** to `https://app.r12.live`.
- Add `https://app.r12.live/auth/callback**` to **Redirect URLs**.
- Add `https://app.r12.live/account/reset**` to **Redirect URLs**.
- Retain only intentional local/preview patterns. For local testing, use `http://localhost:3000/**`. For Vercel previews, use the narrow team pattern rather than a global hostname wildcard.
- Do not add the custom iOS schemes as Supabase redirect targets. Verification is completed on the HTTPS origin; the continuation page may then open an already-registered app scheme.

An unallowlisted `emailRedirectTo` is silently replaced by the Supabase Site URL, which is why affected confirmations landed on the Training home page.

## Confirm-signup email

In **Authentication → Email Templates → Confirm signup**, set the subject to exactly:

```text
Your R12 verification code
```

Set the body to the complete HTML in [`supabase-confirm-signup.html`](./supabase-confirm-signup.html). It intentionally uses the shared R12 Training app icon and `{{ .Token }}`, with no confirmation URL, Club emblem, app-specific label, or repeated wordmark. Keep the hosted Email OTP length at **6 digits**. The normal web and native WebView registration entry points share `/account`; once `signUp` succeeds, that page immediately navigates to `/account/verify` and the customer enters the code there. The browser verifies it using `verifyOtp({ email, token, type: "signup" })`, then continues to the already validated app destination. Resend uses Supabase Auth's signup resend operation and the application applies a 60-second cooldown. The old `/auth/confirm` route remains only for confirmation links already issued before the template change and unrelated explicitly link-based workflows.

After saving the hosted template, test a fresh registration from the normal R12 welcome screen and confirm the message contains a six-digit code and no clickable confirmation link. Repeat from each app context to verify the in-form continuation destination. Supabase OTP length configuration alone does not replace the Confirm signup email body; both need to agree.

## Password policy

After deploying the release, in **Authentication → Sign In / Providers → Email**, set minimum password length to **12** and password requirements to **lowercase + uppercase + numbers + symbols**. The application enforces the same requirements on new registration, reset, staff password changes, invitation activation, and controlled joining; sign-in remains unchanged. Do not require existing users to reset passwords solely because this setting changes. Test one accepted password and one rejection for each missing character class before opening new registrations.

## Reset-password email

After the web revision containing the click-gated recovery route is deployed, replace the hosted **Reset Password** body with [`supabase-reset-password.html`](./supabase-reset-password.html). The template deliberately uses `.TokenHash` with `type=recovery`, not `.ConfirmationURL`, and hard-codes the canonical `https://app.r12.live` origin so a stale Supabase Site URL cannot send customers to a Vercel hostname. `.RedirectTo` carries the application's already validated `app` and `next` context and is URL-encoded as one parameter.

Supabase documents `.RedirectTo` as the request-specific reset redirect, but its hosted single-template system exposes it as an opaque string and does not document substring/URL parsing helpers for safe conditional branding. Permanent `.Data.origin_app` is user metadata and can describe the app where an old shared account was created rather than the app making this reset request. The dependable template is therefore platform-neutral R12 branding; the request-specific `.RedirectTo` selects the correct branded landing page for Training, Club, Coach or Glow Zone. Do not claim dynamic per-app email branding unless Supabase adds a documented request-scoped template variable or separate recovery templates.

The first request does not call Supabase Auth or consume the token. The reset route moves the hash out of the query string, sets private/no-store and no-referrer response headers, and shows the product-branded continuation page. Only the person's explicit **Continue to reset password** action calls `verifyOtp`; password fields remain unavailable until the returned session and server-validated user agree. Deploy the page before activating this template so issued links never target an older implementation.

## Database changes to review and apply

Apply through the normal migration runner after review and preflight—never by pasting into production blindly:

1. `2026-10-20-account-deletion-requests.sql` (currently omitted from the old ordered manifest; required for deletion request/status RPCs).
2. `2027-01-21-glow-customer-self-registration.sql` (verified-email exact-match linking or standalone Glow Zone customer creation; no membership/access/credit grant).

The `2027-01-21` name is an ordering identifier, not a claim that the change was deployed on that calendar date. The existing manifest already runs through `2027-01-20`; this file takes the next slot so it cannot run before `club_customers`, `club_audit_events`, profile names, `club_location_service_hours`, and the existing Glow read/pricing boundary. No existing migration or function uses `club_glow_ensure_customer`.

Before running anything, query `public.r12_schema_migrations` and confirm the checksums of every recorded predecessor. The Glow migration requires the manifest chain through `2027-01-20-glow-zone-pricing-and-account-read.sql`; do not apply it alone to a production schema that is missing intermediate entries. Preflight `to_regclass` for `club_organisations`, `club_customers`, `club_audit_events`, `club_location_service_hours`, and `profiles`, plus `to_regprocedure` for the existing public-organisation and Glow account-read functions. The migration is transactionally applied by the runner, uses a safe `search_path`, verifies `auth.uid()` and confirmed email, refuses missing/ambiguous/already-owned matches, preserves existing customer and membership rows, writes only the customer link or a new standalone customer plus an audit event, and grants execution only to `authenticated`.

The deletion migration is independent of Club membership/payment tables and is already in the runner's atomic list. Its request tables have RLS enabled with no direct client table grants. The own-status RPC scopes by `auth.uid()`; submission/list/processing RPCs require the service role. It records and audits a queue but does not delete an Auth identity or application data.

After each migration, confirm its checksum and success in `public.r12_schema_migrations`, then run the non-mutating RPC privilege checks. Use disposable test accounts for the mutation tests described in the release checklist.

## Business boundaries and deletion compliance

- One Supabase identity is the shared R12 account. App context changes branding and the safe return destination; it does not create four identities.
- Club staff access is an organisation role/capability assignment controlled by authorised management. Suspending it must not remove the Auth identity or alter `club_memberships`, membership holders, billing obligations or provider agreements.
- Gym membership cancellation is a separate audited Club workflow. It requires authorised membership and payment-provider operations plus confirmation; this release adds no GoCardless or cancellation behaviour.
- Account deletion currently records an authenticated, reverified request in a restricted operator queue. The operator can record review and attest that eligible data was processed elsewhere, but the repository has no executor that erases/anonymises all eligible application data and removes the Supabase Auth user.
- Therefore Apple submission remains blocked until an accountable operator, complete data inventory, approved retention schedule, repeatable deletion/anonymisation procedure, Auth-user deletion step and out-of-band completion confirmation are operationally verified. Manual processing can comply, but a queue plus unchecked attestation cannot by itself demonstrate deletion.

## Post-deployment release checklist

Run these checks only after the reviewed migrations and Auth settings above are present in the target environment:

- Register a disposable address from Training, Club, Coach and Glow Zone. Confirm each email contains a six-digit code (no confirmation link) and in-form verification returns to the correct product.
- Open one confirmation link twice and open one deliberately expired link. Confirm both fail safely with branded recovery guidance and no unrelated navigation.
- Confirm the verified browser session continues automatically. From a different browser/device, confirm the web and native continuation choices lead to the originating product and allow normal sign-in.
- Sign in as an existing Madhouse-linked customer and confirm the customer, membership, minutes and activity remain attached.
- Sign in as a new Glow Zone customer and use **Set up Glow Zone**. Confirm a standalone customer is created without a gym membership, access grant, credit or payment record.
- Submit deletion for one disposable account in each brand with a wrong password, a missing `DELETE`, and valid credentials. Confirm failure states reveal no account details; confirm valid requests are idempotent and visible only to that account.
- Process the disposable deletion requests through the authorised retention workflow. Confirm retained transaction/audit records are preserved or anonymised according to policy, and confirm no other identity, membership or subscription is changed.
- Confirm a shared account can still enter each product for which it is authorised. Account deletion is shared-account deletion; it is not gym-membership cancellation and must not silently cancel an active subscription.

## iOS

The web/backend release fixes branding, redirect safety, callbacks, account setup and deletion. A new binary is required only for the native tab restoration fix in `RouteWebScreen.swift`; it makes a tab redirected to Account reload its intended Home/Use/Buy destination after authentication. Existing builds still receive the web fixes but can retain a redirected page in a tab until it is manually reloaded.

## Exact release sequence

1. Integrate commit `d9d52a5` plus the final review commit into the intended release branch, resolve against its current head, rerun focused auth/deletion/migration checks, then push that release branch. Do not merge directly to production without review.
2. Read the production migration ledger and schema preflight. Apply every missing manifest entry in order through the reviewed runner; specifically verify the deletion migration and the complete predecessor chain before the `2027-01-21` Glow migration. Verify checksums, function owners, grants and RLS after application.
3. Add the production Site URL, narrow callback/reset redirect allowlist and custom SMTP settings in Supabase. Prepare the tested conditional confirmation subject/body, but do not activate a template that links to `/auth/confirm` until that route is deployed, unless registrations are paused for the change window.
4. Deploy the reviewed web commit. Verify `/auth/confirm` and `/auth/verify` on production, then activate the email template immediately and send one message for each app context. Verify sender authentication and that tracking does not rewrite links.
5. On physical iPhones, test the existing TestFlight builds against production: four-app registration/verification/return, expired and replayed links, restored sessions, existing linked customer, new Glow customer, deletion submission/failure/status, and cross-app shared-account effects.
6. Because existing iOS builds can retain a redirected Account page in a tab, archive all affected iOS targets from the integrated commit, complete unsigned/release validation and App Store metadata review, then submit new builds only after the physical-device matrix passes.
7. Run Android configuration validation and build all four Android variants from the same web revision. On physical/emulated Android, repeat registration, App Links/web callback, session restoration, Glow navigation and deletion regressions before promotion.
