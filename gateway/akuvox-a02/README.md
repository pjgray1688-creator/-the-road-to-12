# Akuvox A02/A02S R12 PIN verification

Gym-entry PINs accepted by the gateway are exactly six numeric digits. The
R12 access decision remains authoritative; existing QR credentials use their
separate opaque-token format. Shared Club station sign-in PINs are unrelated.

Use the local HTTPS gateway as the A02S's normal verification destination.
Do not configure the direct Vercel `GET /api/club/access/akuvox/...` route
with permanent member PINs: the PIN is part of the URL, and platform request
logs may retain query parameters. The gateway accepts that device-local GET,
keeps request logging disabled, and forwards the credential to R12 in an
authenticated HTTPS POST JSON body. The shared R12 decision RPC remains the
online authority. If R12/network is unreachable, the gateway uses only its
encrypted, previously authorized cache, capped at 24 hours.

## Trust boundaries

- Do not expose this process to the public Internet or put it behind a proxy
  that logs query strings. Akuvox sends its PIN in a URL query parameter, so
  URL/access logging must remain disabled on the gateway, reverse proxy,
  firewall and monitoring path.
- HTTPS is mandatory on both hops. The gateway refuses to start without a
  certificate and private key and uses normal Node TLS verification upstream.
  Do not turn off TLS certificate verification on the keypad. Before changing
  the A02S, confirm it accepts the gateway certificate chain, hostname and
  protocol on the installed firmware. If it cannot validate a trusted HTTPS
  certificate, stop and keep the existing access mode; do not downgrade to
  HTTP or install a certificate-validation bypass.
- Configure exact keypad source IPv4 addresses at the gateway and firewall,
  plus the configured device ID and Basic Authorization credentials. The
  exact source-IP check is an additional control, not a substitute for TLS or
  Basic auth. Do not use device ID as authentication.
- The gateway rate-limits all calls from the allowed keypad IP and suppresses
  reuse of a successfully accepted PIN for ten seconds in-process. It keeps
  only a one-way PIN fingerprint. Each forwarded request also gets a fresh R12
  nonce and timestamp, which R12 enforces. The Akuvox documentation does not
  describe a device-signed request nonce; therefore this is layered replay
  resistance, not cryptographic proof of request freshness. Keep the gateway
  on a protected LAN and confirm the final device request behaviour during
  commissioning.
- The gateway sends no Supabase/service-role credential. Its R12 device secret
  is a distinct per-device secret for the existing `club_device_access_decision`
  RPC path and is stored only on this trusted host.
- Keep Akuvox timeout at its documented three seconds. This bridge times the
  R12 request out after 1.8 seconds and denies on timeout. Keep the gateway on
  a wired, monitored LAN with outbound HTTPS to `app.r12.live` only.
- Do not enable the real relay until device firmware, HTTPS, Authorization
  Mode, URL templating and fail-deny behaviour are verified with the installer.

## Required configuration

Set these environment variables through the host's protected service manager;
never commit a populated env file:

| Variable | Purpose |
| --- | --- |
| `AKUVOX_TLS_CERT_FILE` / `AKUVOX_TLS_KEY_FILE` | TLS server certificate/key; certificate must be trusted by the keypad |
| `AKUVOX_BASIC_USERNAME` / `AKUVOX_BASIC_PASSWORD` | Existing protected local-gateway Basic credentials configured on the keypad; reuse, do not rotate or print them |
| `AKUVOX_ALLOWED_SOURCE_IPS` | Comma-separated exact static keypad IPv4 addresses |
| `AKUVOX_DEVICE_ID` | Exact hardware identifier emitted by the keypad as `{DeviceID}`; pinned in gateway configuration |
| `R12_DEVICE_ID` | UUID of the pre-registered Rotherham row in `club_access_devices` |
| `R12_DEVICE_SECRET` | Secret corresponding to that row's existing SHA-256 `secret_hash` |
| `AKUVOX_GATEWAY_PORT` | Optional HTTPS listener port; default `8443` |
| `AKUVOX_OFFLINE_CACHE_FILE` | Optional encrypted cache path. When set, successful online authorizations refresh credential-specific grants; without it, connectivity failures deny access. |

The Akuvox hardware identifier and R12 device UUID are separate values. Set
`AKUVOX_DEVICE_ID` to the exact identifier the installed keypad sends in
`{DeviceID}` (read the existing device configuration), and `R12_DEVICE_ID` to
the existing Rotherham registration UUID. The gateway accepts only an exact
match to its configured hardware identifier and forwards only that configured
R12 UUID. Reuse the current device secret from the protected gateway host; the
database stores only its SHA-256 digest and cannot return it. Do not provision
or rotate a device to recover a missing secret. The keyring/service-role
credential must never be installed on the keypad or gateway.

