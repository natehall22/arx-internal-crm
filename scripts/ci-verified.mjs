#!/usr/bin/env node
// Is every required CI check green on this EXACT commit on GitHub?  node scripts/ci-verified.mjs <full-sha>
// Used by .githooks/pre-push for a push to main when there is no local `npm run gates` stamp. Exit 0 = yes; anything else = no.
// Fails CLOSED: gh missing, offline, not signed in, commit unknown to GitHub, a required check missing / running / failed / skipped.
// The required list is scripts/ci-required-checks.txt (checked against .github/workflows/ci.yml by a jest test), read from BOTH this
// checkout and origin/main and UNIONED, so a commit cannot weaken its own gate by deleting a name from the list it brings.
// The hook also runs THIS script from origin/main (not from the commit being pushed) once main has it.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

/** Checks that are green but only barely: passed on a re-run, or carry annotations (flaky Playwright retries are annotated). */
export function warningsFor(required, runs) {
  const out = []
  const actions = runs.filter((r) => r?.app?.slug === 'github-actions')
  for (const name of required) {
    const mine = actions.filter((r) => r.name === name)
    if (mine.length === 0) continue
    const latest = mine.reduce((a, b) => (b.id > a.id ? b : a))
    if (latest.conclusion !== 'success') continue
    if (mine.some((r) => r.id !== latest.id && ['failure', 'timed_out'].includes(r.conclusion))) out.push(`${name}: green only on a re-run (an earlier attempt on this commit failed)`)
    const n = latest.output?.annotations_count ?? 0
    if (n > 0) out.push(`${name}: green with ${n} annotation(s) - flaky tests retried; open the run and look`)
  }
  return out
}

export function unionLists(...lists) {
  return [...new Set(lists.flat())]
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

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 })
}

/** Local list (this checkout) union origin/main's list. A missing local file is an error; a missing origin/main one is not (first rollout). */
function loadRequired() {
  const top = git(['rev-parse', '--show-toplevel']).trim()
  const local = parseRequired(readFileSync(join(top, 'scripts/ci-required-checks.txt'), 'utf8'))
  let remote = []
  try { git(['fetch', '-q', 'origin', 'main']) } catch { /* offline: use the ref we have; GitHub is unreachable anyway and the run fails closed below */ }
  try { remote = parseRequired(git(['show', 'origin/main:scripts/ci-required-checks.txt'])) } catch { /* not on main yet */ }
  return unionLists(local, remote)
}

function main() {
  const sha = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) { console.error('usage: ci-verified.mjs <40-char commit sha>'); return 2 }
  let required
  try { required = loadRequired() } catch (e) { console.error(`ci-verified: cannot read the required-checks list: ${e.message}`); return 2 }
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
  for (const w of warningsFor(required, runs)) console.error(`ci-verified: WARNING ${w}`)
  console.log(`ci-verified: all ${required.length} required checks are green on ${sha}`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
