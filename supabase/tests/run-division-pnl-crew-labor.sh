#!/usr/bin/env bash
# DB test for visit labor cost + Profit by division crew lines (migrations 202612050110 / 202612050111) and the labor burden /
# overtime split (202612050150). Needs a THROWAWAY local
# Postgres 16+; DROPS and rebuilds schemas public and auth (it runs the revenue-report harness first, then this test on top).
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-division-pnl-crew-labor.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -f supabase/tests/revenue_report.test.sql 2>&1 || true)
echo "$out" | grep -q 'REPORT: all assertions passed' || { echo "FAIL (revenue harness)"; echo "$out" >&2; exit 1; }
out=$(psql -X -q -f supabase/tests/division_pnl_crew_labor.test.sql 2>&1 || true)
echo "$out" | grep -q 'DIVISION PNL CREW LABOR: all assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
out=$(psql -X -q -f supabase/tests/division_pnl_labor_burden.test.sql 2>&1 || true)
echo "$out" | grep -q 'DIVISION PNL LABOR BURDEN: all assertions passed' || { echo "FAIL (labor burden)"; echo "$out" >&2; exit 1; }
echo "PASS division_pnl_crew_labor + labor_burden"
