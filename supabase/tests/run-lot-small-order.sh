#!/usr/bin/env bash
# DB test for the lot small-order sync (migration 202612030011): sequential rules + 25 concurrent writers on one lot.
# Needs a THROWAWAY local Postgres 16+; drops schema public. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-lot-small-order.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/lot_small_order_sync.test.sql 2>&1) || { echo "FAIL (sequential)"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'sequential assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
org=11111111-1111-4111-8111-111111111111; job=aaaaaaaa-0000-4000-8000-000000000001; item=bbbbbbbb-0000-4000-8000-000000000001
# 25 sessions each add 1 unit of work for the same lot + item and then recount: the lot ends with ONE live charge (25 < 40).
for i in $(seq 1 25); do
  psql -X -q -At -c "INSERT INTO lot_work_lines (org_id, job_id, item_id, description, qty, unit_price_cents, line_date) VALUES ('$org','$job','$item','Sod',1,20000,'2026-12-01'); SELECT lot_small_order_sync_v2('$org','$job','$item',40,7500,'Small order charge',true,NULL)" > /dev/null &
done
wait
autos=$(psql -X -q -At -c "SELECT count(*) FROM lot_work_lines WHERE auto_kind='small_order' AND removed_at IS NULL")
[ "$autos" = 1 ] || { echo "FAIL (race): expected ONE live charge, got $autos" >&2; exit 1; }
# Now 15 more pass the limit at once: after the last recount there is no charge.
for i in $(seq 1 15); do
  psql -X -q -At -c "INSERT INTO lot_work_lines (org_id, job_id, item_id, description, qty, unit_price_cents, line_date) VALUES ('$org','$job','$item','Sod',1,20000,'2026-12-01'); SELECT lot_small_order_sync_v2('$org','$job','$item',40,7500,'Small order charge',true,NULL)" > /dev/null &
done
wait
psql -X -q -At -c "SELECT lot_small_order_sync_v2('$org','$job','$item',40,7500,'Small order charge',true,NULL)" > /dev/null
autos=$(psql -X -q -At -c "SELECT count(*) FROM lot_work_lines WHERE auto_kind='small_order' AND removed_at IS NULL")
[ "$autos" = 0 ] || { echo "FAIL (race 2): 40 units should owe no charge, got $autos" >&2; exit 1; }
echo "PASS lot_small_order_sync (sequential + 25 and 15 concurrent writers)"
