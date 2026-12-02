#!/usr/bin/env bash
# DB test for migration 202612030120 (team scope for deal lists): 2 levels, cycle, inactive kept, other company excluded.
# Needs a THROWAWAY local Postgres 16+; drops schemas public and arx_private. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-deal-scope-team.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/deal_scope_team.test.sql 2>&1) || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'deal_scope_team assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "PASS deal_scope_team"
