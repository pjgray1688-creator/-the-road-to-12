# Madhouse Rotherham Akuvox cloud verification

This is the recovered, non-secret Worker source and configuration from
`~/Downloads/r12-akuvox-cloud`. The user reports that its deployment is the
currently configured Rotherham endpoint
`https://r12-rotherham-door.pjgray1688.workers.dev`; this repository copy has
not been compared with a Cloudflare deployment hash. No Worker secret or
member PIN is included here.

The deployed flow accepts the A02S HTTPS GET, checks the exact hardware ID,
gym public IP and a separate high-entropy gateway token, applies a Durable
Object replay/rate guard, then sends the credential to R12 in an authenticated
HTTPS POST body. Only an affirmative R12 unlock decision can return valid.
Errors, invalid credentials and upstream timeouts fail closed. The R12 access
decision remains authoritative for current membership, payment/grace,
entitlement, schedule and revocation state. Worker logs, invocations, traces
and issue capture are disabled and query redaction is configured. The incoming
Akuvox request still places the PIN in a URL; disabling observability reduces
exposure but cannot prove Cloudflare's infrastructure never records request
metadata. Never enable request logging, traces, tailing or URL analytics.

Rotherham's reported supervised tests on 28 December succeeded for two valid
PINs, denied `000000`, released the relay, and preserved exit-button operation.
This task does not change the deployed Worker, its secrets, the live keypad URL
or access mode. The configured endpoint has no offline cache.

## Offline fallback assessment

The commissioned A02S firmware is `101.30.11.21`. The recovered commissioning
notes and the available firmware configuration expose one remote verification
URL. They do not establish automatic secondary URL failover. A DNS resolver's
secondary server is not application endpoint failover. Treat automatic
failover as unsupported until Akuvox documents and the installed unit
demonstrates it.

An optional HP-laptop fallback is not automatic while the keypad points at the
Worker. The existing repository gateway in `gateway/akuvox-a02/` already
implements a protected local HTTPS endpoint and an AES-256-GCM cache of
successful authorizations. Cache entries are capped at 24 hours and retain the
last synchronized membership expiry and access schedule; PINs are represented
by one-way fingerprints. It falls back only on network/upstream failure and
denies when no current cached grant applies. The access-decision endpoint
returns the policy used to populate that cache. This implementation has not
been installed or tested at the physical site.

The smallest laptop-independent offline design is one monitored, always-on
on-site gateway as the A02S's single verification destination. The gateway
uses HTTPS on the LAN, forwards each live check to R12 using HTTPS POST, and
uses the bounded encrypted cache only if the upstream is unreachable. The
existing Worker cannot be an automatic secondary endpoint. A local gateway
host or power failure still denies entry; a UPS, service restart and health
monitor reduce that risk. Do not add a router port-forward.

Before a separately approved on-site cutover, an installer must verify that
the A02S validates the local gateway TLS chain/hostname on this firmware, that
the existing device Authorization mode and URL substitutions are understood,
and that a failed TLS check denies rather than downgrades. Then test valid,
invalid, expired/revoked, schedule-restricted, upstream-down and cache-expired
PINs with the relay supervised. Keep the currently working cloud URL unchanged
until the gateway route passes these tests and an immediate rollback value is
recorded. Do not put real PINs in a test URL or output any credential.

## Local checks

Run `node --test workers/r12-rotherham-door/worker.test.mjs` for the recovered
Worker's mocked request tests. These do not verify Cloudflare configuration,
provider log retention, TLS behavior on the keypad, or physical access.
