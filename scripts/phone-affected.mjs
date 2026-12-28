#!/usr/bin/env node
// Which phone-suite (Playwright) tests does this branch need?  node scripts/phone-affected.mjs [--base <sha>] [--files a b ...] [--json]
//
// Used by .github/workflows/ci.yml ("phone plan") on ORDINARY branches. They never run the whole suite: ship/* branches and manual full
// runs do (the workflow decides that without this script), and main only takes a commit with the whole suite green (scripts/ship-check.sh).
//
// How a changed file is mapped (no hand-kept list, so it cannot rot):
//   1. The harness page (app/dev-harness/[screen]/page.tsx) is one switch: `case 'name': return <Component ... />`. For each case the
//      script collects the components it names (through local helpers too), then every file those components import, transitively.
//   2. e2e/*.spec.ts: every test is tied to the harness screens it opens (`/dev-harness/<screen>` in its body, or its row of the
//      SCREENS / LAWN_CRAWL tables) and to a title pattern for `playwright --grep`.
//   3. Picked, at most MAX_AFFECTED_UNITS, in this order: edited tests of a changed spec (all of its tests if no test text changed), tests of
//      harness cases that changed, tests of screens that use a changed file (files used by the fewest screens first); ties in suite order.
// Result kind:  selected (those tests + smoke)   smoke (nothing maps: docs, API routes, migrations, config ... or the plan failed)
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HARNESS_PAGE = 'app/dev-harness/[screen]/page.tsx'

/** Always-on tests: the app shell loads and the nav renders. Each must match a real test title (jest checks). */
export const SMOKE_TITLES = ['desktop sidebar', "What's new shows no Needs-you box", 'nav shows the company name as text when it has no logo, never ARX']

/** Most test units a branch runs. A unit is 1 to 24 test cases, so this was sized by the largest selection in a replay of 40 branches:
 *  12 units = up to 129 cases; at about 3 s a case on GitHub (48 cases took 193 s, server start included) the job takes about 8 min. */
export const MAX_AFFECTED_UNITS = 12

const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css']
const SKIP_DIRS = new Set(['node_modules', '.next', '.git'])

export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\\/'"-]/g, '\\$&')

// ---------- module graph ----------

function isFile(p) { try { return statSync(p).isFile() } catch { return false } }

/** Resolve an import specifier written in file `from` (repo-relative) to a repo-relative file, or null (package / unresolvable). */
export function resolveImport(root, from, spec) {
  let base
  if (spec.startsWith('@/')) base = join(root, spec.slice(2))
  else if (spec.startsWith('.')) base = resolve(root, dirname(from), spec)
  else return null
  const tries = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => join(base, 'index' + e))]
  for (const t of tries) if (isFile(t)) return relative(root, t).split(sep).join('/')
  return null
}

const IMPORT_RES = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
]

export function importsOf(root, file, cache = new Map()) {
  if (cache.has(file)) return cache.get(file)
  let out = []
  if (/\.(tsx?|jsx?|mjs|cjs)$/.test(file) && isFile(join(root, file))) {
    const text = readFileSync(join(root, file), 'utf8')
    const set = new Set()
    for (const re of IMPORT_RES) for (const m of text.matchAll(re)) { const r = resolveImport(root, file, m[1]); if (r) set.add(r) }
    out = [...set]
  }
  cache.set(file, out)
  return out
}

export function closure(root, starts, cache = new Map()) {
  const seen = new Set()
  const stack = [...starts]
  while (stack.length) {
    const f = stack.pop()
    if (!f || seen.has(f)) continue
    seen.add(f)
    for (const n of importsOf(root, f, cache)) stack.push(n)
  }
  return seen
}

// ---------- harness page: screen -> files ----------

/** local name -> repo-relative file, for every import of the harness page that resolves inside the repo. */
export function importedNames(root, file, text) {
  const out = new Map()
  const re = /import\s+(?:type\s+)?([^'";]+?)\s+from\s*['"]([^'"]+)['"]/g
  for (const m of text.matchAll(re)) {
    const target = resolveImport(root, file, m[2])
    if (!target) continue
    const clause = m[1]
    const braces = clause.match(/\{([^}]*)\}/)
    const def = clause.replace(/\{[^}]*\}/, '').replace(/,/g, ' ').trim()
    for (const d of def.split(/\s+/).filter(Boolean)) if (d !== '*' && d !== 'as') out.set(d.replace(/^\*\s*as\s*/, ''), target)
    if (braces) for (const part of braces[1].split(',')) {
      const seg = part.trim().replace(/^type\s+/, '')
      if (!seg) continue
      const local = seg.includes(' as ') ? seg.split(' as ')[1].trim() : seg
      out.set(local, target)
    }
    const star = clause.match(/\*\s+as\s+(\w+)/)
    if (star) out.set(star[1], target)
  }
  return out
}

const IDENT = /[A-Za-z_$][\w$]*/g

