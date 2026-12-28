#!/usr/bin/env bash
# Can this commit go to main?  bash scripts/ship-check.sh [<sha-or-ref>]   (default HEAD)
# Exit 0 only when GitHub shows EVERY required check green on that exact sha, which includes "phone build" and "phone suite N/4" (they exist
# only on a ship/* branch or a manual run; a ship run tests the affected pages, or the whole suite when the change is shared or unclear:
# the run's "phone plan" summary says which), and no other check or status on it is red.
# A run of the affected-only mode ("phone affected") reports under a different, non-required name, so it can never satisfy this.
# .githooks/pre-push runs this same script (taken from origin/main) for every push to main, so the hook and this command cannot disagree.
set -u
ref="${1:-HEAD}"
sha="$(git rev-parse --verify -q "${ref}^{commit}")" || { echo "ship-check: '${ref}' is not a commit in this checkout" >&2; exit 2; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
verifier="${SHIP_CHECK_VERIFIER:-$here/ci-verified.mjs}"
command -v node >/dev/null 2>&1 || { echo "ship-check: node is not available" >&2; exit 2; }
[ -f "$verifier" ] || { echo "ship-check: verifier not found: $verifier" >&2; exit 2; }
out="$(node "$verifier" "$sha" 2>&1)"; rc=$?
printf '%s\n' "$out" >&2
if [ "$rc" -eq 0 ]; then
  echo "ship-check: OK. Every required check is green on $sha. Land it:  git push origin $sha:main" >&2
  exit 0
fi
if printf '%s\n' "$out" | grep -Eq '^ci-verified: phone (build|suite)'; then
  echo "ship-check: no completed phone-suite run on $sha. Start one (the same sha, no rebuild of the commit):" >&2
  echo "ship-check:   git push origin $sha:refs/heads/ship/<short-name>" >&2
  echo "ship-check:   or, for a branch already on GitHub:  gh workflow run ci.yml --ref <branch> -f full=true" >&2
fi
exit "$rc"
