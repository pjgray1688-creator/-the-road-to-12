#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

base_db="${PGDATABASE:-r12_ci}"
suffix="${GITHUB_RUN_ID:-ci}_${GITHUB_RUN_ATTEMPT:-1}_$$"
state_a="r12_nutrition_${suffix}_a"
state_b="r12_nutrition_${suffix}_b"
state_c="r12_nutrition_${suffix}_c"
state_anchor="r12_nutrition_${suffix}_anchor"
databases=("$state_a" "$state_b" "$state_c" "$state_anchor")
tmp_root="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
tmp_dir="$(mktemp -d "${tmp_root%/}/r12-nutrition-ci.XXXXXX")"

psql_db() {
  local database="$1"
  shift
  psql --no-psqlrc --set ON_ERROR_STOP=1 --dbname="$database" "$@"
}

anchor_migration_snapshot() {
  local database="$1"
  psql_db "$database" --tuples-only --no-align --command="
    select md5(concat_ws(E'\\n',
      (select string_agg(attrelid::regclass::text || '.' || attname || ':' || format_type(atttypid, atttypmod), E'\\n' order by attrelid::regclass::text, attnum)
       from pg_attribute where attrelid in ('public.club_membership_billing_arrangements'::regclass, 'public.club_membership_billing_payments'::regclass) and attnum > 0 and not attisdropped),
      (select string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid), E'\\n' order by conrelid::regclass::text, conname)
       from pg_constraint where conrelid in ('public.club_membership_billing_arrangements'::regclass, 'public.club_membership_billing_payments'::regclass)),
      (select string_agg(tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid), E'\\n' order by tgrelid::regclass::text, tgname)
       from pg_trigger where not tgisinternal and tgrelid in ('public.club_membership_billing_arrangements'::regclass, 'public.club_membership_billing_obligations'::regclass)),
      (select string_agg(p.oid::regprocedure::text || ':' || pg_get_functiondef(p.oid) || ':acl=' || coalesce(p.proacl::text, 'NULL'), E'\\n' order by p.oid::regprocedure::text)
       from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.proname in (
         'club_guard_recurring_membership_arrangement',
         'club_record_membership_cash_payment',
         'club_list_customer_billing')),
      (select string_agg(c.oid::regclass::text || ':acl=' || coalesce(c.relacl::text, 'NULL'), E'\\n' order by c.oid::regclass::text)
       from pg_class c where c.oid in ('public.club_membership_billing_arrangements'::regclass, 'public.club_membership_billing_obligations'::regclass, 'public.club_membership_billing_payments'::regclass)),
      (select string_agg(concat_ws(':', id, organisation_id, membership_id, coalesce(billing_anchor_day::text, 'NULL'), next_due_at::text), E'\\n' order by id)
       from public.club_membership_billing_arrangements),
      (select string_agg(concat_ws(':', id, organisation_id, arrangement_id, membership_id, next_due_at::text,
         coalesce(coverage_start_at::text, 'NULL'), coalesce(coverage_end_at::text, 'NULL'), period_key, state), E'\\n' order by id)
       from public.club_membership_billing_obligations)
    ));"
}

expect_anchor_migration_rejection() {
  local label="$1"
  local database="$2"
  local expected_detail="$3"
  local before after log_file status
  log_file="$tmp_dir/anchor-${label}.log"
  before="$(anchor_migration_snapshot "$database")"
  if psql_db "$database" --set=VERBOSITY=verbose --single-transaction --file=supabase/migrations/2026-12-31-cash-membership-period-and-anniversary-safety.sql >"$log_file" 2>&1; then
    cat "$log_file"
    echo "Expected the 12-31 migration to reject ${label} anchor evidence" >&2
    exit 1
  else
    status=$?
  fi
  if ! grep -Eq '(^|[[:space:]])55000([[:space:]:]|$)' "$log_file"; then
    cat "$log_file"
    echo "Expected SQLSTATE 55000 for ${label}; psql exited ${status}" >&2
    exit 1
  fi
  if ! grep -Fq "$expected_detail" "$log_file"; then
    cat "$log_file"
    echo "Migration rejected ${label} for an unexpected reason; expected diagnostic: ${expected_detail}" >&2
    exit 1
  fi
  after="$(anchor_migration_snapshot "$database")"
  if [[ -z "$before" || "$before" != "$after" ]]; then
    echo "12-31 rejection for ${label} left partial schema, constraint, trigger, function or synthetic-row changes (before=${before:-empty}, after=${after:-empty})" >&2
    exit 1
  fi
  psql_db "$database" <<'SQL'
do $rollback_guard$ begin
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_billing_payments' and column_name in ('billing_period_start','billing_period_end')) then
      raise exception 'Rejected migration partially added billing-period columns';
    end if;
    if exists (select 1 from pg_constraint where conrelid='public.club_membership_billing_payments'::regclass and conname='club_membership_billing_payment_period_pair_check') then
      raise exception 'Rejected migration partially added the period-pair constraint';
    end if;
  end;
$rollback_guard$;
SQL
  echo "ANCHOR GUARD PASSED — ${label} rejected with SQLSTATE 55000 and full transaction rollback (${after})"
}