/** Top-level `function X` / `const X` declarations of the page, name -> its source text (helpers a case may use). */
export function localDeclarations(text) {
  const out = new Map()
  const re = /^(?:export\s+default\s+|export\s+)?(?:async\s+)?(?:function\s+|const\s+|let\s+)([A-Za-z_$][\w$]*)/gm
  const starts = [...text.matchAll(re)].map((m) => ({ name: m[1], at: m.index }))
  starts.forEach((s, i) => out.set(s.name, text.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : text.length)))
  return out
}

/** screen name -> { files its case (and the local helpers it calls) imports directly, source: that case + helper text }. */
export function screenCases(root, text, pageFile = HARNESS_PAGE) {
  const names = importedNames(root, pageFile, text)
  const locals = localDeclarations(text)
  const sw = text.indexOf('switch (params.screen)')
  if (sw < 0) throw new Error(`${pageFile}: no "switch (params.screen)" found; update scripts/phone-affected.mjs`)
  const body = text.slice(sw)
  const caseRe = /^ {4}case '([^']+)':/gm
  const marks = [...body.matchAll(caseRe)].map((m) => ({ screen: m[1], at: m.index }))
  const defaultAt = body.search(/^ {4}default:/m)
  const result = new Map()
  let pending = []
  marks.forEach((mk, i) => {
    pending.push(mk.screen)
    const end = i + 1 < marks.length ? marks[i + 1].at : (defaultAt > mk.at ? defaultAt : body.length)
    const block = body.slice(mk.at, end).replace(caseRe, '')
    if (block.trim() === '') return // fall-through label: shares the next block
    const files = new Set()
    const seenLocal = new Set()
    let source = block.trim()
    const visit = (src) => {
      for (const id of src.match(IDENT) ?? []) {
        const f = names.get(id)
        if (f) files.add(f)
        if (locals.has(id) && !seenLocal.has(id) && id !== 'Harness') { seenLocal.add(id); source += locals.get(id).trimEnd(); visit(locals.get(id)) }
      }
    }
    visit(block)
    for (const s of pending) result.set(s, { files, source })
    pending = []
  })
  return result
}

// ---------- spec files: test -> screens + title pattern ----------

function staticTitle(src) {
  // first string literal of a `test(` / `test.describe(` call; template literals keep the text before the first ${
  const m = src.match(/^\s*(?:test|test\.describe)\s*\(\s*(?:`([^`]*)`|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/)
  if (!m) return null
  const t = m[1] ?? m[2] ?? m[3]
  const cut = t.indexOf('${')
  return (cut >= 0 ? t.slice(0, cut) : t).replace(/\\(['"`])/g, '$1')
}

