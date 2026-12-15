-- SUPERSEDED / FAIL-CLOSED.
-- Do not execute this former dynamic Batch 001 transaction. It derived the
-- reviewed cohort from current Production data, so later candidates changed its
-- total and caused the fixed 45-row guard to abort.
-- The prior reviewed membership IDs and provider transaction references were
-- not present in the repository/session. Capture the current exact candidate
-- tuples using the read-only SQL file:
--   2026-12-15-madhouse-historical-payment-restoration-batch-001-capture-review.sql
-- Compare those tuples against the original reviewed 45, explicitly exclude
-- the two additional Carlton candidates until separately reviewed, then pin the
-- approved manifest in a new immutable application transaction. Never change a
-- cohort-size constant to make the old dynamic query pass.
do $$
begin
  raise exception 'Batch 001 dynamic application is superseded and intentionally disabled. Run the read-only capture/review SQL and pin the exact approved membership/payment references before applying.';
end;
$$;
