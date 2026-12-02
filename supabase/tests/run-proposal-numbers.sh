#!/usr/bin/env bash
# DB test for proposal numbers (migration 202612020120): sequential rules + 40 concurrent callers on a company with no
# counter row yet (the first-number seed path) and 40 more on a company that has one.
# Needs a THROWAWAY local Postgres 16+; drops schema public. Never point it at Supabase.
#   ALLOW_SCHEMA_RESET=1 PGHOST=/tmp/pg PGPORT=55432 PGUSER=postgres supabase/tests/run-proposal-numbers.sh
set -euo pipefail
[ "${ALLOW_SCHEMA_RESET:-}" = 1 ] || { echo "refusing: this test drops schema public. Use a throwaway database and set ALLOW_SCHEMA_RESET=1" >&2; exit 2; }
case "${PGHOST:-localhost}" in /*|localhost|127.0.0.1|::1) ;; *) echo "refusing: PGHOST=${PGHOST} is not local" >&2; exit 2 ;; esac
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
out=$(psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/proposal_numbers.test.sql 2>&1) || { echo "FAIL (sequential)"; echo "$out" >&2; exit 1; }
echo "$out" | grep -q 'sequential assertions passed' || { echo "FAIL"; echo "$out" >&2; exit 1; }
race() {
  local org=$1 tag=$2
  for i in $(seq 1 40); do
    psql -X -q -At -c "SELECT public.next_proposal_number('$org')" > "/tmp/proposal-num.$$.$tag.$i" &
  done
  wait
  local total distinct
  total=$(cat /tmp/proposal-num.$$.$tag.* | grep -c '^P-' || true)
  distinct=$(cat /tmp/proposal-num.$$.$tag.* | grep '^P-' | sort -u | wc -l | tr -d ' ')
  echo "$total $distinct $(cat /tmp/proposal-num.$$.$tag.* | sort | head -1) $(cat /tmp/proposal-num.$$.$tag.* | sort | tail -1)"
  rm -f /tmp/proposal-num.$$.$tag.*
}
# D has 5 proposals (highest P-00012, one duplicated) and no counter row: the seed itself races.
d=dddddddd-0000-4000-8000-0000000000dd
psql -X -q -c "INSERT INTO public.proposals (org_id, proposal_number) VALUES ('$d','P-00003'),('$d','P-00012'),('$d','P-00012'),('$d','P-00007'),('$d','Q-0001')"
read -r t1 u1 lo1 hi1 <<<"$(race $d seed)"
[ "$t1" = 40 ] && [ "$u1" = 40 ] && [ "$lo1" = P-00013 ] && [ "$hi1" = P-00052 ] || { echo "FAIL (seed race): $t1 numbers, $u1 distinct, $lo1..$hi1" >&2; exit 1; }
read -r t2 u2 lo2 hi2 <<<"$(race $d warm)"
[ "$t2" = 40 ] && [ "$u2" = 40 ] && [ "$lo2" = P-00053 ] && [ "$hi2" = P-00092 ] || { echo "FAIL (warm race): $t2 numbers, $u2 distinct, $lo2..$hi2" >&2; exit 1; }
echo "PASS proposal_numbers (sequential + 2 x 40 concurrent callers: no number given twice, no gaps)"