/** Every test unit in the spec texts: { file, title (static text for --grep), screens: Set, text }. Loops over SCREENS / LAWN_CRAWL expand per row. */
export function parseSpecs(specTexts) {
  const units = []
  for (const [file, text] of Object.entries(specTexts)) {
    // The tables, once: rows are `{ name: 'x', path: '/dev-harness/y'`.
    const rows = (tableName) => {
      const i = text.search(new RegExp(`^const ${tableName}\\b`, 'm'))
      if (i < 0) return []
      const rest = text.slice(i)
      const end = rest.search(/^(?:for|test|const (?!${tableName}))\b/m)
      return [...rest.slice(0, end > 0 ? end : rest.length).matchAll(/\{\s*name:\s*'([^']+)',\s*path:\s*'\/dev-harness\/([\w-]+).*/g)].map((m) => ({ name: m[1], screen: m[2], row: m[0] }))
    }
    const screens = rows('SCREENS')
    const lawn = rows('LAWN_CRAWL')
    const blocks = text.split(/^(?=(?:test|test\.describe|for|const|let|function|async function|type)\b)/m)
    for (const block of blocks) {
      if (/^for \(const screen of SCREENS\)/.test(block)) {
        for (const r of screens) units.push({ file, title: `${r.name} / `, screens: new Set([r.screen]), text: r.row + block.trimEnd() })
        continue
      }
      if (/^for \(const screen of LAWN_CRAWL\)/.test(block)) {
        for (const r of lawn) units.push({ file, title: `lawn crawl / ${r.name} `, screens: new Set([r.screen]), text: r.row + block.trimEnd() })
        continue
      }
      const title = /^(?:test|test\.describe)\b/.test(block) ? staticTitle(block) : (block.match(/^for \([^)]*\) \{\s*\n\s*(test\([^\n]*)/) ? staticTitle(block.match(/^for \([^)]*\) \{\s*\n\s*(test\([^\n]*)/)[1]) : null)
      if (!title) continue
      const seen = new Set([...block.matchAll(/\/dev-harness\/([\w-]+)/g)].map((m) => m[1]))
      units.push({ file, title, screens: seen, text: block.trimEnd() })
    }
  }
  return units
}

export function readSpecs(root) {
  const dir = join(root, 'e2e')
  const out = {}
  for (const f of readdirSync(dir)) if (f.endsWith('.spec.ts')) out[`e2e/${f}`] = readFileSync(join(dir, f), 'utf8')
  return out
}

export function grepFor(titles) {
  return [...new Set(titles)].map(escapeRegExp).join('|')
}

// ---------- the plan ----------

const smokePlan = (reason, changed, screens = []) => ({ kind: 'smoke', reason, screens, grep: grepFor(SMOKE_TITLES), tests: SMOKE_TITLES.length, changed })

/** `before(file)` = that file's text at the base commit, or null. */
export function plan(root, changed, specTexts = readSpecs(root), before = () => null) {
  const files = changed.filter(Boolean)
  if (files.length === 0) return smokePlan('no changed files', 0)
  const units = parseSpecs(specTexts)
  const rank = new Map() // unit -> lowest wins
  const add = (u, r) => { if (!(rank.get(u) <= r)) rank.set(u, r) }

  for (const f of files.filter((f) => f in specTexts)) {
    const old = before(f)
    const was = new Set(old === null ? [] : parseSpecs({ [f]: old }).map((u) => u.text))
    const mine = units.filter((u) => u.file === f)
    const edited = mine.filter((u) => !was.has(u.text))
    for (const u of edited.length ? edited : mine) add(u, 0)
  }

  const screens = screenCases(root, readFileSync(join(root, HARNESS_PAGE), 'utf8'))
  const picked = new Set()
  const pick = (names, tier) => {
    for (const s of names) picked.add(s)
    for (const u of units) if (names.some((s) => u.screens.has(s))) add(u, tier * 10_000 + names.length)
  }
  const oldPage = files.includes(HARNESS_PAGE) ? before(HARNESS_PAGE) : null
  if (oldPage !== null) {
    const was = screenCases(root, oldPage)
    pick([...screens.keys()].filter((s) => was.get(s)?.source !== screens.get(s).source), 1)
  }
  const cache = new Map()
  const screenClosure = [...screens].map(([s, c]) => [s, closure(root, c.files, cache)])
  for (const f of files) pick(screenClosure.filter(([, set]) => set.has(f)).map(([s]) => s), 2)

  if (rank.size === 0) {
    const why = picked.size ? `touches screens (${[...picked].join(', ')}) that no test opens` : 'no changed file maps to a phone test'
    return smokePlan(`${why}; smoke only`, files.length, [...picked].sort())
  }
  const matched = units.filter((u) => rank.has(u)).sort((a, b) => rank.get(a) - rank.get(b))
  const chosen = matched.slice(0, MAX_AFFECTED_UNITS)
  return {
    kind: 'selected',
    reason: matched.length > chosen.length ? `${chosen.length} of ${matched.length} matching tests (cap ${MAX_AFFECTED_UNITS})` : `${chosen.length} matching tests`,
    screens: [...picked].sort(),
    grep: grepFor([...chosen.map((u) => u.title), ...SMOKE_TITLES]),
    tests: chosen.length,
    changed: files.length,
  }
}

// ---------- CLI ----------

function git(args, root) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function main() {
  const argv = process.argv.slice(2)
  const root = git(['rev-parse', '--show-toplevel'], process.cwd())
  const fi = argv.indexOf('--files')
  const bi = argv.indexOf('--base')
  let result
  try {
    let base = bi >= 0 ? argv[bi + 1] : undefined
    let files
    if (fi >= 0) files = argv.slice(fi + 1).filter((a) => !a.startsWith('--'))
    else {
      base ??= git(['merge-base', 'origin/main', 'HEAD'], root)
      files = git(['diff', '--name-only', '--no-renames', `${base}...HEAD`], root).split('\n').filter(Boolean)
    }
    const before = (f) => { try { return base ? git(['show', `${base}:${f}`], root) : null } catch { return null } }
    result = plan(root, files, readSpecs(root), before)
  } catch (e) {
    // Smoke, never an empty grep (that would run the whole suite on `next dev`). The full suite still runs on the ship branch.
    result = smokePlan(`plan failed (${String(e.message).split('\n')[0]}); smoke only`, 0)
    console.log(`::warning title=Phone plan::${result.reason}`)
  }
  if (argv.includes('--json')) process.stdout.write(JSON.stringify({ ...result, mode: 'affected' }, null, 2) + '\n')
  else console.log(`phone plan: ${result.kind} - ${result.reason}${result.tests ? ` (${result.tests} tests x 3 phones)` : ''}${result.screens.length ? `\n  screens: ${result.screens.join(', ')}` : ''}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=affected\nkind=${result.kind}\ngrep=${result.grep}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Phone plan: ${result.kind}\n${result.reason}\n\n${result.screens.length ? `Screens: ${result.screens.join(', ')}\n\n` : ''}Only these phone tests run on this branch; the full suite runs on the ship branch. Main needs it green on the exact commit: push it as ship/<name> (scripts/ship-check.sh).\n`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
