# Madhouse membership agreement and onboarding acceptance

Scope: agreement publication, existing-member account linking, and new-member email-verified joining. This is an execution checklist for the isolated branch `fix/madhouse-onboarding-launch-final`; it is not an approval to open public joining, send member invitations, migrate collections, or enable physical doors.

## Approved agreement inputs

- Approver: Keenan Freer, 13 December 2026.
- Version: `2026-12-14-v1`.
- Effective date: 14 December 2026.
- Public agreement: `https://madhousegym.online/terms`.
- Privacy notice: `https://madhousegym.online/privacy`.
- The complete agreement body is published from the approved text and configured verbatim. Its UTF-8 SHA-256 is `58d52ea0598cc1ced6d38ce1305f1b9d8a5b8b522bcbdda1284271d77f2fe011` (10,452 bytes). Formatting markers in the approved input (`#`, `##`, `###`, `**`) are rendered as headings/bold text; the stored source string is hashed and retained unchanged.
- The exact approved clause states: “In accordance with Madhouse Gym's insurance requirements, all members under the age of 18 must be accompanied and supervised by a responsible adult aged 18 or over throughout their visit during unstaffed hours.” The supervising adult must be authorised and remain present throughout.

## Production application configuration

Apply `supabase/migrations/2027-03-28-madhouse-join-otp-rate-limit.sql` and then `supabase/migrations/2027-03-29-madhouse-public-join-optional-home-gym.sql` to the Madhouse Production database before deploying this application change. The first creates a private, service-role-only persistent limiter. The second preserves the optional home-gym preference while retaining strict validation when a location is selected. The application fails closed when the limiter migration, trusted client IP header, or secret is unavailable.

Set the following server-side Production variables in the existing R12 Vercel project and redeploy:

| Variable | Required value |
| --- | --- |
| `MADHOUSE_MEMBERSHIP_TERMS_VERSION` | `2026-12-14-v1` |
| `MADHOUSE_MEMBERSHIP_TERMS_URL` | `https://madhousegym.online/terms` |
| `MADHOUSE_MEMBERSHIP_TERMS_CONTENT` | Full exact approved agreement text, including the supervision clause; UTF-8, at most 60,000 bytes |
| `MADHOUSE_PRIVACY_NOTICE_URL` | `https://madhousegym.online/privacy` |
| `R12_MADHOUSE_JOIN_OTP_RATE_LIMIT_SECRET` | Unique server-only random secret, at least 32 bytes; create through the approved secret manager |
| `R12_APP_BASE_URL` | `https://app.r12.live` |
| `R12_EMAIL_PROVIDER` | `smtp` |
| `MADHOUSE_APPAREL_EMAIL_FROM` | `contact@madhousegym.online` |
| `MADHOUSE_APPAREL_EMAIL_FROM_NAME` | `Madhouse Gym` |
| `R12_EMAIL_TEST_RECIPIENTS` | Include `contact@madhousegym.online` for the controlled SMTP test |
| `MADHOUSE_PUBLIC_JOINING_ENABLED` | Keep unset or `false` until a separate launch decision |
| `R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED` | Keep unset or `false` |
| `R12_MEMBER_ACTIVATION_EMAILS_ENABLED` | Keep unset or `false` |

The existing Madhouse SMTP profile is `MADHOUSE_APPAREL_SMTP_HOST=mail.spacemail.com`, port `465`, implicit TLS (`MADHOUSE_APPAREL_SMTP_SECURE=true`), with its existing username/password secrets. Preserve those secrets and the separate R12 `SMTP_*` profile. Do not set `R12_EMAIL_PROVIDER=mock`. Supabase Auth confirmation must remain enabled; OTP verification must not be disabled. Configure the Auth email OTP expiry to 10 minutes and retain the Auth verification endpoint's configured rate limit.

The agreement reader requires all four agreement/privacy values and returns no agreement if any are missing or invalid. The join start action and database RPC bind the accepted version, URL, privacy URL, and SHA-256 of the displayed text. After successful payment, the server stores the complete agreement in `club_madhouse_join_agreement_snapshots`; database triggers reject update/delete, and the welcome worker sends only a matching snapshot. The new-member join flow records consent; existing-member activation does not collect or impose this new agreement.

## Controlled Production SMTP acceptance

Acceptance evidence: the Madhouse Apparel SMTP test arrived in the Madhouse inbox at 20:43 UTC on 13 December 2026. Confirmed sender name `Madhouse Gym`; sender address `contact@madhousegym.online`. Do not repeat this test.

The blocked invitation preview attempt was caused by `contact@madhousegym.online` missing from `R12_EMAIL_TEST_RECIPIENTS`. Production now retains `peter@r12.live` and includes the fixed address. This allowlist is only for the protected test-email form; it does not enable invitation sending.

