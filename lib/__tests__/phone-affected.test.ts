/** @jest-environment node */
/**
 * scripts/phone-affected.mjs picks the phone tests an ordinary branch must run. Wrong in the unsafe direction = a broken screen reaches
 * the ship run only; these tests pin that a branch never runs the whole suite or an empty grep, and that the smoke set and parsing do not rot.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const SCRIPT = path.join(ROOT, 'scripts/phone-affected.mjs')

type Plan = { kind: string; screens: string[]; grep: string; tests: number; reason: string }

/** `before` = base-commit text per file, for the diff-aware picks. */
function planFor(files: string[], before: Record<string, string> = {}): Plan {
  const code = `import { plan } from ${JSON.stringify(SCRIPT)}; import { readFileSync } from 'node:fs'; const { files, before } = JSON.parse(readFileSync(0, 'utf8')); process.stdout.write(JSON.stringify(plan(process.cwd(), files, undefined, (f) => before[f] ?? null)))`
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { cwd: ROOT, input: JSON.stringify({ files, before }), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))
}
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const CAP = 12

describe('phone-affected plan', () => {
  it('no change runs the whole suite on a branch: capped, never an empty grep', () => {
    for (const f of ['components/ui/button.tsx', 'components/Nav.tsx', 'app/globals.css', 'package.json', 'e2e/mobile.spec.ts', 'e2e/fixtures.ts', 'app/dev-harness/[screen]/page.tsx', 'lib/company-host.ts', '.github/workflows/ci.yml']) {
      const p = planFor([f])
      expect({ f, ok: ['selected', 'smoke'].includes(p.kind) && p.tests <= CAP && p.grep !== '' }).toEqual({ f, ok: true })
    }
  })
  it('a changed spec picks only the edited test', () => {
    const spec = 'e2e/front-page.spec.ts'
    const title = /^test\('([^'\\$]+)'/m.exec(read(spec))![1]
    const p = planFor([spec], { [spec]: read(spec).replace(`test('${title}'`, "test('old title'") })
    expect(p.tests).toBe(1)
  })
  it('a changed spec with no edited test (a helper changed) picks its tests, capped', () => {
    expect(planFor(['e2e/mobile.spec.ts'], { 'e2e/mobile.spec.ts': read('e2e/mobile.spec.ts') }).tests).toBe(CAP)
  })
  it('a changed harness case picks that screen only', () => {
    const page = 'app/dev-harness/[screen]/page.tsx'
    const old = read(page).replace("    case 'all-invoices':", "    case 'all-invoices': // was")
    expect(old).not.toBe(read(page))
    const p = planFor([page], { [page]: old })
    expect(p.screens).toEqual(['all-invoices'])
    expect(p.tests).toBeGreaterThan(0)
  })
  it('a component selects exactly the screens that render it, and their tests', () => {
    const p = planFor(['components/billing/AllInvoices.tsx'])
    expect(p.kind).toBe('selected')
    expect(p.screens).toContain('all-invoices')
    expect(p.tests).toBeGreaterThan(0)
    expect(p.grep).toContain('all\\-invoices')
  })
  it('a file used by several screens selects all of them', () => {
    const p = planFor(['components/customer-file/QuickActionBox.tsx'])
    expect(p.screens.length).toBeGreaterThan(1)
  })
  it('docs, API routes, migrations, scripts and unit tests map to nothing: smoke only', () => {
    const p = planFor(['docs/rules/process.md', 'app/api/leads/route.ts', 'supabase/migrations/x.sql', 'lib/__tests__/a.test.ts'])
    expect(p.kind).toBe('smoke')
    expect(p.tests).toBe(3)
  })
  it('a wide change is cut to the cap, the same way every time, and a narrow file alongside keeps its tests', () => {
    const wide = planFor(['components/Nav.tsx'])
    expect(wide.tests).toBe(CAP)
    expect(wide.reason).toMatch(/of \d+ matching tests/)
    expect(planFor(['components/Nav.tsx']).grep).toBe(wide.grep)
    expect(planFor(['components/Nav.tsx', 'components/billing/AllInvoices.tsx']).grep).toContain('all\\-invoices')
  })
  it('a broken plan falls back to smoke with a warning', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-plan-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    const broken = execFileSync('node', [SCRIPT, '--files', 'a.ts', '--json'], { cwd: dir, env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' })
    expect(broken).toContain('::warning title=Phone plan::plan failed')
    expect(JSON.parse(broken.slice(broken.indexOf('{')))).toMatchObject({ kind: 'smoke', mode: 'affected', tests: 3 })
    fs.rmSync(dir, { recursive: true, force: true })
  })
  it('no changed files is smoke, never an empty grep', () => {
    const p = planFor([])
    expect(p.kind).toBe('smoke')
    expect(p.grep).not.toBe('')
  })
})

