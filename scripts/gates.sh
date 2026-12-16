#!/usr/bin/env bash
# Runs every gate on the EXACT commit, locally (confidence only: it does not unlock anything - main takes a commit only when CI is
# green on that exact sha, see .githooks/pre-push and scripts/ci-verified.mjs).
#   hardcode ratchet -> ui ratchet -> roofing words -> org scope -> jest -> tsc -> lint -> next build -> phone suite (Playwright)
# A gate that fails is run once more (the WHOLE gate, phone suite included). If the rerun passes it is reported as FLAKY (so it gets
# fixed) and the gate counts as passed; if the rerun fails too the script exits 1. The working tree must be clean: the gates must run on
# HEAD, not on "HEAD plus whatever is on disk". Run with: npm run gates
#
#   npm run gates:fast   (= bash scripts/gates.sh --fast)  every gate EXCEPT the phone suite, for local use before pushing a BRANCH.
#                        CI (.github/workflows/ci.yml) runs everything online: affected phone tests on a branch, the whole suite in 4 shards on ship/*.
set -u
cd "$(git rev-parse --show-toplevel)"

FAST=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    *) echo "gates: unknown argument '$arg' (only --fast is accepted)" >&2; exit 2 ;;
  esac
done

if [ -n "$(git status --porcelain)" ]; then
  echo "gates: the working tree is not clean. Commit or stash first - the gates must run on the exact commit you push." >&2
  git status --short >&2
  exit 1
fi

SHA="$(git rev-parse HEAD)"
FLAKY=()

run_gate() {
  local name="$1"; shift
  echo ""
  echo "=== gate: $name ==="
  if "$@"; then echo "--- $name: pass"; return 0; fi
  echo "--- $name FAILED - running it once more to tell a flake from a real failure"
  if "$@"; then
    echo "--- $name: passed on rerun - FLAKY, fix it"
    FLAKY+=("$name")
    return 0
  fi
  echo "--- $name: FAILED twice" >&2
  return 1
}

fail() { echo "" >&2; echo "gates: $1 failed on $SHA" >&2; exit 1; }

run_gate "hardcode ratchet" node scripts/hardcode-ratchet.mjs         || fail "hardcode ratchet"
run_gate "ui ratchet" node scripts/ui-ratchet.mjs                    || fail "ui ratchet"
run_gate "roofing words" node scripts/roofing-words-ratchet.mjs      || fail "roofing words"
run_gate "org scope"   node scripts/org-scope-check.mjs              || fail "org scope"
run_gate "jest"       npx jest --silent                              || fail "jest"
rm -rf .next/types  # stale route types from an earlier build fail tsc after a route is deleted
run_gate "typescript" env NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit -p .|| fail "typescript"
run_gate "lint"       npx next lint                                   || fail "lint"
# Next 14.1 can exit 0 after its compiler is killed (e.g. out of memory) without producing a build, so start from a clean
# .next and require the BUILD_ID it writes only on success.
build_gate() { rm -rf .next && env NODE_OPTIONS=--max-old-space-size=8192 npx next build && test -s .next/BUILD_ID; }
run_gate "build"      build_gate || fail "build"
if [ "$FAST" -eq 0 ]; then
  run_gate "phone suite" npx playwright test                              || fail "phone suite"
fi

# Nothing may have changed while the gates ran (a build or test must not dirty the tree).
if [ "$(git rev-parse HEAD)" != "$SHA" ] || [ -n "$(git status --porcelain)" ]; then
  echo "gates: the tree or HEAD changed while the gates ran." >&2
  git status --short >&2
  exit 1
fi

if [ "$FAST" -eq 1 ]; then
  echo ""
  echo "gates --fast: all gates except the phone suite passed on $SHA. Push the branch and let CI run everything;"
  echo "gates --fast: main takes the commit only after CI is green on that exact sha."
  if [ "${#FLAKY[@]}" -gt 0 ]; then echo "gates: flaky (passed only on rerun): ${FLAKY[*]}"; fi
  exit 0
fi

echo ""
echo "gates: ALL PASSED on $SHA (local confidence only - main needs CI green on this sha)"
if [ "${#FLAKY[@]}" -gt 0 ]; then echo "gates: flaky (passed only on rerun): ${FLAKY[*]}"; fi
