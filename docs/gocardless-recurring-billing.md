# GoCardless recurring membership billing

This worker is disabled unless `R12_GOCARDLESS_COLLECTIONS_ENABLED=true`. It can collect only R12-created obligations whose venue account is explicitly bound to Carlton or Rotherham. Existing externally managed arrangements remain unbound and cannot be claimed. It does not activate memberships and never calculates amounts from a browser request.

## Required server configuration

- `GOCARDLESS_CARLTON_ACCESS_TOKEN`, `GOCARDLESS_CARLTON_WEBHOOK_SECRET`, `GOCARDLESS_CARLTON_ENVIRONMENT`
- `GOCARDLESS_ROTHERHAM_ACCESS_TOKEN`, `GOCARDLESS_ROTHERHAM_WEBHOOK_SECRET`, `GOCARDLESS_ROTHERHAM_ENVIRONMENT`
- `R12_GOCARDLESS_COLLECTIONS_ENABLED` (leave unset/false until collection creation is separately approved)
- `SUPABASE_SERVICE_ROLE_KEY`
- `R12_BILLING_WORKER_SECRET` (or the existing `CRON_SECRET` fallback)

All provider values are server-only. The worker fails before claiming work unless both venue accounts have separate valid tokens and explicit `sandbox` or `live` modes.

## Scheduler

Invoke `GET /api/internal/membership-billing-worker` with `Authorization: Bearer <R12_BILLING_WORKER_SECRET>`. The repository schedules it daily at 06:00 UTC (`0 6 * * *`) to remain compatible with Vercel Hobby. Because obligations are monthly, daily polling preserves the due-collection and idempotency rules, but a newly due collection can wait until the next run (up to about 24 hours). If the operating policy requires faster collection initiation, use a scheduler with a more frequent cadence before launch; do not change the billing rules to compensate. Configure the schedule only after the migration and secrets have been reviewed and applied.

The route processes at most 25 obligations per invocation. New GoCardless submissions are claimed within ten calendar days of the verified due date and send that exact date as `charge_date`; the provider response date is reconciled and any adjustment blocks further scheduling for review. Previously claimed ambiguous network/provider failures resume with the same logical obligation and provider idempotency key, including after the planned submission window. The ten-day buffer is designed to preserve the Bacs three-business-day advance notice window. Confirm GoCardless payer notifications are configured for each creditor account before activation.

## Provider webhook

Register this URL separately in both GoCardless accounts, with each account's distinct signing secret:

`POST /api/webhooks/gocardless`

Enable payment and mandate events. Payment events reconcile pending, confirmed/paid, failed, cancelled, charged-back and provider-retry states. Mandate failed, cancelled, expired or replaced events block new collections and expose an action-required state; the existing hosted mandate flow provides the replacement path.

The account-binding migration is `supabase/migrations/2026-12-01-gocardless-account-routing.sql`; the event-observation migration is `supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql`. The pending worker migration is `supabase/migrations/2026-12-02-gocardless-recurring-collections.sql`; it must be reviewed and applied deliberately after the account-binding migration. It no longer seeds obligations for existing arrangements and only claims account-bound R12 obligations. Keep the worker switch off during provider setup. Do not point local tests at a real GoCardless environment.
