#!/usr/bin/env bash
# DB test for the AI door spend ledger (migration 202612020110): sequential rules + 40 concurrent reserves at the cap.
# Needs a THROWAWAY local Postgres 16+; drops schema public. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-ai-door.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/ai_door.test.sql 2>&1) || { echo "FAIL (sequential)"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'sequential assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
# Race: cap 1000, 40 sessions each reserve 100 at once. Exactly 10 may win; the ledger never holds more than the cap.
org=cccccccc-0000-4000-8000-0000000000cc
for i in $(seq 1 40); do
  psql -X -q -At -c "SELECT (public.ai_spend_reserve('$org', 100, 1000, 300))->>'ok'" > "/tmp/ai-door-race.$$.$i" &
done
wait
wins=$(cat /tmp/ai-door-race.$$.* | grep -c '^true$' || true)
rm -f /tmp/ai-door-race.$$.*
held=$(psql -X -q -At -c "SELECT coalesce(sum(amount_microusd),0) FROM public.ai_spend_reservations WHERE org_id = '$org' AND status = 'held'")
[ "$wins" = 10 ] && [ "$held" = 1000 ] || { echo "FAIL (race): expected 10 wins / 1000 held, got $wins / $held" >&2; exit 1; }
echo "PASS ai_door (sequential + 40 concurrent reserves at the cap: 10 won, 1000 held)"
