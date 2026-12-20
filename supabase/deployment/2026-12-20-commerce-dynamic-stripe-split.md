# Commerce dynamic Stripe split correction

Forward migration: `supabase/migrations/2026-12-20-club-commerce-dynamic-stripe-split.sql`

SHA-256: `541c837519bbf7457236723f1c4979b74a911ed64d10ed04a378db1881432a9b`

Apply this migration once to the reviewed Production schema before deploying the
matching application commit. It alters only the two existing Madhouse Stripe
split RPC definitions and their authenticated grants. It does not change product
rows, merchant assignments, Stripe configuration, membership billing or webhook
handlers. The transaction has guarded function-definition replacements and
postflight checks; it aborts on a definition that does not match the reviewed
installed functions.

The order creation RPC remains authoritative for catalogue subtotal, promotion
discount, and final payable total. The split RPCs validate that arithmetic and
use the discounted payable amount for the card leg. Stripe `price_data` remains
the provider's existing dynamic fallback when a product has no Stripe catalogue
IDs.
