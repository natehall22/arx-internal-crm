#!/usr/bin/env bash
# DB test for opportunities.closed_at (202612170100) and its release_backups backfill (202612170110).
# Needs a THROWAWAY local Postgres 16+; drops schema public. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-opportunity-closed-at.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/opportunity_closed_at.test.sql 2>&1) || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'trigger assertions passed' && echo "$out" | grep -q 'backfill assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "PASS opportunity_closed_at (trigger: insert-lost, open->lost, lost->lost kept, other edit kept, lost->open cleared, won->lost re-stamped; backfill preview/apply/undo)"
