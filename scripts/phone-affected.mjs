#!/usr/bin/env node
// Which phone-suite (Playwright) tests does this branch need?  node scripts/phone-affected.mjs [--base <sha>] [--files a b ...] [--json]
//
// Used by .github/workflows/ci.yml ("phone plan") on ORDINARY branches. Ship branches (ship/*), a manual run and any change to shared UI
// run the whole sharded suite instead; main only ever takes a commit with the whole suite green (scripts/ship-check.sh).
//
// How a changed file is mapped (no hand-kept list, so it cannot rot):
//   1. The harness page (app/dev-harness/[screen]/page.tsx) is one switch: `case 'name': return <Component ... />`. For each case the
//      script collects the components it names (through local helpers too), then every file those components import, transitively.
//   2. e2e/*.spec.ts: every test is tied to the harness screens it opens (`/dev-harness/<screen>` in its body, or its row of the
//      SCREENS / LAWN_CRAWL tables) and to a title pattern for `playwright --grep`.
//   3. A changed file inside a screen's import closure selects that screen's tests.
// Result kind:  full (shared UI / config / harness / e2e itself, or a file the harness uses that no screen claims)
//               selected (the matching tests)   smoke (nothing maps: docs, API routes, migrations, tests, scripts ...)
// Every doubt resolves to "full" or to a bigger selection, never to a smaller one.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HARNESS_PAGE = 'app/dev-harness/[screen]/page.tsx'
// Roots whose imports touch EVERY screen (server shell, middleware): a change anywhere under them is a full run.
const ALWAYS_ROOTS = ['middleware.ts', 'app/layout.tsx', 'app/dev-harness/layout.tsx']

/** Changed paths that can restyle or break every screen, or change how the suite runs. */
export const FULL_TRIGGERS = [
  /^components\/ui\//,
  /^components\/(Nav|NavGroups)\.tsx$/,
  /^app\/globals\.css$/,
  /^app\/layout\.tsx$/,
  /^tailwind\.config\./,
  /^postcss\.config\./,
  /^playwright\.config\./,
  /^e2e\//,
  /^app\/dev-harness\//,
  /^lib\/dev-harness\.ts$/,
  /^middleware\.ts$/,
  /^next\.config\./,
  /^tsconfig.*\.json$/,
  /^package(-lock)?\.json$/,
  /^\.github\//,
  /^public\//,
  /^scripts\/(phone-affected|ship-check|ci-)/,
]

/** Always-on tests when nothing maps: the app shell loads and the nav renders. Each must match a real test title (jest checks). */
export const SMOKE_TITLES = ['desktop sidebar', "What's new shows no Needs-you box", 'nav shows the company name as text when it has no logo, never ARX']

/** Above this many selected test units (about 3 phone runs and 1-3 variants each; measured locally on next dev: about 3.5 s per test case, 2 workers)
 *  the affected job would take as long as the full sharded run (about 9 min), so run the full suite instead. 40 units is roughly 7 min. */
export const MAX_AFFECTED_UNITS = 40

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

/** screen name -> set of repo files its case (and the local helpers it calls) imports directly. */
export function screenDirectFiles(root, pageFile = HARNESS_PAGE) {
  const text = readFileSync(join(root, pageFile), 'utf8')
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
    const visit = (src) => {
      for (const id of src.match(IDENT) ?? []) {
        const f = names.get(id)
        if (f) files.add(f)
        if (locals.has(id) && !seenLocal.has(id) && id !== 'Harness') { seenLocal.add(id); visit(locals.get(id)) }
      }
    }
    visit(block)
    for (const s of pending) result.set(s, files)
    pending = []
  })
  return { screens: result, pageFiles: new Set([...names.values()]) }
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