# Each SQL fixture is a separate transaction-scoped test unit. If one fails,
# psql closes its connection and PostgreSQL rolls that fixture's transaction
# back; independent fixtures can then still run against the unchanged disposable
# baseline. Migration/setup failures above remain fail-fast because later work
# depends on them.
fixture_failures=()
fixture_count=0
run_sql_fixture() {
  local label="$1"
  local fixture="$2"
  local log_file="$tmp_dir/fixture-${fixture_count}-$(basename "$fixture").log"
  local status=0
  fixture_count=$((fixture_count + 1))
  echo "FIXTURE — ${label} (${fixture})"
  if psql_db "$state_c" --file="$fixture" >"$log_file" 2>&1; then
    cat "$log_file"
    echo "FIXTURE PASSED — ${label}"
  else
    status=$?
    cat "$log_file"
    local sql_error
    sql_error="$(grep -E '^psql:.*:[0-9]+: (ERROR|FATAL|PANIC):' "$log_file" | head -n 1 || true)"
    if [[ -z "$sql_error" ]]; then sql_error="psql exited ${status}; see preceding fixture output"; fi
    fixture_failures+=("${label}: ${sql_error}")
    echo "FIXTURE FAILED — ${label} (exit ${status})" >&2
  fi
}

cleanup() {
  local status=$?
  for database in "${databases[@]}"; do
    dropdb --if-exists --maintenance-db=postgres "$database" >/dev/null 2>&1 || true
  done
  rm -rf "$tmp_dir"
  exit "$status"
}
trap cleanup EXIT

for command_name in psql createdb dropdb python3; do
  command -v "$command_name" >/dev/null || { echo "Required PostgreSQL CI tool missing: $command_name" >&2; exit 1; }
done

python3 - \
  "$repo_root/supabase/migrations/2026-11-27-coach-nutrition-accountability.sql" \
  "$tmp_dir/state-b-pre-error.sql" \
  "$tmp_dir/state-c-corrected-11-27.sql" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text()
prefix_path = Path(sys.argv[2])
corrected_path = Path(sys.argv[3])
anchor = "create or replace function public.nutrition_can_read_client(p_client_user_id uuid)"
if source.count(anchor) != 1:
    raise SystemExit("Expected exactly one nutrition_can_read_client boundary in committed 11-27 migration")
prefix, _, _ = source.partition(anchor)
if "revoke all on table public.nutrition_plans" not in prefix or "nutrition_coach_feedback" not in prefix:
    raise SystemExit("11-27 pre-error prefix did not include the complete preceding Nutrition table/security statements")
prefix_path.write_text(prefix)

valid_boundary = "where a.client_user_id=p_client_user_id and a.coach_user_id=auth.uid() and a.active\n);"
if source.count(valid_boundary) != 1:
    raise SystemExit("Expected exactly one valid outer EXISTS boundary in committed 11-27 migration")
# The migration's EXISTS is closed on the next line. Keep the committed source
# intact; the previous check incorrectly looked for a semicolon before ')' and
# generated an extra closing parenthesis in its supposed corrected copy.
corrected_path.write_text(source)
PY

for database in "$state_a" "$state_b" "$state_c"; do
  echo "Creating fresh disposable database ${database} from prerequisite baseline ${base_db}"
  createdb --maintenance-db=postgres --template="$base_db" "$database"
done

echo "STATE A — 11-27 never ran"
psql_db "$state_a" --file=supabase/migrations/2026-12-15-coach-nutrition-reconciliation.sql
psql_db "$state_a" --file=tests/sql/nutrition-reconciliation-catalog.sql
psql_db "$state_a" --file=tests/sql/nutrition-reconciliation-behavior.sql
echo "STATE A PASSED"

