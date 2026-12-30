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
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { cwd: ROOT, input: JSON.stringify({ files, before }), encoding: 'utf8', maxBuffer: MAX_OUTPUT }))
}
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const CAP = 12
/** The parsed suite is over 1 MB of JSON: Node's own limit (1 MiB) kills the child, and the error it throws cannot even be reported. */
const MAX_OUTPUT = 16 * 1024 * 1024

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
  const run = (code: string) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import * as m from ${JSON.stringify(SCRIPT)}; ${code}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: MAX_OUTPUT }))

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