describe('phone-affected data stays in step with the suite', () => {
  const specs: Record<string, string> = {}
  for (const f of fs.readdirSync(path.join(ROOT, 'e2e'))) if (f.endsWith('.spec.ts')) specs[`e2e/${f}`] = fs.readFileSync(path.join(ROOT, 'e2e', f), 'utf8')
  const run = (code: string) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import * as m from ${JSON.stringify(SCRIPT)}; ${code}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))

  it('every smoke title matches a real test', () => {
    const units: Array<{ title: string }> = run('process.stdout.write(JSON.stringify(m.parseSpecs(m.readSpecs(process.cwd()))))')
    for (const t of run('process.stdout.write(JSON.stringify(m.SMOKE_TITLES))') as string[]) {
      expect({ t, hit: units.some((u) => u.title.includes(t) || t.includes(u.title)) || Object.values(specs).some((s) => s.includes(t)) }).toEqual({ t, hit: true })
    }
  })
  it('every harness screen the specs open is a case of the harness page', () => {
    const page = fs.readFileSync(path.join(ROOT, 'app/dev-harness/[screen]/page.tsx'), 'utf8')
    const cases = new Set(Array.from(page.matchAll(/^ {4}case '([^']+)':/gm)).map((m) => m[1]))
    expect(cases.size).toBeGreaterThan(50)
    const units: Array<{ screens: string[] }> = run('process.stdout.write(JSON.stringify(m.parseSpecs(m.readSpecs(process.cwd())).map((u) => ({ ...u, screens: [...u.screens] }))))')
    const opened = new Set(units.flatMap((u) => u.screens))
    expect(opened.size).toBeGreaterThan(40)
  })
  it('the units cover (nearly) every test of the suite: a parse that loses most tests would pick too few', () => {
    const units: unknown[] = run('process.stdout.write(JSON.stringify(m.parseSpecs(m.readSpecs(process.cwd()))))')
    const declared = Object.values(specs).reduce((n, s) => n + (s.match(/^\s*test\(/gm) ?? []).length, 0)
    expect(units.length).toBeGreaterThan(declared * 0.6)
  })
})

