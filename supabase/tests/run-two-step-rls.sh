#!/usr/bin/env bash
# DB test for the two-step sign-in migration (202612220600): builds the money-suite database (prod baseline schema + every pending
# migration, supabase/tests/money/build_db.sh — it DROPS and rebuilds every schema), then runs supabase/tests/two_step_rls.test.sql
# (signed-in queries as a no-app role, an enrolled owner at aal2 and at aal1) in a rolled-back transaction. THROWAWAY local Postgres 16+.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-two-step-rls.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
supabase/tests/money/build_db.sh >/dev/null || { echo "FAIL: money-suite database did not build (a migration failed)"; exit 1; }
out=$(psql -X -q -f supabase/tests/two_step_rls.test.sql 2>&1 || true)
echo "$out" | grep -q 'REPORT (rolled back by design): all assertions passed' || { echo "FAIL"; echo "$out" | grep -E 'FAIL|ERROR|DETAIL|CONTEXT' >&2; exit 1; }
echo "PASS two_step_rls"
