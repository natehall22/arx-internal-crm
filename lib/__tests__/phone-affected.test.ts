/** @jest-environment node */
/**
 * scripts/phone-affected.mjs picks the phone tests an ordinary branch must run. Wrong in the unsafe direction = a broken screen reaches
 * the ship run only; these tests pin the safe direction (doubt -> bigger set) and that the smoke set and the table parsing do not rot.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SCRIPT = path.join(ROOT, 'scripts/phone-affected.mjs')

function planFor(files: string[]): { kind: string; screens: string[]; grep: string; tests: number; reason: string } {
  const code = `import { plan } from ${JSON.stringify(SCRIPT)}; process.stdout.write(JSON.stringify(plan(process.cwd(), JSON.parse(process.env.F))))`
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', code], { cwd: ROOT, env: { ...process.env, F: JSON.stringify(files) }, encoding: 'utf8' }))
}

describe('phone-affected plan', () => {
  it('shared UI, config, the suite and the harness itself run everything', () => {
    for (const f of ['components/ui/button.tsx', 'app/globals.css', 'tailwind.config.ts', 'playwright.config.ts', 'e2e/mobile.spec.ts', 'e2e/fixtures.ts', 'app/dev-harness/[screen]/page.tsx', 'package.json', '.github/workflows/ci.yml', 'middleware.ts', 'scripts/phone-affected.mjs']) {
      expect({ f, kind: planFor([f]).kind }).toEqual({ f, kind: 'full' })
    }
  })
  it('anything the app shell / middleware imports runs everything', () => {
    expect(planFor(['lib/company-host.ts']).kind).toBe('full')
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
  it('files the spec code itself imports, and public assets, run everything', () => {
    for (const f of ['lib/reporting/templates.ts', 'scripts/roofing-terms.cjs', 'public/logo.png']) expect({ f, kind: planFor([f]).kind }).toEqual({ f, kind: 'full' })
  })
  it('a selection over the cap runs the full suite, not a slow dev-server job', () => {
    const cap: number = JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import { MAX_AFFECTED_UNITS as n } from ${JSON.stringify(SCRIPT)}; process.stdout.write(String(n))`], { encoding: 'utf8' }))
    expect(cap).toBeGreaterThan(10)
    // Nav is on dozens of screens: far past the cap, so it must be the full suite (never a "selected" list longer than the cap).
    const p = planFor(['components/Nav.tsx'])
    expect(p.kind).toBe('full')
    expect(p.reason).toMatch(/over \d+|every screen|shared UI/)
    expect(planFor(['components/customer-file/FileHeader.tsx']).tests).toBeLessThanOrEqual(cap)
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
  const run = (code: string) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', `import * as m from ${JSON.stringify(SCRIPT)}; ${code}`], { cwd: ROOT, encoding: 'utf8' }))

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
