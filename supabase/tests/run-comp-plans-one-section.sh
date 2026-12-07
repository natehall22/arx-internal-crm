#!/usr/bin/env bash
# DB test for migration 202612070040 (comp plans in one section: company "today", start today, team override on a primary
# plan, audited end). Needs a THROWAWAY local Postgres 16+ with btree_gist; drops schema public.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-comp-plans-one-section.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/comp_plans_one_section.test.sql 2>&1) || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "PASS comp_plans_one_section"