// The ship gate: the rule that loosens what reaches main. Every row is either "the whole suite" or a named, narrower set.
describe('ship plan (the gate to main)', () => {
  const node = <T,>(code: string, input: unknown = null): T => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import * as m from ${JSON.stringify(SCRIPT)}; import { readFileSync } from 'node:fs'; const input = JSON.parse(readFileSync(0, 'utf8')); ${code}`], { cwd: ROOT, input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))

  it('decides full, or which screens, file by file', () => {
    const rows: Array<[string[], 'full' | 'smoke' | string]> = [
      [[], 'full'], // nothing differs from main: not a reason to test nothing
      [['e2e/mobile.spec.ts'], 'full'],
      [['e2e/fixtures.ts'], 'full'],
      [['app/dev-harness/[screen]/page.tsx'], 'full'],
      [['app/dev-harness/[screen]/phone-screens.tsx'], 'full'],
      [['app/globals.css'], 'full'],
      [['public/logo.png'], 'full'],
      [['components/ui/button.tsx'], 'full'], // shared
      [['components/Nav.tsx'], 'full'], // too many screens
      [['app/layout.tsx'], 'full'],
      [['middleware.ts'], 'full'],
      [['app/page.tsx'], 'full'], // a real page a test opens
      [['package.json'], 'full'],
      [['package-lock.json'], 'full'],
      [['next.config.js'], 'full'],
      [['tailwind.config.ts'], 'full'],
      [['.github/workflows/ci.yml'], 'full'],
      [['.github/workflows/nightly.yml'], 'full'],
      [['scripts/phone-affected.mjs'], 'full'],
      [['scripts/ship-check.sh'], 'full'],
      [['scripts/ci-required-checks.txt'], 'full'],
      [['scripts/playwright-flaky.mjs'], 'full'],
      [['scripts/roofing-terms.cjs'], 'full'], // the spec imports it
      [['components/gone/Deleted.tsx'], 'full'], // deleted or renamed
      [['some/new-kind-of-file.xyz'], 'full'],
      [['docs/x.md', 'components/ui/button.tsx'], 'full'], // one shared file is enough
      [['docs/x.md', 'supabase/migrations/x.sql', 'lib/__tests__/a.test.ts', 'docs/gone.md', 'scripts/gates.sh'], 'smoke'],
      [['app/api/leads/route.ts'], 'smoke'],
      [['components/billing/AllInvoices.tsx'], 'all-invoices'],
      [['app/reports/page.tsx', 'docs/x.md'], 'reports'],
    ]
    const got = node<Array<{ full?: string; picked?: string[] }>>(`const map = m.shipMap('.'); process.stdout.write(JSON.stringify(input.map((files) => { const r = m.shipScreens('.', files, map); return r.full ? r : { picked: [...r.picked] } })))`, rows.map((r) => r[0]))
    rows.forEach(([files, want], i) => {
      const r = got[i]
      const kind = r.full ? 'full' : r.picked!.length === 0 ? 'smoke' : want === 'full' || want === 'smoke' ? r.picked!.join() : r.picked!.some((s) => s.includes(want)) ? want : r.picked!.join()
      expect({ files, got: kind }).toEqual({ files, got: want })
    })
  })

  // A listed test as Playwright reports it; the filter is applied the way Playwright does (a regex over the title).
  const fake = `const names = ['desktop sidebar', "What's new shows no Needs-you box", 'nav shows the company name as text when it has no logo, never ARX']
    const t = (title, screen, project) => ({ file: 'e2e/mobile.spec.ts', line: 1, title, screen: '/dev-harness/' + screen, project })
    const all = ['a', 'b'].flatMap((p) => [...names.map((n) => t(n, 'needs-you', p)), t('all-invoices / default', 'all-invoices', p), t('quote / default', 'fleet', p),
      ...Array.from({ length: 20 }, (_, i) => t('other ' + i, 'fleet', p))])
    const list = (args) => args.length ? all.filter((x) => new RegExp(args[1], 'i').test(x.title)) : all
    const plan = (files, l = list) => m.shipPlan('.', files, l)`
  type Ship = { mode: string; reason: string; count: number; shards: number; grep: string }

  it('selected = the screen’s tests + smoke, counted; nothing rendered = smoke only', () => {
    const [one, none] = node<Ship[]>(`${fake}; process.stdout.write(JSON.stringify([plan(['components/billing/AllInvoices.tsx']), plan(['docs/x.md'])]))`)
    expect(one).toMatchObject({ mode: 'selected', count: 8, shards: 1 })
    expect(one.grep).toContain('all\\-invoices')
    expect(one.grep).not.toContain('quote')
    expect(none).toMatchObject({ mode: 'selected', count: 6, shards: 1 })
  })
  it('any doubt or error is the FULL suite, never smoke', () => {
    const got = node<Ship[]>(`${fake}
      const boom = () => { throw new Error('playwright broke') }
      const nothing = (args) => args.length ? [] : all
      const noSmoke = (args) => list(args).filter((x) => x.title !== 'desktop sidebar')
      process.stdout.write(JSON.stringify([plan(['docs/x.md'], boom), plan(['docs/x.md'], nothing), plan(['docs/x.md'], noSmoke), m.shipPlan('/nonexistent', ['docs/x.md'], list), plan([])]))`)
    expect(got.map((g) => [g.mode, g.grep, g.shards])).toEqual(Array(5).fill(['full', '', 4]))
    expect(got[1].reason).toMatch(/matches 0 tests/)
  })
  it('shards: they must add up to the plan and each must run its whole share', () => {
    const ok = { expected: 4, unexpected: 0, flaky: 1, skipped: 0 }
    const got = node<string[][]>(`process.stdout.write(JSON.stringify(input.map((a) => m.shardProblems(...a))))`, [
      [9, [5, 4], 1, ok], // 5 planned here, 5 ran
      [9, [9], 1, { expected: 9, unexpected: 0, flaky: 0, skipped: 0 }],
      [10, [5, 4], 1, ok], // the shards hold fewer than planned
      [9, [5, 4], 1, { expected: 0, unexpected: 0, flaky: 0, skipped: 0 }], // matched nothing
      [9, [5, 4], 1, null], // no report
      [0, [0], 1, { expected: 0, unexpected: 0, flaky: 0, skipped: 0 }],
      [NaN, [5], 1, ok],
    ])
    expect(got.map((p) => p.length === 0)).toEqual([true, true, false, false, false, false, false])
  })
  it('every harness screen the listed tests open is one the plan knows, including the phone-* screens', () => {
    const r = node<{ missing: string[]; phone: number }>(`const map = m.shipMap('.'); const phone = [...map.screens.keys()].filter((s) => s.startsWith('phone-'));
      const src = Object.values(m.readSpecs('.')).join('\\n'); const open = [...src.matchAll(/path: '\\/dev-harness\\/([\\w-]+)/g)].map((x) => x[1]);
      process.stdout.write(JSON.stringify({ missing: open.filter((s) => !map.screens.has(s)), phone: phone.length }))`)
    expect(r.missing).toEqual([])
    expect(r.phone).toBeGreaterThan(20)
  })
  it('a test is tied to every screen it opens, and to none when that cannot be read', () => {
    const spec = [
      "const SCREENS = [", "  { name: 'x', path: '/dev-harness/x', states: [{ run: async (p) => { await p.goto('/dev-harness/y') } }] },", "]",
      "async function go(p) { await p.goto('/dev-harness/y') }",
      "test('one', async ({ page }) => { await go(page); await page.goto('/dev-harness/x') })",
      "test('two', async ({ page }) => { await page.goto(somewhere) })",
      "for (const s of ['x', 'y']) test(`three ${s}`, async ({ page }) => { await page.goto(`/dev-harness/${s}`) })",
      "test('four', async ({ page }) => { await page.goto(`/dev-harness/x-${kind}`) })",
    ].join('\n')
    const got = node<Array<string[] | null>>(`const known = new Set(['x', 'y']); const at = (line, screen) => m.testScreens({ line, screen }, input, known);
      process.stdout.write(JSON.stringify([at(5), at(6), at(7), at(8), at(1, '/dev-harness/x'), at(1, '/dev-harness/nope')]))`, spec)
    expect(got.map((g) => g && [...g].sort())).toEqual([['x', 'y'], null, ['x', 'y'], null, ['x', 'y'], null])
  })
  it('type-only imports are not edges', () => {
    const r = node<boolean>(`process.stdout.write(JSON.stringify(m.closure('.', ['e2e/fixtures.ts']).has('lib/builders-db.ts')))`)
    expect(r).toBe(false)
  })
  it('the workflow takes the planner from origin/main, and the shards prove their count', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).toContain('git show origin/main:scripts/phone-affected.mjs')
    expect(ci).toContain('grep -q "SHIP_PLAN_V1"')
    expect(read('scripts/phone-affected.mjs')).toContain("SHIP_PLAN = 'SHIP_PLAN_V1'")
    expect(ci).toContain('--verify-shard "$SHARD/$SHARDS"')
    expect(ci).not.toContain('pass-with-no-tests')
    expect(read('.github/workflows/nightly.yml')).toContain('uses: ./.github/workflows/ci.yml')
  })
})