echo "STATE B — actual statements before the broken 11-27 function"
psql_db "$state_b" --file="$tmp_dir/state-b-pre-error.sql"
psql_db "$state_b" --file=supabase/migrations/2026-12-15-coach-nutrition-reconciliation.sql
psql_db "$state_b" --file=tests/sql/nutrition-reconciliation-catalog.sql
psql_db "$state_b" --file=tests/sql/nutrition-reconciliation-behavior.sql
echo "STATE B PASSED"

echo "STATE C — committed 11-27 followed by 12-15"
psql_db "$state_c" --file="$tmp_dir/state-c-corrected-11-27.sql"
psql_db "$state_c" --file=supabase/migrations/2026-12-15-coach-nutrition-reconciliation.sql
psql_db "$state_c" --file=tests/sql/nutrition-reconciliation-catalog.sql
psql_db "$state_c" --file=tests/sql/nutrition-reconciliation-behavior.sql

before="$(psql_db "$state_c" --tuples-only --no-align --file=tests/sql/nutrition-reconciliation-snapshot.sql | tail -n 1)"
echo "RERUN — applying 12-15 again with Nutrition records present (fingerprint ${before})"
psql_db "$state_c" --file=supabase/migrations/2026-12-15-coach-nutrition-reconciliation.sql
after="$(psql_db "$state_c" --tuples-only --no-align --file=tests/sql/nutrition-reconciliation-snapshot.sql | tail -n 1)"
if [[ -z "$before" || "$before" != "$after" ]]; then
  echo "12-15 rerun changed Nutrition data (before=${before:-empty}, after=${after:-empty})" >&2
  exit 1
fi
psql_db "$state_c" --file=tests/sql/nutrition-reconciliation-catalog.sql
echo "STATE C AND RERUN PASSED; all nine Nutrition-table fingerprints are unchanged"

echo "MEMBERSHIPS — apply paid-provider and recurring-coverage prerequisites"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2026-09-28-club-membership-billing-dunning.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-01-paid-member-provider-checkout.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-01-gocardless-account-routing.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-02-gocardless-recurring-collections.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-03-gocardless-verified-arrangement-linking.sql
psql_db "$state_c" --file=supabase/migrations/2027-02-18-gocardless-arrangement-link-role-context.sql
echo "CLUB ACCESS — apply real member import/access and PIN/QR prerequisites"
psql_db "$state_c" --file=supabase/migrations/2026-12-03-member-import-and-access.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-04-member-pin-qr-access-pass.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-05-madhouse-shared-scheduling.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-06-madhouse-rota-and-availability.sql
echo "ACTIVE SPORTS — apply the existing POS product/inventory RPC migration required by the fixture"
psql_db "$state_c" --file=supabase/migrations/2026-12-07-club-pos-sellable-units-and-pt-packages.sql
echo "MEMBERSHIPS — apply access lifecycle and eligibility prerequisites for household coverage tests"
psql_db "$state_c" --file=supabase/migrations/2026-12-12-membership-access-lifecycle.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-13-member-age-induction-access-eligibility.sql
echo "ACTIVE SPORTS — apply forward importer fix and exercise the real import/link path"
psql_db "$state_c" --file=supabase/migrations/2026-12-16-active-sports-import-update-scope-fix.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-17-active-sports-link-manual-price-fix.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-18-active-sports-manual-price-propagation.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-19-supplier-authoritative-canonical-price-guard.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-20-active-sports-generated-price-propagation.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-21-active-sports-commerce-link-performance.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-22-member-import-home-location.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-23-club-attendance-station-leaderboard.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-24-staff-owner-transfer-and-member-activation-queue.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-25-notification-generator-null-safe-auth-lookup.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-26-notification-generator-record-alias-safety.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-27-staff-claim-context.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-28-club-shared-station-pin-auth.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-29-pgcrypto-schema-qualified-functions.sql
# The deployed final-state bundle already contains this month-end function,
# while the disposable compact baseline predates the broader 2026-11-19 file.
# Install only the exact function used by the cash-period migration and its
# leap-year regression fixture; do not replay unrelated migration statements.
psql_db "$state_c" <<'SQL'
create or replace function public.club_membership_anniversary(p_from timestamptz,p_anchor_day integer,p_months integer default 1)
returns timestamptz language plpgsql immutable set search_path=pg_catalog,public as $$
declare base_date date; last_date date; target_date date; clock_time time;
begin
  if p_anchor_day not between 1 and 31 or p_months<1 then raise exception 'Invalid billing anniversary' using errcode='22023'; end if;
  base_date:=(date_trunc('month',p_from at time zone 'UTC')+make_interval(months=>p_months))::date;
  last_date:=(base_date+interval '1 month'-interval '1 day')::date;
  target_date:=base_date+(least(p_anchor_day,extract(day from last_date)::integer)-1);
  clock_time:=(p_from at time zone 'UTC')::time;
  return (target_date+clock_time) at time zone 'UTC';