## Run and configure

Use a supported maintained Node.js LTS runtime. Start with:

```sh
npx tsx gateway/akuvox-a02/gateway.ts
```

For unattended operation, run this on an always-on dedicated on-premises
gateway (small fanless PC or supported single-board computer), not the staff
laptop. Start it as a system service at boot, restart after failure, run as a
dedicated unprivileged account, and monitor process/host health without
request logging. Protect the environment file and TLS key with owner-only
permissions. Reserve a static LAN address for the gateway; allow inbound
TCP/8443 only from keypad `192.168.1.161`; allow outbound TCP/443 only to
`app.r12.live`. Do not create a router/WAN port forward. Keep the gateway,
switch and router powered; a UPS is recommended.

### A02S commissioning values and route

The last confirmed firmware, `101.30.11.21`, is above Akuvox's documented
A01/A02 remote-verification minimum `101.30.10.128`. That confirms feature
availability, not HTTPS certificate acceptance on this particular unit.
Akuvox documents one HTTP command/URL field for customized third-party
verification and does not document a secondary verification URL or automatic
endpoint failover. Alternate DNS servers are DNS resolver fallback, not
verification-server failover. Keep one stable gateway address and rely on its
online R12 POST plus its bounded offline cache. A gateway host/power failure
still denies access; UPS and service restart reduce that risk.

