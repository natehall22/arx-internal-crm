#!/usr/bin/env node
// Which phone-suite (Playwright) tests does this branch need?  node scripts/phone-affected.mjs [--base <sha>] [--files a b ...] [--json]
// --ship = the gate to main (see "ship branches" below): the affected pages' tests, or the full suite on any doubt.
//
// Used by .github/workflows/ci.yml ("phone plan"). ORDINARY branches never run the whole suite (the rules below). ship/* branches use
// --ship, taken from origin/main so a commit cannot change how it is judged; manual and nightly runs are full without this script.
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
/** The `phone-*` screens: a second switch, drawn by the page's default case. */
const PHONE_PAGE = 'app/dev-harness/[screen]/phone-screens.tsx'
const SWITCH = /switch \((?:params\.)?screen\)/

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

const TYPE_ONLY = /^[ \t]*(?:import|export)\s+type\s+(?!from\b)[\w$*{},\s]+?\sfrom\s*['"][^'"\n]+['"]/gm

export function importsOf(root, file, cache = new Map()) {
  if (cache.has(file)) return cache.get(file)
  let out = []
  if (/\.(tsx?|jsx?|mjs|cjs)$/.test(file) && isFile(join(root, file))) {
    // `import type ... from` is erased at build time (tsc is its gate), so it renders nothing: not an edge.
    const text = readFileSync(join(root, file), 'utf8').replace(TYPE_ONLY, '')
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
  const sw = text.search(SWITCH)
  if (sw < 0) throw new Error(`${pageFile}: no "switch (screen)" found; update scripts/phone-affected.mjs`)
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
    for (const s of pending) result.set(s, { files, source, helpers: [...seenLocal] })
    pending = []
  })
  return result
}

