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

/** Branch-only helpers of ci.yml that route / pre-check the phone suite. They never prove anything for main (the FULL suite's own required checks do),
 *  so a red or flaky one on a sha whose full suite is green must not block it. "iPhone app build" (ios-build.yml) says nothing about the
 *  website main deploys, and GitHub's Mac machines are often not available. */
export const ADVISORY_CHECKS = ['phone plan', 'phone affected', 'iPhone app build']

/** A skipped job, or the literal unexpanded name of a skipped matrix job (`phone suite ${{ matrix.shard }}/4`), is not a verdict. */
const isLiteralName = (name) => String(name).includes('${{')

/** The run that decides a required name: the newest run that is NOT skipped (a later affected-only run on the same sha skips the full-suite
 *  jobs and must not erase a green full run). null = no run; { skippedOnly: true } = every run was skipped. */
export function verdictRun(runs, name) {
  const mine = runs.filter((r) => r.name === name)
  if (mine.length === 0) return null
  const real = mine.filter((r) => !(r.status === 'completed' && r.conclusion === 'skipped'))
  if (real.length === 0) return { skippedOnly: true }
  return real.reduce((a, b) => (b.id > a.id ? b : a))
}

/** Pure: names of required checks that are NOT green. `runs` = GitHub check-runs, `statuses` = commit statuses. */
export function failingChecks(required, runs, statuses) {
  const problems = []
  // Only GitHub Actions' own runs count (another app or a status could otherwise post a check with a required name).
  const actions = runs.filter((r) => r?.app?.slug === 'github-actions')
  for (const name of required) {
    const latest = verdictRun(actions, name)
    if (latest === null) { problems.push(`${name}: no run on this commit`); continue }
    if (latest.skippedOnly) { problems.push(`${name}: skipped`); continue }
    if (latest.status !== 'completed') problems.push(`${name}: still ${latest.status}`)
    else if (latest.conclusion !== 'success') problems.push(`${name}: ${latest.conclusion}`)
  }
  // Any other check run or commit status on the commit that is not green also blocks (a failing check someone added later).
  const known = new Set(required)
  for (const r of actions) {
    if (known.has(r.name) || ADVISORY_CHECKS.includes(r.name) || isLiteralName(r.name)) continue
    const latest = actions.filter((x) => x.name === r.name).reduce((a, b) => (b.id > a.id ? b : a))
    if (latest.id !== r.id) continue
    if (latest.status === 'completed' && !['success', 'skipped', 'neutral'].includes(latest.conclusion)) problems.push(`${r.name}: ${latest.conclusion}`)
  }
  const byContext = new Map()
  for (const st of statuses) if (!byContext.has(st.context) || st.id > byContext.get(st.context).id) byContext.set(st.context, st)
  for (const st of byContext.values()) if (st.state !== 'success') problems.push(`status ${st.context}: ${st.state}`)
  return problems
}

/** Title scripts/playwright-flaky.mjs puts on its annotations. Every check also carries runner / deprecation annotations; only OUR title counts. */
export const FLAKY_ANNOTATION_TITLE = 'Flaky test'

/** Checks that are green but only barely: passed on a re-run, or retried flaky tests. `flakyByRun` = { [check run id]: number of 'Flaky test' annotations }. */
export function warningsFor(required, runs, flakyByRun = {}) {
  const out = []
  const actions = runs.filter((r) => r?.app?.slug === 'github-actions')
  for (const name of required) {
    const mine = actions.filter((r) => r.name === name)
    const latest = verdictRun(actions, name)
    if (!latest || latest.skippedOnly || latest.conclusion !== 'success') continue
    if (mine.some((r) => r.id !== latest.id && ['failure', 'timed_out'].includes(r.conclusion))) out.push(`${name}: green only on a re-run (an earlier attempt on this commit failed)`)
    const n = flakyByRun[latest.id] ?? 0
    if (n > 0) out.push(`${name}: green with ${n} flaky test(s) that passed only on retry; open the run and look`)
  }
  return out
}

export function unionLists(...lists) {
  return [...new Set(lists.flat())]
}