end; $$;
SQL
psql_db "$state_c" --file=supabase/migrations/2026-12-30-club-station-password-reauth.sql
psql_db "$state_c" --file=supabase/migrations/2026-12-30-member-account-readiness-and-cash-evidence.sql
psql_db "$state_c" --command="insert into public.club_organisations(id,name,slug) values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','Madhouse CI','madhouse-gym') on conflict(id) do nothing;"

echo "ANNIVERSARY MIGRATION GUARD — clone the post-12-30 state for negative and corrected-anchor paths"
createdb --maintenance-db=postgres --template="$state_c" "$state_anchor"
psql_db "$state_anchor" --file=tests/sql/member-billing-anchor-migration-guard.sql
psql_db "$state_anchor" --command="update public.club_membership_billing_arrangements set billing_anchor_day=null where id='4a000000-0000-4000-8000-000000000001';"
expect_anchor_migration_rejection "missing-anchor" "$state_anchor" "1 monthly arrangements have missing anchors"

psql_db "$state_anchor" --command="update public.club_membership_billing_arrangements set billing_anchor_day=30 where id='4a000000-0000-4000-8000-000000000001'; update public.club_membership_billing_obligations set coverage_start_at='2024-03-31 10:00:00+00' where id='4a000000-0000-4000-8000-000000000002';"
expect_anchor_migration_rejection "conflicting-obligation-evidence" "$state_anchor" "1 have conflicting schedule evidence"

psql_db "$state_anchor" --command="update public.club_membership_billing_arrangements set billing_anchor_day=30 where id='4a000000-0000-4000-8000-000000000001'; update public.club_membership_billing_obligations set coverage_start_at='2024-03-30 10:00:00+00' where id='4a000000-0000-4000-8000-000000000002';"
psql_db "$state_anchor" --single-transaction --file=supabase/migrations/2026-12-31-cash-membership-period-and-anniversary-safety.sql
psql_db "$state_anchor" --file=tests/sql/member-billing-anchor-migration-guard-success.sql
echo "ANNIVERSARY MIGRATION GUARD PASSED — corrected synthetic anchor/evidence permits the migration"

psql_db "$state_c" --single-transaction --file=supabase/migrations/2026-12-31-cash-membership-period-and-anniversary-safety.sql
psql_db "$state_c" --file=supabase/migrations/2027-01-01-club-access-safety-empty-booking-fix.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-02-golden-ticket-lifetime-memberships.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-03-paypal-pay-in-3-checkout-foundation.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-04-madhouse-class-booking-fail-closed.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-05-madhouse-weekly-operations-import.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-06-madhouse-trusted-station-checkin.sql
# The committed historical migration has one unescaped apostrophe inside a
# PL/pgSQL exception literal. Correct only that literal in the disposable CI
# copy so later Club/payment dependencies can still be exercised. Production
# migration files and their ledger checksums are not rewritten by this harness.
python3 - "$tmp_dir/2027-01-07-madhouse-class-credit-iso-weeks.sql" <<'PY'
from pathlib import Path
import sys
source = Path('supabase/migrations/2027-01-07-madhouse-class-credit-iso-weeks.sql').read_text()
broken = "This week's included class has already been used"
if source.count(broken) != 2:
    raise SystemExit('Expected two known unescaped apostrophes in 2027-01-07 class-credit migration')
