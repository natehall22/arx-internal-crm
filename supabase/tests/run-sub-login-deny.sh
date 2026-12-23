#!/usr/bin/env bash
# DB test for 202612220200 (sub portal server reads + sub deny) against PROD's real policies: builds the money-suite database
# (prod baseline schema + every pending migration, supabase/tests/money/build_db.sh — it DROPS and rebuilds every schema),
# then runs supabase/tests/sub_login_deny.test.sql in a rolled-back transaction. Needs a THROWAWAY local Postgres 16+.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-sub-login-deny.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops every schema. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
supabase/tests/money/build_db.sh >/dev/null || { echo "FAIL: money-suite database did not build (a migration failed)"; exit 1; }
# Apply order of the migrations that redefine get_user_org_id (0200 owns the sub guard, 0300 adds the inactive guard, 0600 must not
# touch it): re-apply them in that order so the test sees the body the LAST writer leaves, whatever order build_db used.
for m in 202612220200 202612220300 202612220600; do
  f=$(ls supabase/migrations | grep "^${m}_" || true); [ -n "$f" ] || continue
  psql -X -q -v ON_ERROR_STOP=1 -1 -f "supabase/migrations/$f" >/dev/null 2>&1 || { echo "FAIL: re-applying $f"; exit 1; }
done
out=$(psql -X -q -f supabase/tests/sub_login_deny.test.sql 2>&1 || true)
echo "$out" | grep -q 'REPORT (rolled back by design): all assertions passed' || { echo "FAIL"; echo "$out" | grep -E 'ERROR|DETAIL|CONTEXT' >&2; exit 1; }
echo "PASS sub_login_deny"
