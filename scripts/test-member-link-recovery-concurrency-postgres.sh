#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"

org_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
user_id='59000000-0000-4000-8000-000000000001'
verify_user_id='59000000-0000-4000-8000-000000000002'
customer_id='59000000-0000-4000-8000-000000000101'
membership_id='59000000-0000-4000-8000-000000000201'
psql -v ON_ERROR_STOP=1 -X -q <<SQL
insert into public.club_organisations(id,name,slug,active)
values('${org_id}','Madhouse link-concurrency fixture','madhouse-gym',true)
on conflict do nothing;
insert into auth.users(id,email,email_confirmed_at) values
  ('${user_id}','ci-link-concurrent@example.invalid',now()),
  ('${verify_user_id}','ci-link-verify-concurrent@example.invalid',now())
on conflict(id) do update set email=excluded.email,email_confirmed_at=excluded.email_confirmed_at;
insert into public.club_customers(id,organisation_id,display_name,email,status)
values('${customer_id}','${org_id}','CI Concurrent Link','ci-link-original@example.invalid','member')
on conflict(id) do nothing;
insert into public.club_memberships(id,organisation_id,product_id,status,starts_at,ends_at,source)
select '${membership_id}','${org_id}',p.id,'active',now()-interval '1 day',now()+interval '30 days','staff_counter_sale'
from public.club_products p where p.organisation_id='${org_id}' and p.name='Standard Monthly' order by p.created_at limit 1
on conflict(id) do nothing;
insert into public.club_membership_holders(organisation_id,membership_id,customer_id)
values('${org_id}','${membership_id}','${customer_id}') on conflict do nothing;
SQL

pids=()
for n in 1 2 3 4 5 6; do
  printf -v digest '%064x' "$n"
  psql -v ON_ERROR_STOP=1 -X -qAt \
    -c "with role_context as (select set_config('request.jwt.claim.role','service_role',false)) select public.club_begin_madhouse_member_link_recovery('${user_id}','missing-${n}@example.test','${digest}',repeat('8',64),repeat('9',64)) from role_context;" \
    >"${TMPDIR:-/tmp}/r12-link-concurrency-${n}.log" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
count="$(psql -v ON_ERROR_STOP=1 -X -qAt -c "select count(*) from public.club_madhouse_member_link_recovery where user_id='${user_id}' and state='closed'")"
if [[ "$count" != '5' ]]; then
  echo "Expected exactly five serialized unmatched recovery attempts, got ${count}" >&2
  exit 1
fi

challenge="$(psql -v ON_ERROR_STOP=1 -X -qAt \
  -c "with role_context as (select set_config('request.jwt.claim.role','service_role',false)) select public.club_begin_madhouse_member_link_recovery('${verify_user_id}','ci-link-original@example.invalid',repeat('b',64),repeat('7',64),repeat('a',64))->>'challenge_id' from role_context")"
if [[ -z "$challenge" ]]; then echo 'Could not create disposable verification challenge' >&2; exit 1; fi
# A start racing with verification for the same account must complete without
# deadlock. The verified challenge still links once; the racing start returns
# the same generic no-new-challenge outcome.
psql -v ON_ERROR_STOP=1 -X -qAt \
  -c "with role_context as (select set_config('request.jwt.claim.role','service_role',false)) select public.club_verify_madhouse_member_link_recovery('${verify_user_id}',repeat('b',64),repeat('a',64))->>'state' from role_context" \
  >"${TMPDIR:-/tmp}/r12-link-verify-race.log" & verify_pid=$!
psql -v ON_ERROR_STOP=1 -X -qAt \
  -c "with role_context as (select set_config('request.jwt.claim.role','service_role',false)) select public.club_begin_madhouse_member_link_recovery('${verify_user_id}','ci-link-original@example.invalid',repeat('b',64),repeat('7',64),repeat('c',64))->>'should_send' from role_context" \
  >"${TMPDIR:-/tmp}/r12-link-start-race.log" & start_pid=$!
wait "$verify_pid"
wait "$start_pid"
if [[ "$(cat "${TMPDIR:-/tmp}/r12-link-verify-race.log")" != 'linked' ]] \
   || [[ "$(cat "${TMPDIR:-/tmp}/r12-link-start-race.log")" != 'false' ]] \
   || [[ "$(psql -v ON_ERROR_STOP=1 -X -qAt -c "select user_id from public.club_customers where id='${customer_id}'")" != "$verify_user_id" ]]; then
  echo 'Concurrent challenge verification/start changed the link outcome or failed to preserve serial execution' >&2
  exit 1
fi
rm -f "${TMPDIR:-/tmp}"/r12-link-concurrency-{1,2,3,4,5,6}.log "${TMPDIR:-/tmp}/r12-link-verify-race.log" "${TMPDIR:-/tmp}/r12-link-start-race.log"
printf '%s\n' 'Concurrent account-link recovery test passed (six parallel misses, five counted; start/verify race completed once).'