Path(sys.argv[1]).write_text(source.replace(broken, "This week''s included class has already been used"))
PY
psql_db "$state_c" --single-transaction --file="$tmp_dir/2027-01-07-madhouse-class-credit-iso-weeks.sql"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-08-madhouse-daily-checks-import.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-09-madhouse-class-payments-and-register.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-11-stripe-membership-subscriptions.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql
psql_db "$state_c" --command="insert into public.club_products(organisation_id,name,kind,price_minor,currency,billing,sellable) select 'fa44592a-1593-4ad3-a621-63a4a4bcbceb','Couples Membership','membership',4500,'GBP','recurring',true where not exists(select 1 from public.club_products where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and name='Couples Membership');"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-25-family-shared-memberships-and-billing.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-27-club-counter-membership-payments.sql
psql_db "$state_c" --command="select required.table_name||'.'||required.column_name as missing_prerequisite from (values ('club_member_import_rows','id'),('club_member_import_rows','organisation_id'),('club_member_import_rows','batch_id'),('club_member_import_rows','source_row_number'),('club_member_import_rows','raw_values'),('club_member_import_rows','normalized_values'),('club_member_import_rows','imported_customer_id'),('club_member_import_rows','imported_membership_id'),('club_member_import_rows','updated_at'),('club_member_import_batches','id'),('club_member_import_batches','organisation_id'),('club_member_import_batches','status'),('club_member_import_package_mappings','batch_id'),('club_member_import_package_mappings','organisation_id'),('club_member_import_package_mappings','source_package'),('club_member_import_package_mappings','club_product_id'),('club_member_import_package_mappings','status'),('club_member_import_identities','organisation_id'),('club_member_import_identities','source_system'),('club_member_import_identities','source_member_reference'),('club_member_import_identities','customer_id'),('club_customers','id'),('club_customers','organisation_id'),('club_customers','display_name'),('club_customers','email'),('club_customers','phone'),('club_customers','user_id'),('club_customers','preferred_location_id'),('club_customers','created_at'),('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','product_id'),('club_memberships','status'),('club_memberships','starts_at'),('club_memberships','ends_at'),('club_memberships','created_at'),('club_membership_holders','membership_id'),('club_membership_holders','organisation_id'),('club_membership_holders','user_id'),('club_membership_holders','customer_id'),('club_products','id'),('club_products','organisation_id'),('club_products','name'),('club_products','kind'),('club_locations','id'),('club_locations','organisation_id'),('club_locations','name'),('club_locations','active'),('club_members','organisation_id'),('club_members','user_id'),('club_members','role'),('club_members','active'),('club_membership_shared_contracts','membership_id'),('club_membership_shared_contracts','organisation_id'),('club_membership_shared_contracts','arrangement_kind'),('club_membership_shared_contracts','responsible_payer_customer_id'),('club_membership_shared_contracts','provider_reconciliation_state'),('club_membership_shared_contracts','agreed_amount_minor'),('club_membership_shared_contracts','currency'),('club_membership_shared_contracts','frequency'),('club_membership_shared_contracts','billing_state'),('club_membership_shared_contracts','paid_through_date'),('club_membership_shared_contracts','created_at'),('club_audit_events','organisation_id'),('club_audit_events','actor_user_id'),('club_audit_events','actor_role'),('club_audit_events','action'),('club_audit_events','target_type'),('club_audit_events','target_id'),('club_audit_events','reason'),('club_audit_events','metadata')) required(table_name,column_name) where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name);"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-31-club-historical-membership-review.sql
psql_db "$state_c" --command="insert into public.club_organisations(id,name,slug) values('fa44592a-1593-4ad3-a621-63a4a4bcbceb','Madhouse CI','madhouse-gym') on conflict(id) do nothing;"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-01-10-madhouse-pending-staff-assignments.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2026-11-18-club-historical-import-categories.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-02-02-club-fixed-term-memberships.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-02-24-gocardless-external-arrangement-reconciliation.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-03-02-gocardless-provider-customer-identity-links.sql
if psql_db "$state_c" --tuples-only --no-align --command="
  select exists(
    select 1 from pg_constraint
    where conrelid='public.club_provider_financial_transactions'::regclass
      and conname='club_provider_financial_transactions_event_kind_check'
  );" | grep -qx t; then
  echo "STRIPE PROVIDER FINANCE — predecessor is already present in the cloned base"
else
  psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-03-03-stripe-provider-financial-history.sql
