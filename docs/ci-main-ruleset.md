# Protecting main (GitHub ruleset)

The pre-push hook (`.githooks/pre-push`) only helps people who have it installed and do not use `--no-verify`. The ruleset below is what
enforces "main takes a commit only when CI is green on that exact commit" for everyone, including admins.

What it does for `refs/heads/main`:
- required status checks = every name in `scripts/ci-required-checks.txt`, from the GitHub Actions app (id 15368), so a check posted by
  anything else does not count;
- no deletion, no force push (`non_fast_forward`), linear history only (a fast-forward of a tested commit; no merge commits);
- no bypass actors, so admins and the owner are bound too (to change it, edit or disable the ruleset in Settings -> Rules).

Flow it allows: push the branch, wait for CI, `git push origin <sha>:main`. GitHub accepts a direct push to a ref with required checks
only when the commit already has them green, which is exactly the tested commit.

Apply it once (owner, `gh auth login` with repo admin). The script generates the JSON from `scripts/ci-required-checks.txt`, so the
list cannot drift from the workflow; run it again after adding a CI job (it updates the same ruleset):

```
bash scripts/apply-main-ruleset.sh            # prints the JSON, changes nothing
bash scripts/apply-main-ruleset.sh --apply    # creates / updates the ruleset
```

The equivalent single command (names shown for the current list; the script is the source of truth):

```
gh api --method POST repos/{owner}/{repo}/rulesets --input - <<'JSON'
{
  "name": "main: CI green, fast-forward only",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "bypass_actors": [],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    { "type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": false,
      "do_not_enforce_on_create": false,
      "required_status_checks": [
        { "context": "hardcode ratchet", "integration_id": 15368 },
        { "context": "ui ratchet", "integration_id": 15368 },
        { "context": "roofing words", "integration_id": 15368 },
        { "context": "org scope", "integration_id": 15368 },
        { "context": "jest", "integration_id": 15368 },
        { "context": "typescript", "integration_id": 15368 },
        { "context": "lint", "integration_id": 15368 },
        { "context": "build", "integration_id": 15368 },
        { "context": "phone build", "integration_id": 15368 },
        { "context": "phone suite 1/4", "integration_id": 15368 },
        { "context": "phone suite 2/4", "integration_id": 15368 },
        { "context": "phone suite 3/4", "integration_id": 15368 },
        { "context": "phone suite 4/4", "integration_id": 15368 },
        { "context": "money e2e", "integration_id": 15368 }
      ]
    } }
  ]
}
JSON
```

Notes:
- Adding or renaming a check: re-run `bash scripts/apply-main-ruleset.sh --apply` (and update the list above) in the same change; the hook warns while the live ruleset lacks a name that main's list has.
- The hook also treats any other failing or pending check or commit status on the sha as a blocker (Vercel's preview status counts).
- If a check is renamed in `ci.yml`, change `scripts/ci-required-checks.txt` and re-run the script, or main will wait forever for the old name.
- Pushing the tested commit to main does not re-run CI (the workflow ignores main pushes; the sha already carries its checks). A matrix job skipped on an ordinary branch never reports its expanded name (`phone suite 1/4`), so the ruleset keeps waiting for a `ship/*` or manual run on that sha (a ship run may test only the changed pages: `docs/rules/process.md`, "Fast CI"). `bash scripts/ship-check.sh <sha>` answers the same question locally.

## Renaming or removing a check

The required list only grows on its own: `ci-verified.mjs` requires every name in this checkout's `scripts/ci-required-checks.txt`
UNION the one on origin/main, so a commit cannot drop a check to get itself through. To rename or remove a check without `--no-verify`:

1. Owner changes the GitHub ruleset first: edit `scripts/ci-required-checks.txt` locally (new name in, old name out) and run
   `bash scripts/apply-main-ruleset.sh --apply` (it updates the same ruleset). From now on GitHub no longer requires the old name.
2. Then land the list change as a normal commit: push the branch (CI produces the new name), wait for green, `git push origin <sha>:main`.
   The hook asks GitHub what the live ruleset requires (`rules/branches/main`); a name is dropped only when the pushed list no longer has it, no active rule requires it, AND the live ruleset
   contains every name of the pushed list (proof the owner applied this exact list). Otherwise it stays required, and nothing is dropped if the ruleset cannot be read.

While step 1 is done and step 2 has not landed, pushes of older commits to main are refused (they lack the new check), which is the safe
direction. Adding a check is the reverse: add the job and the name in one commit; it is required from that commit on.
