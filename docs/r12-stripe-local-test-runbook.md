# Stripe membership acceptance

The local Docker/Supabase instructions formerly in this file are not the Madhouse operator acceptance route. Use the hosted Vercel Preview workflow in [r12-hosted-stripe-test-acceptance.md](r12-hosted-stripe-test-acceptance.md). It uses the existing branch-scoped test setup and does not require Docker, Homebrew, or local Supabase.

The monthly membership, joining fee, day/week pass, signed webhook, activation, replay, retry, and duplicate-prevention scenarios from acceptance commit `c65d208042ac3f060544eba1468bd9c6ef02da33` are incorporated into that hosted workflow. No test credentials may be paired with Production Supabase or a Production webhook endpoint.