/** Every test unit in the spec texts: { file, title (static text for --grep), screens: Set }. Loops over SCREENS / LAWN_CRAWL expand per row. */
export function parseSpecs(specTexts) {
  const units = []
  for (const [file, text] of Object.entries(specTexts)) {
    // The tables, once: rows are `{ name: 'x', path: '/dev-harness/y'`.
    const rows = (tableName) => {
      const i = text.search(new RegExp(`^const ${tableName}\\b`, 'm'))
      if (i < 0) return []
      const rest = text.slice(i)
      const end = rest.search(/^(?:for|test|const (?!${tableName}))\b/m)
      return [...rest.slice(0, end > 0 ? end : rest.length).matchAll(/\{\s*name:\s*'([^']+)',\s*path:\s*'\/dev-harness\/([\w-]+)/g)].map((m) => ({ name: m[1], screen: m[2] }))
    }
    const screens = rows('SCREENS')
    const lawn = rows('LAWN_CRAWL')
    const blocks = text.split(/^(?=(?:test|test\.describe|for|const|let|function|async function|type)\b)/m)
    for (const block of blocks) {
      if (/^for \(const screen of SCREENS\)/.test(block)) {
        for (const r of screens) units.push({ file, title: `${r.name} / `, screens: new Set([r.screen]) })
        continue
      }
      if (/^for \(const screen of LAWN_CRAWL\)/.test(block)) {
        for (const r of lawn) units.push({ file, title: `lawn crawl / ${r.name} `, screens: new Set([r.screen]) })
        continue
      }
      const title = /^(?:test|test\.describe)\b/.test(block) ? staticTitle(block) : (block.match(/^for \([^)]*\) \{\s*\n\s*(test\([^\n]*)/) ? staticTitle(block.match(/^for \([^)]*\) \{\s*\n\s*(test\([^\n]*)/)[1]) : null)
      if (!title) continue
      const seen = new Set([...block.matchAll(/\/dev-harness\/([\w-]+)/g)].map((m) => m[1]))
      units.push({ file, title, screens: seen })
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

export function plan(root, changed, specTexts = readSpecs(root)) {
  const files = changed.filter(Boolean)
  const fullBy = (why) => ({ kind: 'full', reason: why, screens: [], grep: '', tests: 0, changed: files.length })
  if (files.length === 0) return { kind: 'smoke', reason: 'no changed files', screens: [], grep: grepFor(SMOKE_TITLES), tests: SMOKE_TITLES.length, changed: 0 }
  const trig = files.find((f) => FULL_TRIGGERS.some((re) => re.test(f)))
  if (trig) return fullBy(`shared UI / config / suite file changed: ${trig}`)

  const cache = new Map()
  // Whatever the spec files themselves import or require (lib/reporting/templates, scripts/roofing-terms.cjs, ...) shapes every test too.
  const specFiles = Object.keys(specTexts)
  const always = closure(root, [...ALWAYS_ROOTS, ...specFiles].filter((f) => existsSync(join(root, f))), cache)
  const hit = files.find((f) => always.has(f))
  if (hit) return fullBy(`${hit} is used by the app shell, middleware or the spec files themselves (every screen)`)

  const { screens, pageFiles } = screenDirectFiles(root)
  const pageClosure = closure(root, pageFiles, cache)
  const screenClosure = new Map()
  for (const [s, direct] of screens) screenClosure.set(s, closure(root, direct, cache))

  const picked = new Set()
  for (const f of files) {
    let claimed = false
    for (const [s, set] of screenClosure) if (set.has(f)) { picked.add(s); claimed = true }
    if (!claimed && pageClosure.has(f)) return fullBy(`${f} is used by the harness page but by no single screen`)
  }
  const units = parseSpecs(specTexts)
  const chosen = units.filter((u) => [...u.screens].some((s) => picked.has(s)))
  if (picked.size > 0 && chosen.length === 0) {
    return { kind: 'smoke', reason: `touches screens (${[...picked].join(', ')}) that no test opens; smoke only`, screens: [...picked].sort(), grep: grepFor(SMOKE_TITLES), tests: SMOKE_TITLES.length, changed: files.length }
  }
  if (chosen.length === 0) return { kind: 'smoke', reason: 'no changed file is rendered by a phone screen', screens: [], grep: grepFor(SMOKE_TITLES), tests: SMOKE_TITLES.length, changed: files.length }
  if (chosen.length > MAX_AFFECTED_UNITS) return fullBy(`${chosen.length} tests selected (over ${MAX_AFFECTED_UNITS}); the sharded full suite is faster`)
  return {
    kind: 'selected',
    reason: `${picked.size} screen(s) use the changed files`,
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

function changedFiles(root, base) {
  const b = base ?? git(['merge-base', 'origin/main', 'HEAD'], root)
  return git(['diff', '--name-only', '--no-renames', `${b}...HEAD`], root).split('\n').filter(Boolean)
}

function main() {
  const argv = process.argv.slice(2)
  const root = git(['rev-parse', '--show-toplevel'], process.cwd())
  const fi = argv.indexOf('--files')
  const bi = argv.indexOf('--base')
  let result
  try {
    const files = fi >= 0 ? argv.slice(fi + 1).filter((a) => !a.startsWith('--')) : changedFiles(root, bi >= 0 ? argv[bi + 1] : undefined)
    result = plan(root, files)
  } catch (e) {
    // Fails toward the bigger suite: a broken plan must never mean fewer tests.
    result = { kind: 'full', reason: `plan failed (${String(e.message).split('\n')[0]}); running everything`, screens: [], grep: '', tests: 0, changed: 0 }
  }
  const mode = result.kind === 'full' ? 'full' : 'affected'
  if (argv.includes('--json')) process.stdout.write(JSON.stringify({ ...result, mode }, null, 2) + '\n')
  else console.log(`phone plan: ${result.kind} - ${result.reason}${result.tests ? ` (${result.tests} tests x 3 phones)` : ''}${result.screens.length ? `\n  screens: ${result.screens.join(', ')}` : ''}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nkind=${result.kind}\ngrep=${result.grep}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Phone plan: ${result.kind}\n${result.reason}\n\n${result.screens.length ? `Screens: ${result.screens.join(', ')}\n\n` : ''}${result.kind === 'full' ? 'The whole sharded phone suite runs.\n' : 'Only the matching phone tests run on this branch. Main still needs the FULL suite green on the exact commit: push it as ship/<name> (scripts/ship-check.sh).\n'}`)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
