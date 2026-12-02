#!/usr/bin/env bash
# Protects main on GitHub (the OWNER runs this once; it is the only thing that actually enforces "CI green on the exact commit" - the
# local pre-push hook can be skipped with --no-verify). Needs a GitHub token with repo admin (gh auth login).
#   bash scripts/apply-main-ruleset.sh            prints the ruleset JSON and the command, changes nothing
#   bash scripts/apply-main-ruleset.sh --apply    creates the ruleset (or updates it if one named "main: CI green, fast-forward only" exists)
# Rules: required checks = every name in scripts/ci-required-checks.txt (from GitHub Actions, app id 15368); no deletion; no force
# push; linear history (fast-forward only, no merge commits); NO bypass actors, so admins are bound too.
# Docs and the manual `gh api` form: docs/ci-main-ruleset.md
set -eu
cd "$(git rev-parse --show-toplevel)"
NAME="main: CI green, fast-forward only"

JSON="$(node -e '
const fs = require("fs")
const names = fs.readFileSync("scripts/ci-required-checks.txt", "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
if (!names.length) { console.error("no required checks listed"); process.exit(1) }
process.stdout.write(JSON.stringify({
  name: process.argv[1],
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
  bypass_actors: [],
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "required_linear_history" },
    { type: "required_status_checks", parameters: {
      strict_required_status_checks_policy: false,
      do_not_enforce_on_create: false,
      required_status_checks: names.map((context) => ({ context, integration_id: 15368 })),
    } },
  ],
}, null, 2))
' "$NAME")"

echo "$JSON"
if [ "${1:-}" != "--apply" ]; then
  echo "" >&2
  echo "Not applied. To create it:  bash scripts/apply-main-ruleset.sh --apply" >&2
  exit 0
fi

EXISTING="$(gh api "repos/{owner}/{repo}/rulesets" --jq ".[] | select(.name == \"$NAME\") | .id" | head -1)"
if [ -n "$EXISTING" ]; then
  echo "$JSON" | gh api --method PUT "repos/{owner}/{repo}/rulesets/$EXISTING" --input - >/dev/null
  echo "updated ruleset $EXISTING" >&2
else
  echo "$JSON" | gh api --method POST "repos/{owner}/{repo}/rulesets" --input - >/dev/null
  echo "created ruleset" >&2
fi
