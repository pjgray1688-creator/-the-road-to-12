# Active Sports website sync configuration

R12 now has a bounded, read-only HTTP session foundation and a validated full-snapshot persistence boundary. The session uses same-origin HTTPS requests only, at most 80 GET/login requests per run, a 500 ms request gap, 15-second request timeout, 2 MB HTML limit, bounded GET retries, in-memory-only cookies and no logging of credentials or cookies. It parses the public numeric `preview.asp?id=` product link, and recognizes only explicit availability labels. Empty, unknown, failed, or changed pages cannot become an unavailable stock value.

The active supplier website is a classic ASP trade portal. Its actual authenticated form fields, page selectors, pagination, variant identifiers and price/pack/VAT representation have not been validated from an authorized trade session. The concrete Active Sports page adapter, twice-daily cron wiring, manual refresh action, last-success database field, and homepage Actions failure notifier therefore remain disabled/unconnected. No environment variables are needed until the actual adapter has been verified. Existing supplier catalogue CSV import is the current fallback.

## Peter’s configuration when trade access is ready

1. Obtain a trade login from Active Sports and written confirmation that R12 may perform scheduled read-only catalogue checks at the requested frequency. Confirm request rate, session rules, IP constraints, MFA/CAPTCHA behavior, catalogue pagination, stable product/variant keys, pack/case unit, VAT basis, and how special offers/discontinued products are identified. An official supplier API is optional and is not required by R12.
2. Give the engineering owner one public category URL and a redacted, authenticated sample page or test-account access by an approved secure method. Confirm a product with multiple flavours, one unavailable variant, a special offer, and one trade price. Do not send a password, cookie, or unredacted account page in email/chat/tickets.
3. The engineering owner will map those examples to the existing `club_supplier_products` identifiers and `prepareActiveSportsImport` contract. A missing or ambiguous variant key remains a review error; page absence will never discontinue or mark products unavailable.
4. After adapter tests and a read-only preview pass, Peter enters these Vercel Production variables under **Project → Settings → Environment Variables** (Production scope only):
   - `ACTIVE_SPORTS_TRADE_USERNAME` — sensitive value.
   - `ACTIVE_SPORTS_TRADE_PASSWORD` — sensitive value.
   - `ACTIVE_SPORTS_WEBSITE_AUTOMATION_AUTHORIZED=true` — only after the written supplier permission is recorded.
   - `ACTIVE_SPORTS_WEBSITE_SYNC_ENABLED=true` — only after the preview, parser coverage, and failure-notification checks pass.
5. Keep the flag unset/off until the endpoint is connected to the existing catalogue reconciliation RPC and last-good snapshot/audit history. Review the configuration screen’s presence check without revealing any secret values. The session cookie remains memory-only for each sync run.

## Release validation after adapter connection

- Twice daily, Tuesday before noon London time, and Saturday before 08:00 London time, fetch category pages with bounded pagination and rate limits.
- Validate the whole snapshot, unique mapped variant identities, explicit availability, GBP trade cost ex VAT, VAT rate, pack size and observed time before one atomic catalogue apply. Do not set discontinued products by omission.
- Persist last successful sync time, source page, stock/cost change history and recalculated margin in the existing Active Sports catalogue path. On any error, retain every last-known-good value and create an actionable homepage Action for Peter and Keenan.
- Verify request/parse errors do not leak response bodies, account details, passwords or cookies to logs. Exercise timeout, 401/login expiry, 403, 429, 5xx, redirect to another host, empty catalogue, duplicate variant, unknown stock and malformed price cases.
- CSV import remains available for a manual recovery and does not count as automated sync.
