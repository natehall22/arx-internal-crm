#!/usr/bin/env bash
# DB test for "Paid as" (202612300200) on production's schema (supabase/tests/money/build_db.sh DROPS and rebuilds every schema).
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-paid-as.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
mig=supabase/migrations/202612300200_paid_as.sql; back=supabase/rollbacks/202612300200_paid_as.rollback.sql
supabase/tests/money/build_db.sh || { echo "FAIL: the database did not build"; exit 1; }
t() { out=$(psql -X -q -f supabase/tests/paid_as.test.sql 2>&1 || true); echo "$out" | grep -q 'REPORT: all assertions passed' || { echo "FAIL $1"; echo "$out" >&2; exit 1; }; }
run() { PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$1" >/dev/null; }
run "$mig"; t "after the update"
run "$mig"; t "run twice"
run "$back"
[ "$(psql -X -qAt -c "select to_regclass('public.user_paid_as') is null and to_regclass('public.user_w9') is null")" = t ] || { echo "FAIL rollback kept a table"; exit 1; }
run "$mig"; t "applied again after the rollback"
echo "PASS paid_as"
