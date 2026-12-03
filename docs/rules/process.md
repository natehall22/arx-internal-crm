# Process detail: gates and pushing

> Read this when you touch: `scripts/gates.sh`, `.githooks/pre-push`, `.github/workflows/ci.yml`, `scripts/ci-*`, or when you are about to push / merge.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Core rules for this area (moved verbatim from the old CLAUDE.md "Key Rules — Never Violate")

- **Never push to main before every gate passed on the exact commit (2026-10-25, Nathan; online since 2026-12-02).** The gates (hardcode ratchet, roofing words, org scope, jest, tsc, lint, build, money e2e, and the phone suite in 4 shards on one production build) run in CI (`.github/workflows/ci.yml`) on every branch push, on that exact commit. Flow: (1) `npm run gates:fast` locally (everything but the phone suite; never stamps); (2) push the BRANCH (any non-main push is allowed); (3) when every check is green, `git push origin <sha>:main`, the same sha CI tested (rebase first, never push a different commit). `.githooks/pre-push` lets a push to main through ONLY when GitHub shows every check in `scripts/ci-required-checks.txt` green on that exact sha (`scripts/ci-verified.mjs`, run from origin/main, list = this checkout union origin/main; Vercel's preview status counts; fails closed without `gh`; deleting main is refused); `npm run gates` is local confidence only and unlocks nothing (a failed gate reruns whole once, pass-on-rerun = FLAKY). CI flaky retries are surfaced (annotations, job summary, a warning in the hook). The hook is skippable, so the owner applies the GitHub ruleset (`scripts/apply-main-ruleset.sh`, `docs/ci-main-ruleset.md`). Install the hook once: `bash scripts/install-hooks.sh`. Do not use `--no-verify`. A new CI job must be added to `scripts/ci-required-checks.txt` (test-enforced); to rename or remove a check, the owner changes the ruleset FIRST (`docs/ci-main-ruleset.md`, "Renaming or removing a check"), then the list change lands.
  **Online flow (2026-12-02, Nathan; matches branch `chore/ci-gates`, which implements it — until that merges, the hook above is still the old one).** (1) Before pushing a branch run `npm run gates:fast` (every gate except the phone suite; never stamps). (2) Push the BRANCH: any non-main push is allowed, and `.github/workflows/ci.yml` runs every gate on that exact commit online (phone suite sharded). (3) When every check is green, fast-forward main to that same commit: `git push origin <sha>:main`. The hook lets a push to main through only with the local full-gates stamp OR GitHub showing all of `scripts/ci-required-checks.txt` green on that exact sha (`scripts/ci-verified.mjs`; fails closed without `gh`). A new CI job must be added to that list. Rebase onto main first so the commit CI saw is the one that lands; never push a different commit than the one CI tested. Batch: merge several finished branches to main together rather than one at a time.

## Review scaled to risk (2026-12-02, Nathan — replaces "Mandatory change review — no exceptions for size or type")

- **Full review** for anything touching money, permissions / auth, data writes, customer-facing output or migrations: bug-bot review + full collateral-impact sweep (edge/fringe cases, other features touching the same tables / routes / flags), then `/code-review` and `/security-review`. Done without being asked.
- **One quick review** for tests-only, docs, wording and styling changes.
- When unsure which bucket a change is in, it is the full one.

## Models (2026-12-02, Nathan)

- Anything touching money, permissions, signing, payroll or migrations is BUILT by the stronger model.
- Cheaper models build simple / UI / test work.
- Reviews (and fitting pieces together) are done by the stronger model.