After reserving an unused gateway LAN address and assigning its DNS name,
configure **Access Control → Relay → Third Party Integration** for customized
PIN remote verification, with the existing local Basic authorization values
and this URL template (substitute the gateway's real reserved hostname):

```text
https://<rotherham-gateway-lan-name>:8443/akuvox/a02/pin?pin={PINCode}&deviceId={DeviceID}&time={Time}
```

Configure `{DeviceID}` exactly as the existing keypad reports it and as
`AKUVOX_DEVICE_ID`; it is not the R12 device UUID. Keep the keypad at
`192.168.1.161` and router `192.168.1.1`. Do not assume an address for the
gateway: first check DHCP reservations and confirm a free address with the
site network administrator. Never place a PIN, password or device secret in
the URL template itself.

### Owner/admin provisioning procedure

1. Apply the reviewed additive device-admin migration through the normal
   controlled release process. Do not provision by direct table writes.
2. Apply `2026-11-14-rotherham-door-duration-request.sql` before using the
   Door Access duration controls. The R12 value is a requested relay hold
   duration; the UI does not send settings to the A02S. Only record the manual
   read-back after an owner/admin has viewed the device's saved value.
3. Sign in to Club as an active Madhouse owner or gym admin. Open Management →
   Venues & Settings (`/club/locations`) for the Madhouse organisation.
4. In **Akuvox gateway**, verify the displayed venue is Rotherham and inspect
   the existing registration without submitting any register/rotate action.
   Reuse its existing UUID as `R12_DEVICE_ID`. Separately read the keypad's
   existing `{DeviceID}` value as `AKUVOX_DEVICE_ID`; do not guess or derive
   one from the other.
5. Reuse the existing R12 device secret already held by the protected gateway
   configuration. It cannot be recovered from the database digest. If the
   existing secret is unavailable, stop and request an approved recovery plan;
   do not provision, rotate or generate credentials. Never send the secret to
   the installer or enter it into the keypad.
6. Leave the database device status and physical access mode unchanged. Do
   not configure the Vercel GET URL. With the current disabled/check-in-only
   state, R12 must deny unlocks; use this only to verify denial and safe
   transport without operating the relay. Any status or mode change requires
   separate approval.
7. After separate physical commissioning and approval, an owner/admin may use
   the existing `club_set_location_access_mode(organisation_id, location_id,
   'DOOR_CONTROLLED')` RPC to change the existing venue setting. No code in
   this preparation changes that setting. Revoke the device immediately from
   Club if the gateway is lost or compromised.

The A02/A02S relay's local **Hold Delay** is configured in its device
interface. Akuvox lists the unified HTTP API for A01/A02 from firmware
`101.30.11.131`, including configuration retrieval and relay monitoring/control,
but the available specification summary does not establish a supported
write-and-read-back operation for this exact Hold Delay setting. Therefore R12 stores a requested value only.
It remains **Not synchronized** until an owner/admin and installer manually
set and read back the matching relay value; R12's audited confirmation records
that manual check and does not poll the device. Do not interpret it as live
hardware telemetry.

The Akuvox relay Hold Delay controls relay activation duration. If the door
sensor / **Relock When Door Closed** option is configured, Akuvox documents
that a detected physical closure can relock before the Hold Delay expires.
The installer must verify relay mode, door sensor, relock behaviour, output
polarity and the maglock connection. No website timer can hold or release the
physical lock.

### On-site verification checklist (no relay operation)

1. Read back firmware, network address and current access mode; confirm the
   saved URL before any change.
2. On the gateway, check the certificate chain, matching DNS hostname, TLS
   handshake and system clock. On A02S, confirm HTTPS loads with verification
   enabled. If certificate validation details cannot be established, stop.
3. Start the gateway service and confirm only its startup health line appears;
   confirm request/access logging is disabled in the service manager, host,
   reverse proxy (none should be installed), firewall and monitoring agent.
4. While the device remains disabled or the venue remains `CHECKIN_ONLY`, send
   a deliberately invalid six-digit PIN from the keypad. Expect deny. Confirm
   logs contain no PIN, URL query, Authorization header, R12 POST body or
   response credential.
5. If an owner-approved decision test is authorised, use one existing staff
   member's own credential on the protected LAN and confirm the gateway sends
   an HTTPS POST to R12. With `CHECKIN_ONLY`, expect deny and verify no relay
   operation. Never copy the PIN into Vercel, a browser address bar, tickets
   or logs.
6. Isolate gateway outbound internet only. An uncached PIN must deny. A
   previously online-authorized PIN may be accepted only within its original
   membership dates and access hours and for at most 24 hours after last
   online authorization. Verify the cache is encrypted and mode `0600`, then
   restore networking and confirm online decisions resume. Do not test with a
   real unlock.
7. Restore saved settings and confirm physical access mode and relay state are
   unchanged. Written approval and an installer-led relay test are required
   before production activation.

## Network and power failure behaviour

- If the internet, gateway, or R12 decision service is unavailable, the
  gateway times out and returns a deny response. The software does not bypass
  membership, venue, access-window, device, or credential checks.
- If the keypad loses power or network connectivity, it cannot obtain a new
  PIN decision. Confirm the power supply and battery-backed runtime with the
  installer; runtime cannot be inferred from the software.
- A fail-safe maglock releases when its lock power is removed. Whether the
  installed battery keeps it energised, and how the supply is isolated by fire
  alarm or emergency controls, must be confirmed and physically tested by the
  installer/electrician.
- Fire alarm release, green exit button, and reception/manual release must
  operate independently of R12, the gateway, and internet connectivity. Do
  not rely on software for emergency egress or alter the wiring.

## Offline authorization status

The gateway has an optional encrypted, credential-specific offline cache. It
is active only when `AKUVOX_OFFLINE_CACHE_FILE` is configured on the gateway
host. R12 supplies the effective membership validity and access-window policy
only after an online allow; that credential's cache entry then expires at the
earlier of its policy end or 24 hours after that online decision. A later
online deny removes the entry. Unknown credentials, expired entries, invalid
policy, damaged cache/key material, and requests without an enabled cache
fail closed. The cache is refreshed on successful credential use; it is not a
bulk list synchronisation service, and Club cannot report its host-side
configuration or health.

An outage can still permit a previously allowed credential until its bounded
entry expires, so a revocation made after the last online decision may take
up to 24 hours to reach an offline gateway. Protect the host and cache file,
keep its clock synchronized, and use the online path to apply current policy.
The encrypted backup snapshot is for local file recovery, not a second access
authority. No emergency credential or permanent backdoor is configured. If
the cache is not deliberately configured and tested at the site, treat
connectivity failure as deny and do not claim offline operation.

Online attendance is already recorded by the authoritative R12 access-decision
transaction and its attendance trigger. It uses the actual registered device
location; the existing database deduplicates rapid retries and attendance
visits within its configured repeat window. An offline event queue is not
implemented, and no failed request is replayed as an unlock later.

## Access policy prerequisite

The R12 device decision remains authoritative: the registered device selects
the physical organisation/location, validates the device secret and nonce,
then resolves the existing PIN and membership projection. Home gym is not a
membership restriction; explicit entitlement location scopes still apply.
The current local single-window Off-Peak source only represents Monday–Friday
10:00–15:00 and is marked superseded for Production. It cannot represent the
approved overnight periods. The forward-only
`2026-11-14-madhouse-off-peak-access-windows.sql` migration adds the confirmed
Europe/London windows to the existing membership policy guard. Its prerequisite
is exactly one sellable `madhouse.membership.off-peak.v1` product rule; it fails
closed if that product rule is absent. Do not move Rotherham to
`DOOR_CONTROLLED` until the migration has been applied through release control
and the live decision path has been verified.

For a controlled release, first verify the migration prerequisites against the
live schema. Apply
`2026-11-14-madhouse-off-peak-access-windows.sql` only after confirming the
single sellable Madhouse Off-Peak product rule, then apply
`2026-11-14-rotherham-akuvox-device-admin.sql` and
`2026-11-14-rotherham-door-duration-request.sql`. Deploy the matching
application only after all three migrations complete successfully. If the
Off-Peak prerequisite is absent or ambiguous, stop and resolve that separately;
do not switch Rotherham to door-controlled mode. None of these migration files
has been applied by this preparation task.

Configure customized PIN integration using the A02/A02S variable spelling
published for this model, with a URL equivalent to:

```text
https://<trusted-gateway-host>:8443/akuvox/a02/pin?pin={PINCode}&deviceId={DeviceID}&time={Time}
```

Select Basic Authorization and configure the gateway credentials. Do not
configure the keypad with a public Vercel URL, HTTP URL, service-role key, or
R12 device secret. The `{Time}` value is accepted only as an unused diagnostic
parameter in this version; replay resistance is enforced for the gateway's
server-to-server request by R12's nonce/timestamp checks. Gateway authentication,
source-IP restriction and network controls protect the incoming keypad request.

## Simulated tests

From repository root, run:

```sh
npx tsx --test tests/akuvox-a02-gateway.test.ts tests/akuvox-device-provisioning.test.ts tests/akuvox-door-duration.test.ts tests/madhouse-off-peak-access-windows.test.ts tests/member-fast-gym-access.test.ts tests/member-pin-qr-access.test.ts
```

Tests use a mocked upstream. They never call Production, read a real PIN, or
operate a door.

## Commissioning checklist for installer

1. Record exact A02S model, hardware revision, firmware build and whether it
   meets A02 third-party PIN integration minimum `101.30.10.128`. Firmware
   `101.30.11.124` or later is required for the documented explicit success /
   failure response parameters.
2. Confirm customized third-party PIN mode and exact `{PINCode}` substitution.
3. Confirm installed firmware supports HTTPS with certificate validation and
   Basic Authorization. Do not proceed over plaintext HTTP or with TLS
   verification disabled. If unsupported, stop for a separately reviewed
   secure network design; do not send PINs over an untrusted network.
4. Assign a static DHCP reservation to the keypad and provide its IP, gateway,
   subnet/VLAN and DNS/time configuration to the R12 operator.
5. Confirm the Off-Peak product rule and live time-window guard before the
   Rotherham mode can be changed. The approved policy is Mon–Fri 10:00–15:00
   and 22:00–03:00 across the following calendar day, with no Saturday night,
   Sunday, or Monday 00:00–03:00 access. Times are Europe/London local time.
6. Use the Club owner/admin flow to register the disabled Rotherham device;
   verify its organisation, location and UUID. Keep the one-time secret on the
   gateway host only.
7. Install the gateway host on the trusted LAN, install a trusted TLS
   certificate, restrict inbound firewall access to the keypad IP and outbound
   access to `app.r12.live:443`, and verify logs do not include query strings.
8. In the Akuvox interface, set Relay A Hold Delay to the R12 requested value
   (default 5 seconds), check the installer-selected monostable/door-sensor
   behavior, read the saved value back, then record that manual read-back in
   Club. This is not remote synchronization.
9. Test first with relay disabled and a dedicated test member in an approved
   non-production environment: valid active entitlement, invalid PIN, expired
   membership, wrong venue, disabled device, gateway down, backend timeout,
   bad Basic credentials and stale/repeated calls. Confirm every failure denies.
10. With the installer present, conduct real entry tests only after explicit
   operational approval. Confirm unlock/audit result and inspect mechanical
   release, exit button and fire-system behaviour independently. This software
   does not configure or override any physical safety circuit.
11. Keep the existing QR system unchanged. Record rollback steps: disable the
   Akuvox third-party integration/relay path and use the existing approved
   entry process. Never alter the member's existing R12 PIN.

The manufacturer documents PIN forwarding as `{PINCode}`, Basic/Digest
authorization options and a JSON `isvalid` response. Its public article's
sample URLs use HTTP; HTTPS support for the installed device must be confirmed
before this gateway can be used.
