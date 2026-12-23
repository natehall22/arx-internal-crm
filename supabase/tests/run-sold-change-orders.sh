#!/usr/bin/env bash
# DB test for "Sold" including signed change orders (migration 202612220700_rpt_sales_change_orders): builds the money-suite
# database (prod baseline schema + every pending migration, supabase/tests/money/build_db.sh — it DROPS and rebuilds every
# schema), then runs supabase/tests/sold_change_orders.test.sql (positive / negative / later-month / voided / unsigned /
# cancelled-job / no-sale change orders, rep credit, is_sold unchanged, re-run, grants, then the exact rollback).
# THROWAWAY local Postgres 16+ only.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-sold-change-orders.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
supabase/tests/money/build_db.sh >/dev/null || { echo "FAIL: money-suite database did not build (a migration failed)"; exit 1; }
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/sold_change_orders.test.sql 2>&1) || { echo "FAIL"; echo "$out" >&2; exit 1; }
for m in 'view assertions passed' 're-run assertions passed' 'column assertions passed' 'rollback assertions passed'; do
  echo "$out" | grep -q "$m" || { echo "FAIL (missing: $m)"; echo "$out" >&2; exit 1; }
done
echo "PASS sold_change_orders"
