import * as fs from 'fs'
import * as path from 'path'
import { DEV_HARNESS_FAKE_SUPABASE_URL, devHarnessAllowed } from '../dev-harness'

const ROOT = path.join(__dirname, '..', '..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

describe('dev harness gate', () => {
  it('is open in dev and tests, as before', () => {
    expect(devHarnessAllowed({ nodeEnv: 'development' })).toBe(true)
    expect(devHarnessAllowed({ nodeEnv: undefined })).toBe(true)
    expect(devHarnessAllowed({ nodeEnv: 'test' })).toBe(true)
  })

  it('is closed in a production build unless BOTH the flag and the fake Supabase address are set', () => {
    const prod = { nodeEnv: 'production' }
    expect(devHarnessAllowed(prod)).toBe(false) // what Vercel runs: neither is set
    expect(devHarnessAllowed({ ...prod, flag: '1' })).toBe(false)
    expect(devHarnessAllowed({ ...prod, supabaseUrl: DEV_HARNESS_FAKE_SUPABASE_URL })).toBe(false)
    expect(devHarnessAllowed({ ...prod, flag: '1', supabaseUrl: 'https://anzqkklwcgaoeunzpqjh.supabase.co' })).toBe(false)
    expect(devHarnessAllowed({ ...prod, flag: 'true', supabaseUrl: DEV_HARNESS_FAKE_SUPABASE_URL })).toBe(false)
    expect(devHarnessAllowed({ ...prod, flag: '1', supabaseUrl: `${DEV_HARNESS_FAKE_SUPABASE_URL}/` })).toBe(false)
    expect(devHarnessAllowed({ ...prod, flag: '1', supabaseUrl: DEV_HARNESS_FAKE_SUPABASE_URL })).toBe(true) // CI phone suite only
  })

  it('the fake address is not a real Supabase project address', () => {
    expect(DEV_HARNESS_FAKE_SUPABASE_URL).toBe('http://127.0.0.1:9')
  })

  it('middleware and the /dev-harness layout both ask the one rule, with literal env reads', () => {
    for (const f of ['middleware.ts', 'app/dev-harness/layout.tsx']) {
      const src = read(f)
      expect(src).toContain('devHarnessAllowed(')
      expect(src).toContain('process.env.ENABLE_DEV_HARNESS')
      expect(src).toContain('process.env.NEXT_PUBLIC_SUPABASE_URL')
      expect(src).toContain('process.env.NODE_ENV')
    }
  })

  it('the layout is a server component that 404s, decided per request', () => {
    const layout = read('app/dev-harness/layout.tsx')
    expect(layout).not.toMatch(/^['"]use client['"]/m)
    expect(layout).toContain('notFound()')
    expect(layout).toContain("export const dynamic = 'force-dynamic'")
  })

  it('every page under app/dev-harness sits below that layout, and none keeps its own build-time production check', () => {
    const dir = path.join(ROOT, 'app/dev-harness')
    const files: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(f) } }
    walk(dir)
    expect(files.some((f) => f.endsWith('page.tsx'))).toBe(true)
    for (const f of files) {
      expect(path.relative(dir, f).startsWith('..')).toBe(false)
      expect(fs.readFileSync(f, 'utf8')).not.toContain("NODE_ENV === 'production'")
    }
  })

  it('the screens page stays a plain client page (a server page in front of it broke its production server render)', () => {
    expect(read('app/dev-harness/[screen]/page.tsx')).toMatch(/^'use client'/)
  })

  it('nothing in deploy config sets the flag; only playwright.config.ts does, for `next start` in CI', () => {
    for (const f of ['vercel.json', 'next.config.js', '.env.example', 'package.json']) {
      if (fs.existsSync(path.join(ROOT, f))) expect(read(f)).not.toContain('ENABLE_DEV_HARNESS')
    }
    expect(read('playwright.config.ts')).toContain('ENABLE_DEV_HARNESS=1')
    const ciLines = read('.github/workflows/ci.yml').split('\n').filter((l) => !l.trim().startsWith('#'))
    expect(ciLines.filter((l) => l.includes('ENABLE_DEV_HARNESS'))).toEqual([])
  })
})