fi
run_sql_fixture "GoCardless external arrangement and payment reconciliation" tests/sql/gocardless-external-arrangement-reconciliation.sql
echo "MADHOUSE PAYMENTS — apply settled replay, reviewed legacy allocation, and manual receipt SQL against disposable PostgreSQL"
psql_db "$state_c" --command="select expected as missing_prerequisite from unnest(array['public.club_memberships','public.club_membership_billing_arrangements','public.club_membership_billing_obligations','public.club_membership_billing_payments','public.club_membership_billing_provider_events','public.club_membership_payment_access_suspensions','public.club_entitlement_grants','public.club_membership_shared_contracts','public.club_stripe_membership_events','public.club_membership_join_requests','public.club_paypal_pay_in_3_orders','public.club_member_import_rows','public.club_product_entitlements','public.club_audit_events','public.club_next_membership_billing_due(timestamptz,text)','public.club_fixed_term_end(timestamptz,integer,text)']) expected where case when expected like 'public.%(' then to_regprocedure(expected) is null else to_regclass(expected) is null end;"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-03-29-production-madhouse-membership-coverage-integrity.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-03-30-production-madhouse-settled-payment-coverage-replay.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-03-31-madhouse-legacy-payment-coverage-allocation.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-01-madhouse-manual-membership-payment-allocations.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-03-madhouse-membership-management-installed-schema-hotfix.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-04-madhouse-profile-payments-and-ledger-ux.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-56-madhouse-cash-obligation-counter-sale-compat.sql
# Exercise the deployed Madhouse access, grace and arrears dependency chain
# before the new forward review migration. These run only in this disposable
# database; production migrations are never replayed by this script.
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-10-madhouse-seven-calendar-day-grace.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-11-madhouse-dashboard-membership-sales.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-12-madhouse-recurring-grace-lifecycle.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-13-madhouse-four-category-operations-dashboard.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-19-madhouse-gocardless-scheduled-retry-grace.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-29-madhouse-bounded-gocardless-pending-renewals.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-30-madhouse-managed-payment-exceptions.sql
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-33-madhouse-canonical-access-and-arrears.sql
# Production has a separately reviewed helper body (MD5 1349...) while the
# disposable chain uses the published March 30 body (MD5 ecf1...). Patch only
# the temporary copy's expected hash so CI can execute the forward trigger and
# cash-anchor reconciliation without claiming the helper bodies match.
python3 - "$tmp_dir/2027-04-02-madhouse-payment-coverage-reconciliation.sql" <<'PY'
from pathlib import Path
import sys
source = Path('supabase/migrations/2027-04-02-madhouse-settled-payment-coverage-production-reconciliation.sql').read_text()
production_hash = '1349b9bfdce3e61842d25c0df72156b4'
disposable_hash = 'ecf1ff08e39e34c9e3750ad48b647a20'
if source.count(production_hash) != 1:
    raise SystemExit('Expected one reviewed Production helper hash in reconciliation migration')
Path(sys.argv[1]).write_text(source.replace(production_hash, disposable_hash))
PY
psql_db "$state_c" --single-transaction --file="$tmp_dir/2027-04-02-madhouse-payment-coverage-reconciliation.sql"
psql_db "$state_c" --single-transaction --file=supabase/migrations/2027-04-60-madhouse-imported-recurring-renewal-attention.sql
psql_db "$state_c" <<'SQL'
do $$
begin
  if exists(select 1 from information_schema.columns where table_schema='public'
      and table_name='club_memberships' and column_name='updated_at') then
    raise exception 'Payment migrations must validate against the Production membership schema without updated_at';
  end if;
end $$;
SQL
run_sql_fixture "Household billing lifecycle" tests/sql/member-household-billing-lifecycle.sql
run_sql_fixture "Imported Madhouse recurring renewal attention" tests/sql/madhouse-imported-renewal-attention.sql

# These fixtures have separate synthetic identities and each owns a BEGIN /
# ROLLBACK boundary. Continue across independent fixture files so one SQL
# failure cannot hide diagnostics from the rest of the disposable test suite.
run_sql_fixture "Madhouse weekly operations import" tests/sql/madhouse-weekly-operations-import.sql
run_sql_fixture "Notification outbox permissions and retry" tests/sql/notification-outbox-launch.sql
run_sql_fixture "Notification generation" tests/sql/notification-generation-launch.sql
run_sql_fixture "Staff owner transfer" tests/sql/staff-owner-transfer.sql
run_sql_fixture "Club station PIN reauthentication" tests/sql/club-station-pin-reauth.sql
run_sql_fixture "Active Sports import RPC" tests/sql/active-sports-import-v2.sql

if ((${#fixture_failures[@]})); then
  echo "POSTGRES FIXTURE FAILURE SUMMARY (${#fixture_failures[@]} failed):" >&2
  for fixture_failure in "${fixture_failures[@]}"; do
    echo " - ${fixture_failure}" >&2
  done
  exit 1
fi
echo "ALL DISPOSABLE POSTGRES FIXTURES PASSED"
