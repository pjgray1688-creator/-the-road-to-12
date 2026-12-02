# Customer orders and supplier fulfilment release

This release adds an operational order read model, customer-order cancellation handling, partial receipt and allocation controls, and per-item collection completion. Stripe checkout, payment recording, webhook contracts, and stock movement RPCs are unchanged.

## Reviewed SQL artifacts

- Migration: [`2026-12-02-club-customer-orders-workflow.sql`](../../supabase/migrations/2026-12-02-club-customer-orders-workflow.sql)
- SHA-256: `4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89`
- Independent read-only postflight: [`2026-12-02-club-customer-orders-postflight.sql`](../../supabase/deployment/2026-12-02-club-customer-orders-postflight.sql)
- Ledger registration (after postflight): [`2026-12-02-club-customer-orders-ledger-registration.sql`](../../supabase/deployment/2026-12-02-club-customer-orders-ledger-registration.sql)

Apply only after reviewing the actual target's `r12_schema_migrations` ledger and the deployed definitions for customer orders, supplier demand, receipts, and venue capability checks. The migration is additive/replaces read RPCs and installs a trigger; do not infer that it ran from this repository or its manifest. Apply the migration, run the independent postflight, then register the exact checksum. The ledger script does not execute the migration.

## Operational coverage

Customer orders are shown in `/club/orders`; financial and unsuccessful payment attempts remain behind the history selector. Consolidated supplier demand is in `/club/shop/supplier-orders`. Staff with supplier receiving permission can record partial deliveries and allocate arrivals back to paid customer orders. Ready demand lines can be placed on the collection shelf and individually marked collected, allowing an order to be partially fulfilled while other lines remain outstanding.

Refunded or cancelled orders retain their supplier demand and batch history while leaving active purchasing and collection queues. Existing supplier-demand creation remains gated by paid order status and idempotent by order item. Supplier schedules remain supplier-configured; no purchasing weekday is hardcoded.
