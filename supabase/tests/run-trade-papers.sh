#!/usr/bin/env bash
# DB test for trade partner papers (202612290300) on production's schema (supabase/tests/money/build_db.sh DROPS and rebuilds every schema).
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-trade-papers.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
mig=supabase/migrations/202612290300_trade_partner_papers.sql; back=supabase/rollbacks/202612290300_trade_partner_papers.rollback.sql
supabase/tests/money/build_db.sh || { echo "FAIL: the database did not build"; exit 1; }
t() { out=$(psql -X -q -f supabase/tests/trade_papers.test.sql 2>&1 || true); echo "$out" | grep -q 'REPORT: all assertions passed' || { echo "FAIL $1"; echo "$out" >&2; exit 1; }; }
run() { PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -f "$1" >/dev/null; }
cols() { psql -X -qAt -c "select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'sub_contractors' and column_name in ('insurance_expiry','w9_on_file','license_number','workers_comp_expiry','license_expiry')"; }
t "after the update"
run "$mig"; t "run twice"
run "$back"
[ "$(cols)" = "insurance_expiry,license_number,w9_on_file" ] || { echo "FAIL rollback left: $(cols)"; exit 1; }
[ "$(psql -X -qAt -c "select to_regclass('public.sub_contractor_papers') is null")" = t ] || { echo "FAIL rollback kept the table"; exit 1; }
run "$mig"; t "applied again after the rollback"
echo "PASS trade_papers"
