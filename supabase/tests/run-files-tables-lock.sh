#!/usr/bin/env bash
# DB test for 202612290500 (documents / photos / cost_attachments server-only) against PROD's real policies: money-suite database
# (it DROPS and rebuilds every schema), then: applied twice, rolled back twice (policies equal the baseline's), applied again.
# Needs a THROWAWAY local Postgres 16+.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-files-tables-lock.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
UP=supabase/migrations/202612290500_files_tables_server_only.sql
DOWN=supabase/rollbacks/202612290500_files_tables_server_only_rollback.sql
run() { psql -X -q -v ON_ERROR_STOP=1 -f "$1" >/dev/null; }
policies() { psql -X -At -c "select tablename, policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename in ('documents', 'photos', 'cost_attachments') order by 1, 2"; }
check() { # locked label
  local out; out=$(psql -X -q -v locked="$1" -f supabase/tests/files_tables_lock.test.sql 2>&1 || true)
  echo "$out" | grep -q 'all assertions passed' || { echo "FAIL $2"; echo "$out" | grep -E 'ERROR|DETAIL|CONTEXT' >&2; exit 1; }
  echo "PASS $2"
}
# The policies as they were: the baseline alone, before any migration.
supabase/tests/money/reset_db.sh >/dev/null
psql -X -q -v ON_ERROR_STOP=0 -f supabase/tests/money/baseline/prod_baseline_schema.sql >/dev/null 2>&1 || true
before=$(policies); [ -n "$before" ] || { echo "FAIL: no baseline policies read"; exit 1; }
supabase/tests/money/build_db.sh >/dev/null || { echo "FAIL: money-suite database did not build (a migration failed)"; exit 1; }
check 1 "applied"
run "$UP"; check 1 "applied twice"
run "$DOWN"; run "$DOWN"; check 0 "rolled back"
# Restrictive policies later migrations add (two-step sign-in) are not part of this.
diff <(echo "$before") <(policies | grep -v '|two_step_required|') && echo "PASS policies equal the baseline"
psql -X -q -c 'create policy "another door" on public.documents for select using (true)'
if run "$UP" 2>/dev/null; then echo "FAIL: an unknown open policy was not noticed"; exit 1; else echo "PASS stops on an unknown open policy"; fi
psql -X -q -c 'drop policy "another door" on public.documents'
run "$UP"; check 1 "applied again"
