#!/usr/bin/env node
// Is every required CI check green on this EXACT commit on GitHub?  node scripts/ci-verified.mjs <full-sha>
// Used by .githooks/pre-push for a push to main when there is no local `npm run gates` stamp. Exit 0 = yes; anything else = no.
// Fails CLOSED: gh missing, offline, not signed in, commit unknown to GitHub, a required check missing / running / failed / skipped.
// The required list is scripts/ci-required-checks.txt (checked against .github/workflows/ci.yml by a jest test).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Pure: names of required checks that are NOT green. `runs` = GitHub check-runs, `statuses` = commit statuses. */
export function failingChecks(required, runs, statuses) {
  const problems = []
  // Only GitHub Actions' own runs count (another app or a status could otherwise post a check with a required name).
  const actions = runs.filter((r) => r?.app?.slug === 'github-actions')
  for (const name of required) {
    const mine = actions.filter((r) => r.name === name)
    if (mine.length === 0) { problems.push(`${name}: no run on this commit`); continue }
    // A re-run creates a newer check run with the same name: the newest one is the verdict.
    const latest = mine.reduce((a, b) => (b.id > a.id ? b : a))
    if (latest.status !== 'completed') problems.push(`${name}: still ${latest.status}`)
    else if (latest.conclusion !== 'success') problems.push(`${name}: ${latest.conclusion}`)
  }
  // Any other check run or commit status on the commit that is not green also blocks (a failing check someone added later).
  const known = new Set(required)
  for (const r of actions) {
    if (known.has(r.name)) continue
    const latest = actions.filter((x) => x.name === r.name).reduce((a, b) => (b.id > a.id ? b : a))
    if (latest.id !== r.id) continue
    if (latest.status === 'completed' && !['success', 'skipped', 'neutral'].includes(latest.conclusion)) problems.push(`${r.name}: ${latest.conclusion}`)
  }
  const byContext = new Map()
  for (const st of statuses) if (!byContext.has(st.context) || st.id > byContext.get(st.context).id) byContext.set(st.context, st)
  for (const st of byContext.values()) if (st.state !== 'success') problems.push(`status ${st.context}: ${st.state}`)
  return problems
}

export function parseRequired(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
}

/** Every item of a paginated list, one compact JSON per line (`--jq` runs per page, so this works on any gh that has --paginate). */
function items(path, jq) {
  const out = gh(['api', '--paginate', '-H', 'Accept: application/vnd.github+json', path, '--jq', jq])
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

function main() {
  const sha = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) { console.error('usage: ci-verified.mjs <40-char commit sha>'); return 2 }
  const here = dirname(fileURLToPath(import.meta.url))
  // The list from the commit being pushed would let a commit weaken its own gate; use the one in the working copy that runs the
  // hook (a checkout of main or a branch rebased on it). The jest test keeps it equal to ci.yml.
  const required = parseRequired(readFileSync(join(here, 'ci-required-checks.txt'), 'utf8'))
  if (required.length === 0) { console.error('ci-verified: the required-checks list is empty'); return 2 }
  try { gh(['--version']) } catch { console.error('ci-verified: the GitHub CLI (gh) is not available'); return 2 }
  let runs, statuses
  try {
    runs = items(`repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '.check_runs[] | tojson')
    statuses = items(`repos/{owner}/{repo}/commits/${sha}/statuses?per_page=100`, '.[] | tojson')
  } catch (e) {
    console.error(`ci-verified: could not read GitHub's checks for ${sha} (offline, not signed in, or the commit is not on GitHub yet): ${String(e.stderr || e.message).trim().split('\n')[0]}`)
    return 2
  }
  const problems = failingChecks(required, runs, statuses)
  if (problems.length) { for (const p of problems) console.error(`ci-verified: ${p}`); return 1 }
  console.log(`ci-verified: all ${required.length} required checks are green on ${sha}`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
