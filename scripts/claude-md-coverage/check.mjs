#!/usr/bin/env node
// CLAUDE.md coverage check (2026-12-02, owner-approved restructure).
//
// CLAUDE.md used to hold every rule (1,196 lines). It is now a short core plus docs/rules/*.md. This check proves no rule
// was lost in the move: every sentence of the frozen old file (CLAUDE.md.2026-12-02.snapshot, here) must still appear,
// word for word, in CLAUDE.md + docs/rules/*.md, or be listed in exceptions.json with the reason it changed.
//
// Comparison is on normalized text: whitespace collapsed; Known Redundancy numbers ignored (they were renumbered to KR-n);
// unit = one sentence of one paragraph / list item / table row of the old file.
//
// Also checks: CLAUDE.md stays short (MAX_CORE_LINES), and its rules index and docs/rules/ list the same files.
//
// Retiring a rule later on purpose: delete it from docs/rules and add its old sentence to exceptions.json with the reason.
//   node scripts/claude-md-coverage/check.mjs            (exit 1 with the missing sentences)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const MAX_CORE_LINES = 260

export function normalize(s) {
  return s
    .replace(/\s+/g, ' ')
    .replace(/\*\*Known Redundancy additions \([^)]*\):\*\*/g, '') // label replaced by per-entry KR-n
    .replace(/(?:KR[- ]?#?|#)\d+[a-z]?\b/g, '') // KR-12, KR #30, #3b
    .replace(/\(\d+[a-z]?(?=[,)])/g, '(') // (15) (32, recount)
    .replace(/\|\s*\d+[a-z]?\s*\|/g, '| |') // | 15 | table number cell
    .replace(/Known Redundancy \d+[a-z]?/g, 'Known Redundancy')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([:),.;'])/g, '$1')
    .trim()
}

// Paragraphs, list items and table rows of the old file, each split into sentences.
export function oldUnits(text) {
  const units = []
  let cur = []
  const flush = () => { if (cur.length) units.push(cur.join(' ')); cur = [] }
  for (const line of text.split('\n')) {
    if (line.trim() === '') { flush(); continue }
    if (/^(- |\| |#|\d+\. )/.test(line)) flush()
    cur.push(line)
    if (line.startsWith('#')) flush() // a heading is its own unit
  }
  flush()
  const out = []
  for (const u of units) {
    for (const s of normalize(u).split(/(?<=[.!?:;])\s+/)) if (s.replace(/[-|*\s]/g, '').length > 1) out.push(s)
  }
  return out
}

export function check() {
  const problems = []
  const snapshot = fs.readFileSync(path.join(here, 'CLAUDE.md.2026-12-02.snapshot'), 'utf8')
  const exceptions = JSON.parse(fs.readFileSync(path.join(here, 'exceptions.json'), 'utf8'))
  const core = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')
  const rulesDir = path.join(root, 'docs', 'rules')
  const ruleFiles = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md')).sort()
  const corpus = normalize([core, ...ruleFiles.map((f) => fs.readFileSync(path.join(rulesDir, f), 'utf8'))].join('\n\n'))

  const usedExceptions = new Set()
  // An exception with "section" retires a whole "## Heading" section of the snapshot (up to the next "## ").
  let snapText = snapshot
  exceptions.forEach((e, i) => {
    if (!e.section) return
    const start = snapText.indexOf(`\n${e.section}\n`)
    if (start < 0) return
    const next = snapText.indexOf('\n## ', start + 1)
    const body = snapText.slice(start, next < 0 ? undefined : next).split('\n')
    const kept = body.filter((ln, k) => k === 0 || !ln.trim() || (e.keep || []).some((p) => ln.startsWith(p)))
    snapText = snapText.slice(0, start) + kept.join('\n') + (next < 0 ? '' : snapText.slice(next))
    usedExceptions.add(i)
  })
  for (const s of oldUnits(snapText)) {
    if (corpus.includes(s)) continue
    const ex = exceptions.findIndex((e) => e.old && s.includes(normalize(e.old)))
    if (ex >= 0) { usedExceptions.add(ex); continue }
    problems.push(`missing from CLAUDE.md + docs/rules: ${s.slice(0, 220)}`)
  }
  exceptions.forEach((e, i) => {
    if (!usedExceptions.has(i)) problems.push(`exceptions.json entry no longer needed (its text is present or gone from the snapshot): ${(e.old || e.section).slice(0, 120)}`)
    if (!e.reason) problems.push(`exceptions.json entry has no reason: ${(e.old || e.section).slice(0, 120)}`)
  })

  const coreLines = core.split('\n').length
  if (coreLines > MAX_CORE_LINES) problems.push(`CLAUDE.md is ${coreLines} lines (max ${MAX_CORE_LINES}): move detail into docs/rules/<area>.md`)

  const indexed = new Set([...core.matchAll(/docs\/rules\/([a-z0-9-]+\.md)/g)].map((m) => m[1]))
  for (const f of ruleFiles) if (!indexed.has(f)) problems.push(`docs/rules/${f} is not listed in the CLAUDE.md rules index`)
  for (const f of indexed) if (!ruleFiles.includes(f)) problems.push(`CLAUDE.md lists docs/rules/${f}, which does not exist`)
  for (const f of ruleFiles) {
    const head = fs.readFileSync(path.join(rulesDir, f), 'utf8').split('\n').slice(0, 4).join('\n')
    if (!/Read this when you touch/.test(head)) problems.push(`docs/rules/${f} has no "Read this when you touch" line at the top`)
  }
  return problems
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const problems = check()
  if (problems.length) {
    console.error(problems.join('\n'))
    console.error(`\nclaude-md coverage: ${problems.length} problem(s)`)
    process.exit(1)
  }
  console.log('claude-md coverage: every old CLAUDE.md sentence is present (or listed in exceptions.json)')
}
