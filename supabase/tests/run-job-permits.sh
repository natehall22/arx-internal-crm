#!/usr/bin/env bash
# DB test for the permit list (migration 202612290200) and the copy of old permits. Needs a THROWAWAY local Postgres 16+; it DROPS and rebuilds
# the whole database from production's schema (supabase/tests/money/build_db.sh, about a minute; SKIP_BUILD=1 reuses the last build).
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-job-permits.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[ "${SKIP_BUILD:-}" = 1 ] || supabase/tests/money/build_db.sh || { echo "FAIL: the database did not build" >&2; exit 1; }
# Applying the file a second time must be harmless.
psql -X -q -v ON_ERROR_STOP=1 -f supabase/migrations/202612290200_job_permits.sql >/dev/null 2>&1 || { echo "FAIL: the migration does not run twice" >&2; exit 1; }
out=$(psql -X -q -f supabase/tests/job_permits.test.sql 2>&1 || true)
echo "$out" | grep -q 'REPORT: all assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }

# Two people at the same instant: two taps make one row, and two permits approved together end as "approved" (neither misses the other).
O=00000000-0000-0000-0000-0000000000a1; J=10000000-0000-0000-0000-000000000099
q() { psql -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
clean() { q "set session_replication_role = replica; delete from job_permits where job_id = '$J'; delete from production_jobs where id = '$J'; delete from orgs where id = '$O'"; }
trap clean EXIT
q "insert into orgs (id, name) values ('$O', 'Alpha'); set session_replication_role = replica; insert into production_jobs (id, org_id, project_id, job_number, address_text, created_by) values ('$J', '$O', gen_random_uuid(), 'T-099', 'x', gen_random_uuid())"
slow() { q "begin; select $1; select pg_sleep(1); commit" >/dev/null; }
slow "tap_job_permit('$O', '$J', 'applied', null, null)" & sleep 0.3; slow "tap_job_permit('$O', '$J', 'applied', null, null)"; wait
[ "$(q "select count(*) from job_permits where job_id = '$J'")" = 1 ] || { echo "FAIL: two taps at once made two permits" >&2; exit 1; }
q "select save_job_permit('$O', '$J', null, false, '{\"permit_type\":\"Electrical\"}', null, 'k')" >/dev/null
A=$(q "select id from job_permits where job_id = '$J' and permit_type = 'Building'"); B=$(q "select id from job_permits where job_id = '$J' and permit_type = 'Electrical'")
slow "save_job_permit('$O', '$J', '$A', false, '{\"status\":\"approved\"}', null, null)" & sleep 0.3; slow "save_job_permit('$O', '$J', '$B', false, '{\"status\":\"approved\"}', null, null)"; wait
[ "$(q "select permit_status from production_jobs where id = '$J'")" = approved ] || { echo "FAIL: two approvals at once left the job behind" >&2; exit 1; }
echo "PASS job_permits"