/**
 * Required names = this checkout's list UNION origin/main's, so a commit cannot weaken its own gate. The one way a name leaves
 * (a check is renamed or removed): `live` = the union of the required checks of EVERY active rule on main (null when none / unreadable:
 * nothing is dropped), and a name is dropped only when (1) the pushed list no longer has it, (2) no active rule requires it, AND
 * (3) the live set contains EVERY name of the pushed list - proof the owner applied this exact list (a stale or partial ruleset
 * never lets anything go). The owner changes the ruleset first (docs/ci-main-ruleset.md), then the list change lands.
 */
export function effectiveRequired(local, remote, live) {
  const set = live ? new Set(live) : null
  const applied = set !== null && local.every((n) => set.has(n))
  const kept = remote.filter((n) => local.includes(n) || !applied || set.has(n))
  return unionLists(local, kept)
}

/** Names origin/main's list requires that the live ruleset does not: the ruleset is stale (or missing: live === null => all of them). */
export function staleRulesetNames(remote, live) {
  const set = new Set(live || [])
  return remote.filter((n) => !set.has(n))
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

/** This checkout's list and origin/main's list. A missing local file is an error; a missing origin/main one is not (first rollout). */
function loadLists() {
  const top = git(['rev-parse', '--show-toplevel']).trim()
  const local = parseRequired(readFileSync(join(top, 'scripts/ci-required-checks.txt'), 'utf8'))
  let remote = []
  try { git(['fetch', '-q', 'origin', 'main']) } catch { /* offline: use the ref we have; GitHub is unreachable anyway and the run fails closed below */ }
  try { remote = parseRequired(git(['show', 'origin/main:scripts/ci-required-checks.txt'])) } catch { /* not on main yet */ }
  return { local, remote }
}

/** Contexts the live ruleset on main requires, or null (no such rule, or unreadable). */
function rulesetContexts() {
  try {
    const out = gh(['api', '--paginate', 'repos/{owner}/{repo}/rules/branches/main', '--jq', '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'])
    const names = out.split('\n').map((l) => l.trim()).filter(Boolean)
    return names.length ? names : null
  } catch { return null }
}

/** { [run id]: count of "Flaky test" annotations } for the required runs that carry any annotation at all. */
function flakyCounts(required, runs) {
  const out = {}
  for (const r of runs) {
    if (r?.app?.slug !== 'github-actions' || !required.includes(r.name) || !(r.output?.annotations_count > 0)) continue
    try {
      const n = items(`repos/{owner}/{repo}/check-runs/${r.id}/annotations?per_page=100`, '.[] | tojson').filter((a) => a.title === FLAKY_ANNOTATION_TITLE).length
      if (n > 0) out[r.id] = n
    } catch { /* annotations unreadable: no warning, the verdict does not depend on them */ }
  }
  return out
}

function main() {
  const sha = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) { console.error('usage: ci-verified.mjs <40-char commit sha>'); return 2 }
  try { gh(['--version']) } catch { console.error('ci-verified: the GitHub CLI (gh) is not available'); return 2 }
  let required
  let remoteList = []
  const live = rulesetContexts()
  try { const { local, remote } = loadLists(); remoteList = remote; required = effectiveRequired(local, remote, live) } catch (e) { console.error(`ci-verified: cannot read the required-checks list: ${e.message}`); return 2 }
  if (required.length === 0) { console.error('ci-verified: the required-checks list is empty'); return 2 }
  let runs, statuses
  try {
    runs = items(`repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100&filter=all`, '.check_runs[] | tojson')
    statuses = items(`repos/{owner}/{repo}/commits/${sha}/statuses?per_page=100`, '.[] | tojson')
  } catch (e) {
    console.error(`ci-verified: could not read GitHub's checks for ${sha} (offline, not signed in, or the commit is not on GitHub yet): ${String(e.stderr || e.message).trim().split('\n')[0]}`)
    return 2
  }
  const problems = failingChecks(required, runs, statuses)
  if (problems.length) { for (const p of problems) console.error(`ci-verified: ${p}`); return 1 }
  const stale = staleRulesetNames(remoteList, live)
  if (stale.length) console.error(`ci-verified: WARNING the GitHub ruleset on main is stale or missing (${live ? `it lacks: ${stale.join(', ')}` : 'no required-checks rule found'}) - the owner should run: bash scripts/apply-main-ruleset.sh --apply`)
  for (const w of warningsFor(required, runs, flakyCounts(required, runs))) console.error(`ci-verified: WARNING ${w}`)
  console.log(`ci-verified: all ${required.length} required checks are green on ${sha}`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
