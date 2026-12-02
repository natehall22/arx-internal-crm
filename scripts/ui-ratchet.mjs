#!/usr/bin/env node
// UI ratchet: the off-kit UI styles (hand-made radii, shadows, titles, solid buttons, pills, back links, cards) may only shrink.
// Same shape as scripts/hardcode-ratchet.mjs. The rules live in scripts/ui-ratchet-rules.cjs (one definition, also used by the
// ESLint warning and lib/__tests__/ui-ratchet.test.ts). Per-file counts are grandfathered in scripts/ui-baseline.json; the rule
// is per GROUP across the repo, so moving code is fine and adding an off-kit style is not.
//
//   node scripts/ui-ratchet.mjs            check (gate)
//   node scripts/ui-ratchet.mjs --update   shrink the baseline after you removed styles (refuses while anything grew)
//   node scripts/ui-ratchet.mjs --init     one-time creation of the baseline
// Opt out one line with a `ui-ok: <why>` comment on it. Design: design-crm-layout-system.md section 4.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { GROUP_NAMES, countLine, INCLUDE, EXCLUDE } = require('./ui-ratchet-rules.cjs')

process.chdir(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim())
const BASELINE = 'scripts/ui-baseline.json'

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return [...new Set(out.split('\0'))].filter((f) => f && INCLUDE.test(f) && !EXCLUDE.test(f))
}

function scan() {
  const counts = {}
  const hits = {}
  for (const file of trackedFiles()) {
    if (!existsSync(file)) continue
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const [g, n] of Object.entries(countLine(line))) {
        ;((counts[file] ||= {})[g] ||= 0)
        counts[file][g] += n
        ;((hits[file] ||= {})[g] ||= []).push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`)
      }
    })
  }
  return { counts, hits }
}

const sortKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, typeof o[k] === 'object' ? sortKeys(o[k]) : o[k]]))
const groupTotals = (c) => {
  const t = Object.fromEntries(GROUP_NAMES.map((g) => [g, 0]))
  for (const groups of Object.values(c)) for (const [g, n] of Object.entries(groups)) t[g] = (t[g] || 0) + n
  return t
}
const total = (c) => Object.values(groupTotals(c)).reduce((a, b) => a + b, 0)

const { counts, hits } = scan()
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {}
const now = groupTotals(counts)
const allowed = groupTotals(baseline)

let mainTotals = null
try {
  mainTotals = groupTotals(JSON.parse(execFileSync('git', ['show', `origin/main:${BASELINE}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })))
} catch {
  // origin/main has no UI baseline yet (first rollout) or is not fetched: nothing to compare against.
}
const raised = mainTotals ? GROUP_NAMES.filter((g) => allowed[g] > mainTotals[g]) : []

if (process.argv.includes('--init')) {
  if (existsSync(BASELINE) || mainTotals) {
    console.error('ui-ratchet: a baseline already exists (here or on origin/main); use --update (shrink only).')
    process.exit(1)
  }
  writeFileSync(BASELINE, JSON.stringify(sortKeys(counts), null, 2) + '\n')
  console.log(`ui-ratchet: baseline created: ${total(counts)} off-kit styles in ${Object.keys(counts).length} files.`, now)
  process.exit(0)
}

if (raised.length) {
  console.error(`ui-ratchet: ${BASELINE} allows more than origin/main does for: ${raised.join(', ')}. The baseline can only go down.`)
  process.exit(1)
}

const growth = GROUP_NAMES.filter((g) => now[g] > allowed[g])
if (growth.length) {
  console.error('ui-ratchet: NEW off-kit UI styles. Use the kit (components/ui: Card, Button, PageHeader, StatusPill, BackLink, StatTiles; rounded-ui; shadow-sm).')
  for (const g of growth) console.error(`\n  [${g}] ${now[g]} found, ${allowed[g]} allowed`)
  console.error('\nFiles that now hold more than before:')
  for (const [file, groups] of Object.entries(counts))
    for (const [g, n] of Object.entries(groups))
      if (growth.includes(g) && n > (baseline[file]?.[g] ?? 0)) {
        console.error(`\n  ${file}  [${g}]  ${n} now, ${baseline[file]?.[g] ?? 0} before`)
        for (const h of hits[file][g]) console.error(`    ${h}`)
      }
  console.error('\nThe baseline cannot be raised. Use the kit piece, or add `ui-ok: <why>` on the line when it truly must differ.')
  process.exit(1)
}

if (process.argv.includes('--update')) {
  writeFileSync(BASELINE, JSON.stringify(sortKeys(counts), null, 2) + '\n')
  console.log(`ui-ratchet: baseline lowered from ${total(baseline)} to ${total(counts)}.`, now)
  process.exit(0)
}
const shrunk = total(baseline) - total(counts)
console.log(`ui-ratchet: pass (${total(counts)} grandfathered${shrunk > 0 ? `; ${shrunk} removed - run with --update to lock that in` : ''}).`, JSON.stringify(now))
