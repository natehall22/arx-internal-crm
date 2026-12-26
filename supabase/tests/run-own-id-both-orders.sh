#!/usr/bin/env bash
# 202612260110 (helpers answer only about the person asking) and 202612220600 (two-step sign-in) both rewrite get_user_role and
# get_sub_id_for_user. Applies them in BOTH orders, then each rollback, and checks that no order loses a check. Makes and drops its
# own databases (own_id_test_*) on a THROWAWAY local Postgres 16; run by scripts/test-money.sh.
#   PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-own-id-both-orders.sh
set -euo pipefail
case "${PGHOST:-}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST='${PGHOST:-}' is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
own=supabase/migrations/202612260110_user_helpers_own_id_only.sql
own_back=supabase/rollbacks/202612260110_user_helpers_own_id_only.rollback.sql
two=supabase/migrations/202612220600_two_step_db_enforcement.sql
two_back="$(mktemp)"
db=""
cleanup() { rm -f "$two_back"; [ -z "$db" ] || psql -X -q -d postgres -c "drop database if exists $db" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# The two-step rollback lives in that file's last comment block.
sed -n '/^-- ROLLBACK (exact):/,$p' "$two" | sed 1d | sed 's/^-- \{0,1\}//' > "$two_back"

run() { PGOPTIONS='-c client_min_messages=warning' psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
# check <own-id check expected: 1/0> <two-step check expected: 1/0> <label>
check() { run -v own="$1" -v two="$2" -f supabase/tests/own_id_both_orders.check.sql >/dev/null || { echo "FAIL own_id_both_orders: $3" >&2; exit 1; }; }
fresh() { db="own_id_test_$1_$$"; psql -X -q -d postgres -c "create database $db" >/dev/null; run -f supabase/tests/own_id_both_orders.setup.sql >/dev/null; }
drop() { psql -X -q -d postgres -c "drop database $db" >/dev/null; db=""; }

fresh own_first
check 0 0 "before anything (the test must see the gap)"
run -f "$own" >/dev/null;      check 1 0 "own-id alone"
run -f "$two" >/dev/null;      check 1 1 "own-id then two-step"
run -f "$own" >/dev/null;      check 1 1 "own-id again"
run -f "$own_back" >/dev/null; check 0 1 "own-id rolled back, two-step stays"
run -f "$two_back" >/dev/null; run -f "$own_back" >/dev/null; check 0 0 "both rolled back"
run -c "do \$\$ begin if exists (select 1 from live_bodies l join pg_proc p on p.oid = l.fn where p.prosrc <> l.src) then raise exception 'rollback is not the live body'; end if; end \$\$" || { echo "FAIL own_id_both_orders: exact rollback" >&2; exit 1; }
drop

fresh two_first
run -f "$two" >/dev/null;      check 1 1 "two-step alone (is_admin_or_manager still open)"
run -f "$own" >/dev/null;      check 1 1 "two-step then own-id"
run -f "$two" >/dev/null;      check 1 1 "two-step again"
run -f "$two_back" >/dev/null; check 1 0 "two-step rolled back, own-id stays"
drop
echo "PASS own_id_both_orders"