/** Every screen of the [screen] route: the page's cases plus the phone-* ones. `pageText` lets a caller pass the base commit's page. */
export function allScreens(root, pageText = readFileSync(join(root, HARNESS_PAGE), 'utf8')) {
  const out = screenCases(root, pageText)
  if (isFile(join(root, PHONE_PAGE))) {
    for (const [s, c] of screenCases(root, readFileSync(join(root, PHONE_PAGE), 'utf8'), PHONE_PAGE)) out.set(s, { ...c, files: new Set([...c.files, PHONE_PAGE]) })
  }
  return out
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
    // PHONE_SCREENS builds rows `phone-<name>` from a list of ['name', 'ready'] pairs.
    const phone = /^const PHONE_SCREENS\b[\s\S]*?as const\)/m.exec(text)?.[0] ?? ''
    const screens = [...rows('SCREENS'), ...[...phone.matchAll(/\['([\w-]+)',/g)].map((m) => ({ name: `phone-${m[1]}`, screen: `phone-${m[1]}`, row: m[0] }))]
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

  const screens = allScreens(root)
  const picked = new Set()
  const pick = (names, tier) => {
    for (const s of names) picked.add(s)
    for (const u of units) if (names.some((s) => u.screens.has(s))) add(u, tier * 10_000 + names.length)
  }
  const oldPage = files.includes(HARNESS_PAGE) ? before(HARNESS_PAGE) : null
  if (oldPage !== null) {
    const was = allScreens(root, oldPage)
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

// ---------- ship branches: the gate to main ----------
// Selected only when EVERY changed file is accounted for: not part of the running app, or rendered by named harness screens only.
// Everything else is the full suite. Here a doubt or an error means MORE tests, the opposite of the ordinary-branch rule above.
// ci.yml takes this script from origin/main and looks for this marker before trusting --ship.
export const SHIP_PLAN = 'SHIP_PLAN_V1'
export const MAX_SHIP_SCREENS = 25
export const TESTS_PER_SHARD = 570 // the full suite over 4 shards
const MAX_GREP = 60_000

/** Never part of the running app or of the suite (checked only for files nothing on a screen imports). */
const NOT_APP = [/^docs\//, /\.md$/, /^supabase\//, /(^|\/)__tests__\//, /^ARX Sales\//, /^jest[\w.-]*\.(js|ts|json)$/, /^\.(eslintrc|gitignore|githooks|claude|cursor|vscode)/, /^scripts\/(?!phone|ship|ci-|playwright)/]
const APP_CODE = /^(app|components|lib|hooks)\/.*\.(tsx?|jsx?|mjs|cjs|json)$/
/** An edit here is always the full suite: the suite itself, the harness, served files, styles. */
const ALWAYS_FULL = [/^e2e\//, /^app\/dev-harness\//, /^public\//, /\.css$/]
/** Served on every screen (or by a route a test opens that is not a harness screen). */
const SHELL_ROOTS = ['middleware.ts', 'instrumentation.ts', 'instrumentation-client.ts', 'playwright.config.ts', 'tailwind.config.ts', 'next.config.js', 'postcss.config.js',
  ...['layout', 'page', 'error', 'global-error', 'not-found', 'loading', 'template', 'default'].map((n) => `app/${n}.tsx`),
  'app/login/page.tsx', 'app/login/layout.tsx', 'app/dev-harness/layout.tsx']

/** What one switch file uses OUTSIDE its case blocks (it wraps every screen it draws), leaving out imports of `skip`. */
function outsideCases(root, file, cases, skip) {
  const text = readFileSync(join(root, file), 'utf8')
  const names = importedNames(root, file, text)
  const locals = localDeclarations(text)
  const inCases = new Set([...cases.values()].flatMap((c) => c.helpers))
  const entry = [...locals].find(([, src]) => SWITCH.test(src))
  if (!entry) throw new Error(`${file}: the switch is not inside a function`)
  const sw = entry[1].search(SWITCH)
  const end = entry[1].slice(sw).search(/^ {4}default:/m)
  if (end < 0) throw new Error(`${file}: no default case`)
  const preamble = text.slice(0, text.indexOf([...locals.values()][0])).replace(/^import\s[\s\S]*?['"][^'"\n]+['"];?$/gm, '')
  const todo = [preamble, entry[1].slice(0, sw) + entry[1].slice(sw + end), ...[...locals].filter(([n]) => n !== entry[0] && !inCases.has(n)).map(([, src]) => src)]
  const uses = new Set([...text.matchAll(/^import\s*['"]([^'"]+)['"]/gm)].map((m) => resolveImport(root, file, m[1])))
  const seen = new Set([entry[0]])
  for (let i = 0; i < todo.length; i++) {
    for (const id of todo[i].match(IDENT) ?? []) {
      if (names.has(id)) uses.add(names.get(id))
      if (locals.has(id) && !seen.has(id) && !inCases.has(id)) { seen.add(id); todo.push(locals.get(id)) }
    }
  }
  return [...uses].filter((f) => f && f !== skip)
}

/** { screens: name -> files it renders, shell: files every screen (may) use, page: every file under the harness page }. Throws when unsure. */
export function shipMap(root, specTexts = readSpecs(root)) {
  const cache = new Map()
  const has = (f) => isFile(join(root, f))
  const cases = allScreens(root)
  const screens = new Map([...cases].map(([s, c]) => [s, closure(root, c.files, cache)]))
  for (const d of readdirSync(join(root, 'app/dev-harness'))) {
    const page = `app/dev-harness/${d}/page.tsx`
    if (d !== '[screen]' && has(page)) screens.set(d, closure(root, [page], cache))
  }
  const pageCases = screenCases(root, readFileSync(join(root, HARNESS_PAGE), 'utf8'))
  const wraps = outsideCases(root, HARNESS_PAGE, pageCases, PHONE_PAGE)
  if (has(PHONE_PAGE)) wraps.push(...outsideCases(root, PHONE_PAGE, screenCases(root, readFileSync(join(root, PHONE_PAGE), 'utf8'), PHONE_PAGE)))

  // The /<screen>/<id> route draws the same page; anything else it imports wraps those screens.
  const byId = importsOf(root, 'app/dev-harness/[screen]/[messageId]/page.tsx', cache).filter((f) => f !== HARNESS_PAGE)
  const roots = [...SHELL_ROOTS, ...Object.keys(specTexts), ...wraps, ...byId]
  for (const t of Object.values(specTexts)) for (const m of t.matchAll(/\.goto\(\s*['"`](\/[\w/-]*)/g)) {
    if (m[1] === '/' || m[1].startsWith('/dev-harness')) continue
    const page = `app${m[1].replace(/\/$/, '')}/page.tsx`
    if (!has(page)) throw new Error(`a test opens ${m[1]} and ${page} is not there`)
    roots.push(page, page.replace(/page\.tsx$/, 'layout.tsx'))
  }
  const shell = closure(root, roots.filter(has), cache)
  const page = closure(root, importsOf(root, HARNESS_PAGE, cache), cache)
  for (const f of new Set([...shell, ...page])) {
    if (/\.(tsx?|jsx?)$/.test(f) && /^[^/\n]*?(?<!typeof )\b(?:import|require)\(\s*(?![\s'")])/m.test(readFileSync(join(root, f), 'utf8'))) throw new Error(`${f} imports by a computed name`)
  }
  return { screens, shell, page }
}

/** { full: why } or { picked: screen names }. */
export function shipScreens(root, files, map) {
  const picked = new Set()
  if (files.length === 0) return { full: 'nothing differs from main' }
  for (const f of files) {
    if (ALWAYS_FULL.some((re) => re.test(f))) return { full: `${f}: the suite, the harness, a served file or a stylesheet` }
    const notApp = NOT_APP.some((re) => re.test(f))
    if (!isFile(join(root, f))) { if (notApp) continue; return { full: `${f} was deleted or renamed` } }
    if (map.shell.has(f)) return { full: `${f} is shared by every screen` }
    const on = [...map.screens].filter(([, set]) => set.has(f))
    if (on.length) { for (const [s] of on) picked.add(s); continue }
    if (map.page.has(f)) return { full: `${f} is used by the harness page but by no single screen` }
    if (!notApp && !APP_CODE.test(f)) return { full: `${f} is not a file the plan understands` }
  }
  if (picked.size > MAX_SHIP_SCREENS) return { full: `${picked.size} screens use the changed files (over ${MAX_SHIP_SCREENS})` }
  return { picked }
}

/** The screens a listed test opens, or null when that cannot be read (it then runs whenever any screen changed). */
export function testScreens(test, specText, known) {
  const blocks = specText.split(/^(?=(?:test|test\.describe|test\.beforeEach|test\.beforeAll|for|const|let|function|async function|type)\b)/m)
  const decls = new Map()
  for (const b of blocks) { const m = /^(?:const|let|function|async function)\s+([\w$]+)/.exec(b); if (m) decls.set(m[1], b) }
  let parts
  if (test.screen) {
    // A table loop: the annotation is the row's page; the row's own states may open more pages.
    const rows = [...decls].filter(([n]) => n === 'SCREENS' || n === 'LAWN_CRAWL').flatMap(([, b]) => b.split(/^(?= {2}[{.([])/m))
    parts = [`'${test.screen}'`, ...rows.filter((r) => r.includes(`path: '${test.screen}'`))]
  } else {
    let line = 1
    const block = blocks.find((b) => { line += b.split('\n').length - 1; return test.line < line })
    if (!block) return null
    parts = [block, ...blocks.filter((b) => /^test\.before/.test(b))]
  }
  const seen = new Set(['SCREENS', 'LAWN_CRAWL'])
  for (let i = 0; i < parts.length; i++) for (const id of parts[i].match(IDENT) ?? []) if (decls.has(id) && !seen.has(id)) { seen.add(id); parts.push(decls.get(id)) }
  const src = parts.join('\n')
  // goto(variable) or a path glued from pieces: where it goes is not written here. (A table row's own goto(screen.path) is the annotation.)
  if (!test.screen && /\.goto\(\s*(?!['"`]\/)/.test(src)) return null
  if (/\/dev-harness\/(?:[\w-]+\$\{|\$\{[^}]*\}(?![`?#]))/.test(src.replace(/`\/dev-harness\/phone-\$\{name\}`/g, ''))) return null
  const found = new Set([...src.matchAll(/\/dev-harness\/([\w-]+)/g)].map((m) => m[1]))
  if (!test.screen && src.includes('/dev-harness/${')) {
    const quoted = [...src.matchAll(/['"]([\w-]+)['"]/g)].map((m) => m[1]).filter((n) => known.has(n))
    if (!quoted.length) return null
    for (const q of quoted) found.add(q)
  }
  return found.size && [...found].every((s) => known.has(s)) ? [...found] : null
}

/** Every test of a `playwright --list --reporter=json` report: { file, line, title (describe titles + title), screen annotation, project }. */
export function listedTests(report) {
  if (report.errors?.length) throw new Error(`playwright could not list the suite: ${report.errors[0].message}`)
  const out = []
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) for (const t of spec.tests) {
      out.push({ file: `e2e/${spec.file}`, line: spec.line, title: [...titles, spec.title].join(' '), screen: t.annotations?.find((a) => a.type === 'screen')?.description, project: t.projectName })
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title].filter(Boolean))
  }
  for (const file of report.suites ?? []) walk(file, [])
  return out
}

export function listSuite(root, args = []) {
  const out = execFileSync('npx', ['playwright', 'test', '--list', '--reporter=json', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  return listedTests(JSON.parse(out))
}

/** { mode: 'full' | 'selected', reason, screens, grep, count, shards }. `list(args)` = listSuite. Never throws. */
export function shipPlan(root, files, list = (args) => listSuite(root, args)) {
  const full = (reason) => ({ mode: 'full', reason, screens: [], grep: '', count: 0, shards: 4 })
  try {
    const specTexts = readSpecs(root)
    for (const f of readdirSync(join(root, 'e2e'))) if (!f.endsWith('.spec.ts') && /\.tsx?$/.test(f) && readFileSync(join(root, 'e2e', f), 'utf8').includes('.goto(')) return full(`e2e/${f} opens pages for the tests`)
    const map = shipMap(root, specTexts)
    const { full: why, picked } = shipScreens(root, files, map)
    if (why) return full(why)
    const all = list([])
    const projects = new Set(all.map((t) => t.project)).size
    const tests = all.filter((t) => t.project === all[0].project)
    const smoke = tests.filter((t) => SMOKE_TITLES.some((s) => t.title.includes(s)))
    if (smoke.length < SMOKE_TITLES.length) return full('a smoke test is missing')
    const known = new Set(map.screens.keys())
    const chosen = picked.size === 0 ? smoke : tests.filter((t) => {
      if (smoke.includes(t)) return true
      const on = testScreens(t, specTexts[t.file] ?? '', known)
      return on === null || on.some((s) => picked.has(s))
    })
    if (chosen.length > tests.length / 2) return full(`${chosen.length} of ${tests.length} tests would run anyway`)
    const grep = grepFor(chosen.map((t) => t.title))
    if (!grep || grep.length > MAX_GREP) return full('the list of tests is empty or too long to pass on')
    const count = list(['--grep', grep]).length
    if (count < chosen.length * projects) return full(`the filter matches ${count} tests, fewer than the ${chosen.length} x ${projects} planned`)
    const reason = picked.size === 0 ? 'no tested screen is touched: smoke tests only' : `${picked.size} screen(s) use the changed files`
    return { mode: 'selected', reason, screens: [...picked].sort(), grep, count, shards: Math.min(4, Math.ceil(count / TESTS_PER_SHARD)) }
  } catch (e) {
    return full(`plan failed (${String(e.message).split('\n')[0]})`)
  }
}

/** Problems (none = pass) with a selected-mode shard: the shards must add up to the plan, and this one must have run all of its own. */
export function shardProblems(planned, listedPerShard, shard, stats) {
  const problems = []
  const sum = listedPerShard.reduce((a, b) => a + b, 0)
  if (!(planned > 0)) problems.push('the plan names no tests')
  if (sum !== planned) problems.push(`the ${listedPerShard.length} shard(s) hold ${sum} tests, the plan said ${planned}`)
  const ran = stats ? stats.expected + stats.unexpected + stats.flaky + stats.skipped : 0
  const mine = listedPerShard[shard - 1]
  if (!(mine > 0) || ran !== mine) problems.push(`shard ${shard} ran ${ran} of its ${mine ?? 0} tests`)
  return problems
}

// ---------- CLI ----------

function git(args, root) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

const output = (vars) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(vars).map(([k, v]) => `${k}=${v}\n`).join('')) }
const summary = (text) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text) }

function shipMain(root) {
  let files = []
  try { files = git(['diff', '--name-only', '--no-renames', 'origin/main...HEAD'], root).split('\n').filter(Boolean) } catch { /* no files = full */ }
  const r = shipPlan(root, files)
  const text = `${r.mode === 'full' ? 'FULL suite' : `SELECTED: ${r.count} tests on ${r.shards} shard(s)`} - ${r.reason}`
  console.log(`phone plan (ship): ${text}`)
  output({ mode: r.mode, grep: r.grep, count: r.count, shards: r.shards })
  summary(`### Phone plan (ship): ${text}\n${r.screens.length ? `\nScreens: ${r.screens.join(', ')}\n` : ''}`)
  return 0
}

/** --verify-shard i/n, after `playwright test --shard=i/n`, with PHONE_GREP and PHONE_COUNT set. */
function verifyShard(root, spec) {
  const [shard, shards] = spec.split('/').map(Number)
  let perShard
  try {
    perShard = Array.from({ length: shards }, (_, i) => listSuite(root, ['--grep', process.env.PHONE_GREP, `--shard=${i + 1}/${shards}`]).length)
  } catch {
    console.log('::error title=Phone shard::Playwright cannot list the planned tests (the filter matches nothing, or the suite does not load)')
    return 1
  }
  const report = join(root, 'test-results/report.json')
  const problems = shardProblems(Number(process.env.PHONE_COUNT), perShard, shard, existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).stats : null)
  for (const p of problems) console.log(`::error title=Phone shard::${p}`)
  if (!problems.length) console.log(`shard ${shard}/${shards}: ran its ${perShard[shard - 1]} of ${process.env.PHONE_COUNT} planned tests`)
  return problems.length ? 1 : 0
}

function main() {
  const argv = process.argv.slice(2)
  const root = git(['rev-parse', '--show-toplevel'], process.cwd())
  if (argv.includes('--ship')) return shipMain(root)
  if (argv[0] === '--verify-shard') return verifyShard(root, argv[1])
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
