# Process detail: gates and pushing

> Read this when you touch: `scripts/gates.sh`, `.githooks/pre-push`, `.github/workflows/ci.yml`, `scripts/ci-*`, or when you are about to push / merge.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Core rules for this area (moved verbatim from the old CLAUDE.md "Key Rules — Never Violate")

- **Never push before every gate passes on the exact commit (2026-10-25, Nathan).** `npm run gates` (scripts/gates.sh: hardcode ratchet, jest, tsc, lint, build, phone suite; a failing gate is rerun once and a pass-on-rerun is reported as FLAKY) stamps the commit it passed on, and `.githooks/pre-push` refuses any push whose commit is not stamped. Install it once for the whole repo (checkout + every worktree): `bash scripts/install-hooks.sh`. The working tree must be clean when the gates run. Do not use `--no-verify`. CI (`.github/workflows/ci.yml`) runs the same checks on every PR and push to main.
  **Online flow (2026-12-02, Nathan; matches branch `chore/ci-gates`, which implements it — until that merges, the hook above is still the old one).** (1) Before pushing a branch run `npm run gates:fast` (every gate except the phone suite; never stamps). (2) Push the BRANCH: any non-main push is allowed, and `.github/workflows/ci.yml` runs every gate on that exact commit online (phone suite sharded). (3) When every check is green, fast-forward main to that same commit: `git push origin <sha>:main`. The hook lets a push to main through only with the local full-gates stamp OR GitHub showing all of `scripts/ci-required-checks.txt` green on that exact sha (`scripts/ci-verified.mjs`; fails closed without `gh`). A new CI job must be added to that list. Rebase onto main first so the commit CI saw is the one that lands; never push a different commit than the one CI tested. Batch: merge several finished branches to main together rather than one at a time.

## Review scaled to risk (2026-12-02, Nathan — replaces "Mandatory change review — no exceptions for size or type")

- **Full review** for anything touching money, permissions / auth, data writes, customer-facing output or migrations: bug-bot review + full collateral-impact sweep (edge/fringe cases, other features touching the same tables / routes / flags), then `/code-review` and `/security-review`. Done without being asked.
- **One quick review** for tests-only, docs, wording and styling changes.
- When unsure which bucket a change is in, it is the full one.

## Models (2026-12-02, Nathan)

- Anything touching money, permissions, signing, payroll or migrations is BUILT by the stronger model.
- Cheaper models build simple / UI / test work.
- Reviews (and fitting pieces together) are done by the stronger model.