1. For the next authorised application deployment, confirm the deployed app commit, the four agreement variables, SMTP profile, `R12_EMAIL_PROVIDER=smtp`, `R12_APP_BASE_URL`, and allowlist entry above. Current Vercel Production variables have been staged; no Production application redeploy was triggered in this work.
2. Sign in as an authorised Madhouse staff manager with `staff.permissions_manage`.
3. Open `https://app.r12.live/club/staff/email-preview?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb`.
4. The Madhouse Apparel SMTP sender test already succeeded at 20:43 UTC on 13 December 2026. Do not select **Send Madhouse Apparel test email** again.
5. The sender verification variable has now been deliberately set to `MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED=true` for the next deployment. This does not change the separate bulk-invitation, member-activation, public-joining, payment-collection, or door-access gates.
6. After the next R12 application deployment, send exactly one allowlisted **sample Madhouse member invitation** to the fixed test recipient `contact@madhousegym.online` using the sample invitation control. Confirm arrival, sender name/address, combined left-aligned logo, “Madhouse joins R12” headline, preserved invitation text, app download links, activation instructions and approved door-access wording. This is a test email only; do not select or send a genuine member invitation.
7. If a later provider issue occurs, use the safe diagnostic code and provider dashboard. Never expose SMTP credentials or OTP values in logs.

## Acceptance checklist

### Public agreement and joining link

- `https://madhousegym.online/terms` returns HTTP 200, displays version `2026-12-14-v1`, effective date 14 December 2026, the complete exact approved wording, and the under-18 supervision requirement. Check at desktop and narrow mobile widths; long clauses wrap without horizontal scrolling and links are keyboard accessible.
- `https://madhousegym.online/privacy` returns HTTP 200. Its URL is the exact privacy URL used at the agreement acceptance prompt and in the email snapshot.
- `https://madhousegym.online/membership` exposes a visible agreement link beside membership/joining options. The site joining CTA continues to the configured R12 journey.
- With public joining still disabled, `https://app.r12.live/join/madhouse-gym` is unavailable to public visitors and `POST https://app.r12.live/api/public/madhouse/join/otp` returns 404. Do not turn on the Production flag to exercise the flow.

### Existing Madhouse member invitation and activation

- Staff preview: `https://app.r12.live/club/members?org=fa44592a-1593-4ad3-a621-63a4a4bcbceb`. Preview remains read-only. Validate only a disposable, uniquely identified test record in an isolated environment; do not queue a Production campaign.
- The invitation points to `/member-hub/activate?invitation=<id>#token=<secret>`; the single-use token is not stored in plaintext and expires after seven days. Resending is explicit, rate/campaign bounded and idempotent. Delivery errors are safe to retry; an interrupted user can reopen the same valid link.
- New account and existing-account sign-in both require a verified Auth email exactly matching the eligible Madhouse record. Wrong email, shared/ambiguous address, expired or replayed invitation, and a record linked elsewhere all fail closed to staff review.
- A successful claim links the exact existing customer and active membership. Verify unchanged product, status, start/end dates, payer, payment method, obligations, payment authority, and history; no customer, membership, entitlement, subscription, mandate, charge, or new agreement acceptance is created. Do not proceed to collection takeover or door activation.

### New-member OTP registration and checkout

Validate in the isolated Preview/test Supabase project with disposable allowlisted addresses only. The Production gate remains off.

- Start at `https://app.r12.live/join/madhouse-gym`. Verify new members can choose a membership, review the full agreement and privacy notice, optionally select an active home gym, and supply the required contact, address, emergency-contact and health declaration details.
- Before checkout, display the contracting entity and business disclosures: Madhouse Franchise Limited, company number 17383077, registered office at Madhouse Gym, Greasbrough Street, Rotherham, South Yorkshire, England, S60 1RF.
- OTP endpoint: `POST https://app.r12.live/api/public/madhouse/join/otp`. A valid request sends a six-digit code; wrong origin, malformed/oversized input and non-allowlisted Preview addresses are rejected. Resend is blocked in the interface for 60 seconds and the persistent limiter allows at most 3 sends per email per 15 minutes, 10 per email per hour, and 10 per IP per 15 minutes. The 4th email request or 11th IP request in the active window returns 429. Missing limiter migration, secret, or trusted `x-real-ip` returns 503 before Auth/SMTP work.
- Enter a valid code to verify email and continue. Wrong code is rejected; an expired code displays recovery guidance; replay is rejected by Auth. Supabase email confirmation remains on and the Auth verify endpoint remains rate-limited. Requesting a fresh code works after the limits permit it. Password and OTP are not stored in session recovery data.
- Refresh or interrupt after verification. The selected product and non-secret form progress restore; the verified account session remains authoritative. Resume the same join request without creating duplicate customers, memberships, or charges. Changing email requires re-verification.
- Submit with the required terms/privacy acknowledgements and, where required, optional marketing choice. Confirm the stored agreement digest equals SHA-256 of the exact UTF-8 content displayed, acceptance timestamp is present, and a one-time immutable snapshot is recorded for the request. A modified or missing agreement/hash is rejected.
- Checkout must match the selected current membership and price. Recurring payment authority is created only by the explicit provider checkout consent. Membership activates only after provider confirmation and fulfilment. Verify success, cancellation, retry and interrupted checkout recovery do not create duplicate charges or memberships; the welcome message contains the entire accepted agreement snapshot and the exact version/URL/privacy link.
- Verify no path to completed onboarding bypasses verified email, required agreement/privacy acknowledgement, or successful payment for paid products. Rejected/expired attempts never create an active membership or entitlement.

## Operational release boundary

This branch only prepares implementation and acceptance. Do not enable public joining, send bulk or genuine-member invitations, take over existing collections, alter pricing/payment authority, or activate physical doors. Production acceptance of new-member checkout requires a separate explicit launch window and approval.
