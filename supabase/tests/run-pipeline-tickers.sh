#!/usr/bin/env bash
# DB test for migration 202612040030 (pipeline tickers). Needs a THROWAWAY local Postgres 16+; drops schemas public and arx_private. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-pipeline-tickers.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/pipeline_tickers.test.sql 2>&1) || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'pipeline_tickers assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
echo "PASS pipeline_tickers"
