/** @jest-environment node */
/**
 * Security batch S4 (public, no-login surfaces; audit 02-public-routes.md): staff sign-in throttle, /r report links (host
 * fence, turn off, expiry), crew photo content sniffing, the public-paths allow-list, trial form spam guards, the host fence
 * on crew / comp-agreement links, and the removed debug route. The crew clock backdating cap is in time-tracking-db.test.ts;
 * the throttle's SQL counting and backoff in supabase/tests/auth_login_throttle.test.sql.
 */
import fs from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'

import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ROOT = path.resolve(__dirname, '..', '..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

// ---- shared mocks ------------------------------------------------------------------------------------------------------
type Fence = { kind: 'open' } | { kind: 'org'; orgId: string; source: 'host' }
let fence: Fence = { kind: 'open' }
jest.mock('@/lib/company-host-server', () => ({ getRequestHostFence: async () => fence, getRequestCompanyFence: async () => fence }))

jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
import { FAKE_HEADS as HEADS, clearFakeHeads } from '@/lib/test-helpers/storage-head-fake'

let service: unknown = {}
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => service }))

const signIn = jest.fn()
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signInWithPassword: (...a: unknown[]) => signIn(...a), signOut: async () => ({ error: null }) } }),
}))

const sendMail = jest.fn(async () => ({}))
jest.mock('@/lib/setter-email', () => ({ getMailTransport: () => ({ sendMail }) }))
jest.mock('@/lib/crm-email-from', () => ({ getCrmEmailFrom: async () => 'from@example.test' }))

beforeEach(() => {
  fence = { kind: 'open' }
  clearFakeHeads()
  signIn.mockReset()
  sendMail.mockClear()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

const bytes = (s: string | number[]) => new Uint8Array(typeof s === 'string' ? Array.from(s).map((c) => c.charCodeAt(0)) : s)
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const HEIC = bytes([0, 0, 0, 0x18, ...Array.from('ftypheic').map((c) => c.charCodeAt(0))])
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const SVG = bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const PDF = bytes('%PDF-1.7\n')

// ---- 1. public paths ---------------------------------------------------------------------------------------------------
describe('public paths: an explicit allow-list, never "anything ending .json/.js/.png"', () => {
  const { isPublicPath } = jest.requireActual('@/lib/public-paths') as typeof import('@/lib/public-paths')
  it('every real file in public/ is public', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]))
    const files = walk(path.join(ROOT, 'public')).map((f) => '/' + path.relative(path.join(ROOT, 'public'), f).split(path.sep).join('/'))
    expect(files.length).toBeGreaterThan(5)
    expect(files.filter((f) => !isPublicPath(f))).toEqual([])
  })
  it('a page or API route that merely ends in a static suffix is NOT public', () => {
    for (const p of ['/customers/abc.json', '/api/leads/x.json', '/reports/export.js', '/ops/jobs/1/photo.png', '/admin/x.css', '/brand/../api/x.png', '/sw.js']) expect(isPublicPath(p)).toBe(false)
  })
  it('the real public pages and Next assets still are', () => {
    for (const p of ['/', '/login', '/r/abc', '/_next/static/chunks/a.js', '/favicon.ico', '/manifest.webmanifest', '/pdfjs/pdf.worker.min.mjs', '/brand/arx-shield.png']) expect(isPublicPath(p)).toBe(true)
  })
})

// ---- 2. photo content sniffing -----------------------------------------------------------------------------------------
describe('crew / job photos: the type comes from the file, not the name or the claimed type', () => {
  const { sniffFileType } = jest.requireActual('@/lib/file-sniff') as typeof import('@/lib/file-sniff')
  const { finalizeJobPhotoUpload, finalizeVisitPhotoUpload, photoContentAllowed } = jest.requireActual('@/lib/job-photo-upload') as typeof import('@/lib/job-photo-upload')

  it('sniffs the real formats and names SVG', () => {
    expect(sniffFileType(JPEG)).toBe('image/jpeg')
    expect(sniffFileType(PNG)).toBe('image/png')
    expect(sniffFileType(HEIC)).toBe('image/heic')
    expect(sniffFileType(bytes('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffFileType(SVG)).toBe('image/svg+xml')
    expect(sniffFileType(bytes([0xef, 0xbb, 0xbf, ...Array.from('  <?xml version="1.0"?><svg/>').map((c) => c.charCodeAt(0))]))).toBe('image/svg+xml')
    // Anything not recognised (an SVG behind a comment, HTML) is unknown, and unknown is refused too.
    expect(sniffFileType(bytes('<!-- x --><svg/>'))).toBeNull()
    expect(sniffFileType(PDF)).toBe('application/pdf')
    expect(sniffFileType(bytes('<html>'))).toBe('text/html')
    expect(sniffFileType(bytes('plain notes'))).toBeNull()
    expect(sniffFileType(bytes([0, 0, 0, 0x18, ...Array.from('ftypmp42').map((c) => c.charCodeAt(0))]))).toBeNull()
  })
  it('documents (job, customer, cost attachments): anything people file, except active content, by its bytes', () => {
    const { uploadContentAllowed } = jest.requireActual('@/lib/file-sniff') as typeof import('@/lib/file-sniff')
    expect(uploadContentAllowed(sniffFileType(PDF), 'document', 'image/png')).toEqual({ ok: true, mime: 'application/pdf' })
    expect(uploadContentAllowed(sniffFileType(SVG), 'document', 'application/pdf')).toEqual({ ok: false })
    expect(uploadContentAllowed(sniffFileType(bytes('<!DOCTYPE html><script>')), 'document', 'text/plain')).toEqual({ ok: false })
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    expect(uploadContentAllowed(sniffFileType(bytes('PK\u0003\u0004')), 'document', docx)).toEqual({ ok: true, mime: docx })
    expect(uploadContentAllowed(null, 'document', 'image/svg+xml')).toEqual({ ok: true, mime: 'application/octet-stream' })
  })
  it('crews: photos only; staff: photos or PDF; SVG never', () => {
    expect(photoContentAllowed('image/heic', { staff: false })).toBe('image/heic')
    expect(photoContentAllowed('image/svg+xml', { staff: false })).toBeNull()
    expect(photoContentAllowed('image/svg+xml', { staff: true })).toBeNull()
    expect(photoContentAllowed('image/gif', { staff: true })).toBeNull()
    expect(photoContentAllowed('application/pdf', { staff: false })).toBeNull()
    expect(photoContentAllowed('application/pdf', { staff: true })).toBe('application/pdf')
  })

  const PID = '11111111-1111-4111-8111-111111111111'
  function storeWith(objects: Record<string, { size: number; mimetype: string; head: Uint8Array | null }>) {
    const removed: string[] = []
    const inserted: Record<string, unknown>[] = []
    for (const [p, o] of Object.entries(objects)) HEADS[p] = o.head
    const admin = {
      storage: {
        from: () => ({
          list: async (folder: string) => ({
            data: Object.entries(objects).filter(([p]) => p.startsWith(`${folder}/`)).map(([p, m]) => ({ name: p.slice(folder.length + 1), metadata: { size: m.size, mimetype: m.mimetype } })),
            error: null,
          }),
          remove: async (paths: string[]) => { removed.push(...paths); return { data: null, error: null } },
        }),
      },
      from: () => ({ select: () => { const q: Record<string, unknown> = { limit: async () => ({ data: [], error: null }) }; q.eq = () => q; return q }, insert: (row: Record<string, unknown>) => ({ select: () => ({ single: async () => { inserted.push(row); return { data: row, error: null } } }) }) }),
    }
    return { admin: admin as never, removed, inserted }
  }

  it('an SVG named photo.jpg and claimed as image/jpeg is refused and removed (crew link upload)', async () => {
    const p = `o/jobs/j/photos/${PID}_photo.jpg`
    const s = storeWith({ [p]: { size: 900, mimetype: 'image/jpeg', head: SVG } })
    const r = await finalizeJobPhotoUpload(s.admin, { orgId: 'o', jobId: 'j', photoId: PID, photoTag: null, mimeType: 'image/jpeg', fileSize: 900, uploadedBy: null })
    expect(r).toMatchObject({ status: 400, error: expect.stringMatching(/Only photos/) })
    expect(s.removed).toEqual([p, `o/jobs/j/photo-previews/${PID}_photo.jpg.jpg`]) // its list preview goes with it
    expect(s.inserted).toHaveLength(0)
  })
  it('a real HEIC from a crew is saved with the type read from the file, not the one the phone sent', async () => {
    const p = `o/visits/v/photos/${PID}_IMG.HEIC`
    const s = storeWith({ [p]: { size: 900, mimetype: 'application/octet-stream', head: HEIC } })
    const r = await finalizeVisitPhotoUpload(s.admin, { orgId: 'o', visitId: 'v', photoId: PID, photoTag: null, mimeType: 'image/svg+xml', fileSize: 900, uploadedBy: null })
    expect(r).toHaveProperty('photo')
    expect(s.inserted[0]).toMatchObject({ mime_type: 'image/heic' })
  })
  it('a PDF from a crew is refused; a file that cannot be read right now is left in place for a retry (503)', async () => {
    const p = `o/jobs/j/photos/${PID}_a.pdf`
    const pdf = storeWith({ [p]: { size: 900, mimetype: 'application/pdf', head: PDF } })
    expect(await finalizeJobPhotoUpload(pdf.admin, { orgId: 'o', jobId: 'j', photoId: PID, photoTag: null, mimeType: null, fileSize: 900, uploadedBy: null })).toMatchObject({ status: 400 })
    const blip = storeWith({ [p]: { size: 900, mimetype: 'image/jpeg', head: null } })
    expect(await finalizeJobPhotoUpload(blip.admin, { orgId: 'o', jobId: 'j', photoId: PID, photoTag: null, mimeType: null, fileSize: 900, uploadedBy: null })).toMatchObject({ status: 503 })
    expect(blip.removed).toEqual([])
  })
})

// ---- 3. /r report links ------------------------------------------------------------------------------------------------
describe('/r inspection report links: host fence, turn off, optional expiry', () => {
  const links = jest.requireActual('@/lib/inspection-report/share-link') as typeof import('@/lib/inspection-report/share-link')
  const report = { org_id: 'org-a', last_sent_at: '2026-01-10T12:00:00Z', pdf_generated_at: '2026-01-09T12:00:00Z', created_at: '2026-01-01T12:00:00Z' }
  const NOW = new Date('2026-12-22T12:00:00Z')

  it("opens on its own company's address and the legacy address; refused on another company's", () => {
    expect(links.reportLinkOpens(report, { kind: 'org', orgId: 'org-a', source: 'host' }, { expiryMonths: null }, NOW)).toBe(true)
    expect(links.reportLinkOpens(report, { kind: 'open' }, { expiryMonths: null }, NOW)).toBe(true)
    expect(links.reportLinkOpens(report, { kind: 'org', orgId: 'org-b', source: 'host' }, { expiryMonths: null }, NOW)).toBe(false)
    expect(links.reportLinkOpens(report, { kind: 'closed', reason: 'unknown_company' }, { expiryMonths: null }, NOW)).toBe(false)
  })
  it('expiry is off by default (links already sent keep working) and counts from the last send', () => {
    expect(links.readReportLinkSettings({})).toEqual({ expiryMonths: null })
    expect(links.readReportLinkSettings({ reportLinks: { expiryMonths: 7 } })).toEqual({ expiryMonths: null }) // not a choice
    expect(links.reportLinkExpired(report, { expiryMonths: 12 }, NOW)).toBe(false) // sent Jan 10, still inside 12 months
    expect(links.reportLinkExpired(report, { expiryMonths: 6 }, NOW)).toBe(true)
    expect(links.reportLinkExpired({ ...report, last_sent_at: '2026-12-01T00:00:00Z' }, { expiryMonths: 6 }, NOW)).toBe(false) // sent again
    expect(links.parseReportLinkPatch({ expiryMonths: 5 })).toHaveProperty('error')
    expect(links.parseReportLinkPatch({ expiryMonths: null })).toEqual({ set: { expiryMonths: null } })
  })
  it('turn off: the old token stops matching; a second tap with the old token changes nothing', async () => {
    const OLD = 'a'.repeat(64)
    const db = createFakeDb({ inspection_reports: [{ id: 'r1', org_id: 'org-a', share_token: OLD }] })
    const r = await links.rotateReportShareToken(db.client as never, 'org-a', 'r1', OLD)
    if (!r.ok) throw new Error('rotate failed')
    expect(r.token).toMatch(/^[0-9a-f]{64}$/)
    expect(db.tables.inspection_reports[0].share_token).toBe(r.token)
    expect(db.tables.inspection_reports.some((x) => x.share_token === OLD)).toBe(false)
    expect(await links.rotateReportShareToken(db.client as never, 'org-a', 'r1', OLD)).toEqual({ ok: false, reason: 'changed' })
    // Another company's id never rotates (company-scoped write).
    expect(await links.rotateReportShareToken(db.client as never, 'org-b', 'r1', r.token)).toEqual({ ok: false, reason: 'changed' })
  })
  it('the page refuses through the same rule (fence + expiry checked before the report is returned)', () => {
    const src = read('app/r/[token]/page.tsx')
    expect(src).toMatch(/if \(!reportLinkOpens\(report, fence, linkSettings\)\) return null/)
    expect(src.indexOf('reportLinkOpens(report')).toBeLessThan(src.indexOf('normalizeReportDocForOrg(admin, report.doc'))
  })
})

// ---- 4. staff sign-in throttle -----------------------------------------------------------------------------------------
describe('staff sign-in throttle', () => {
  const okSession = { data: { session: { access_token: 'a', refresh_token: 'r', expires_at: 9e9, expires_in: 3600, token_type: 'bearer', user: { id: 'u1' } } }, error: null }
  const badPassword = { data: { session: null }, error: { message: 'Invalid login credentials', status: 400 } }
  let locked: Record<string, number>
  let failed: string[][]
  let cleared: string[][]
  let missing: boolean
  function throttleDb() {
    return {
      rpc: async (name: string, args: { p_keys: string[] }) => {
        if (missing) return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}(p_keys) in the schema cache` } }
        if (name === 'auth_login_throttle_check') return { data: Math.max(0, ...args.p_keys.map((k) => locked[k] ?? 0)), error: null }
        if (name === 'auth_login_throttle_fail') { failed.push(args.p_keys); return { data: 0, error: null } }
        if (name === 'auth_login_throttle_clear') { cleared.push(args.p_keys); return { data: null, error: null } }
        return { data: null, error: null }
      },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { org_id: 'org-a', active: true }, error: null }) }) }) }),
    }
  }
  const req = (email: string, ip = '203.0.113.7', cookie?: string) => {
    const form = new FormData()
    form.set('email', email)
    form.set('password', 'pw')
    return new NextRequest('https://old-app.vercel.app/api/auth/login', { method: 'POST', body: form, headers: { host: 'old-app.vercel.app', 'x-forwarded-for': `${ip}, 10.0.0.1`, ...(cookie ? { cookie } : {}) } })
  }
  /** The known-device cookie a successful sign-in set ("name=value"). */
  const deviceCookieOf = (res: Response) => {
    const m = /(capitol_kd_[0-9a-f]{16})=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')
    if (!m) throw new Error('no known-device cookie set')
    return `${m[1]}=${m[2]}`
  }
  const errorOf = (res: Response) => new URL(res.headers.get('location') ?? 'http://x').searchParams.get('error')

  beforeAll(() => {
    process.env.LOGIN_DEVICE_SECRET = 'test-device-secret'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
    delete process.env.APP_BASE_DOMAIN
    delete process.env.DEPLOYMENT_ORG_ID
  })
  beforeEach(() => {
    locked = {}
    failed = []
    cleared = []
    missing = false
    service = throttleDb()
  })
  jest.setTimeout(20000)

  it('keys: per account + address (or + known device), per account, per address; never the raw email', () => {
    const { loginThrottleKeys } = jest.requireActual('@/lib/login-throttle') as typeof import('@/lib/login-throttle')
    const a = loginThrottleKeys(' Ann@Example.test ', '203.0.113.7')
    expect(a).toEqual(loginThrottleKeys('ann@example.test', '203.0.113.7'))
    const b = loginThrottleKeys('bob@example.test', '203.0.113.7')
    expect([a.pair !== b.pair, a.email !== b.email, a.ip === b.ip]).toEqual([true, true, true])
    expect(JSON.stringify(a)).not.toMatch(/ann|203\.0/)
    expect(loginThrottleKeys('x@y.z', 'unknown').ip).toBeNull()
  })

  it("a locked account is refused BEFORE the password is checked; another account on the same address still signs in", async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    const { loginThrottleKeys } = jest.requireActual('@/lib/login-throttle') as typeof import('@/lib/login-throttle')
    locked[loginThrottleKeys('ann@example.test', '203.0.113.7').email] = 120
    const res = await POST(req('ann@example.test'))
    expect(errorOf(res)).toMatch(/Too many sign-in attempts\. Please wait 2 minutes/)
    expect(signIn).not.toHaveBeenCalled()
    // No global lockout: Bob, same address, is not touched by Ann's lock.
    signIn.mockResolvedValue(okSession)
    const bob = await POST(req('bob@example.test'))
    expect(bob.headers.get('set-cookie')).toContain('sb-proj-auth-token')
  })

  it('a wrong password is counted on all three keys; success clears only the account keys (never the address)', async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    const { loginThrottleKeys } = jest.requireActual('@/lib/login-throttle') as typeof import('@/lib/login-throttle')
    const k = loginThrottleKeys('ann@example.test', '203.0.113.7')
    signIn.mockResolvedValueOnce(badPassword)
    expect(errorOf(await POST(req('ann@example.test')))).toBe('Invalid login credentials')
    expect(failed).toEqual([[k.pair, k.email, k.ip]])
    signIn.mockResolvedValueOnce(okSession)
    await POST(req('ann@example.test'))
    expect(cleared).toEqual([[k.pair, k.email]])
  })

  it("Supabase's own 429 or an outage is not counted as a wrong password", async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    signIn.mockResolvedValueOnce({ data: { session: null }, error: { message: 'rate', status: 429 } })
    await POST(req('ann@example.test'))
    signIn.mockResolvedValueOnce({ data: { session: null }, error: { message: 'down', status: 503 } })
    await POST(req('ann@example.test'))
    expect(failed).toEqual([])
  })

  it('known device: an attacker hammering the owner’s email from many addresses cannot stop the owner’s correct sign-in', async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    const { loginThrottleKeys } = jest.requireActual('@/lib/login-throttle') as typeof import('@/lib/login-throttle')
    signIn.mockResolvedValue(okSession)
    // The owner signed in from home once: that browser is now a known device (httpOnly, sent only to the sign-in route).
    const first = await POST(req('owner@example.test', '198.51.100.20'))
    const sc = first.headers.get('set-cookie') ?? ''
    expect(sc).toMatch(/capitol_kd_[0-9a-f]{16}=/)
    expect(sc).toMatch(/Path=\/api\/auth\/login/i)
    expect(sc).toMatch(/HttpOnly/i)
    const cookie = deviceCookieOf(first)
    // The attack: the owner's account key is locked; every attacker address is locked; even owner-email + the owner's own
    // address pair is locked (an attacker could share it).
    const k = loginThrottleKeys('owner@example.test', '198.51.100.20')
    locked[k.email] = 900
    locked[k.pair] = 900
    for (let i = 0; i < 20; i++) locked[loginThrottleKeys('owner@example.test', `192.0.2.${i}`).ip!] = 900
    // A new device is refused before the password check…
    signIn.mockClear()
    expect(errorOf(await POST(req('owner@example.test', '198.51.100.20')))).toMatch(/Too many sign-in attempts/)
    expect(signIn).not.toHaveBeenCalled()
    // …the owner's known device signs in with the correct password.
    const res = await POST(req('owner@example.test', '198.51.100.20', cookie))
    expect(res.headers.get('set-cookie')).toContain('sb-proj-auth-token')
    // A forged or other-account cookie counts for nothing.
    const forgedCookie = cookie.replace(/=v1\.([^.]+)\./, '=v1.AAAAAAAAAAAAAAAAAAAAAAAA.')
    expect(errorOf(await POST(req('owner@example.test', '198.51.100.20', forgedCookie)))).toMatch(/Too many sign-in attempts/)
    const otherName = cookie.replace(/^capitol_kd_[0-9a-f]{16}/, (await import('@/lib/login-throttle')).knownDeviceCookieName('bob@example.test'))
    signIn.mockResolvedValueOnce(badPassword)
    await POST(req('bob@example.test', '198.51.100.20', otherName))
    expect(failed.at(-1)?.[0]).toBe(loginThrottleKeys('bob@example.test', '198.51.100.20').pair) // treated as a new device
  })

  it('a shared office address with one bad bot: others with correct passwords on known devices still sign in', async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    const { loginThrottleKeys } = jest.requireActual('@/lib/login-throttle') as typeof import('@/lib/login-throttle')
    const OFFICE = '203.0.113.50'
    signIn.mockResolvedValue(okSession)
    const ann = deviceCookieOf(await POST(req('ann@example.test', OFFICE)))
    const bob = deviceCookieOf(await POST(req('bob@example.test', OFFICE)))
    // The bot burns the office address.
    locked[loginThrottleKeys('x@example.test', OFFICE).ip!] = 900
    for (const [email, cookie] of [['ann@example.test', ann], ['bob@example.test', bob]] as const) {
      const res = await POST(req(email, OFFICE, cookie))
      expect(res.headers.get('set-cookie')).toContain('sb-proj-auth-token')
    }
    // A known device still answers to its OWN key: wrong passwords from Ann's device lock Ann's device only.
    const annDevice = (await import('@/lib/login-throttle')).readKnownDevice(ann.split('=').slice(1).join('='), 'ann@example.test')
    locked[loginThrottleKeys('ann@example.test', OFFICE, annDevice).pair] = 60
    expect(errorOf(await POST(req('ann@example.test', OFFICE, ann)))).toMatch(/Too many sign-in attempts/)
    expect((await POST(req('bob@example.test', OFFICE, bob))).headers.get('set-cookie')).toContain('sb-proj-auth-token')
  })

  it('before the migration (functions missing) sign-in works exactly as before, and says so in the log', async () => {
    const { POST } = await import('@/app/api/auth/login/route')
    missing = true
    signIn.mockResolvedValue(okSession)
    const res = await POST(req('ann@example.test'))
    expect(res.headers.get('set-cookie')).toContain('sb-proj-auth-token')
    expect(signIn).toHaveBeenCalledTimes(1)
    expect((console.warn as jest.Mock).mock.calls.some((c) => /login throttle not applied/.test(String(c[0])))).toBe(true)
  })
})

// ---- 5. trial form -----------------------------------------------------------------------------------------------------
describe('/api/trial-signup: honeypot and a database rate limit', () => {
  let allow = true
  beforeEach(() => {
    allow = true
    service = { rpc: async () => ({ data: allow, error: null }) }
  })
  const body = { firstName: 'A', lastName: 'B', email: 'a@b.test', phone: '555', companyName: 'Co', teamSize: '1-5 people' }
  const post = (b: unknown) => new NextRequest('https://x.test/api/trial-signup', { method: 'POST', body: JSON.stringify(b), headers: { 'content-type': 'application/json' } })
  it('a filled honeypot gets a normal answer and sends nothing', async () => {
    const { POST } = await import('@/app/api/trial-signup/route')
    const res = await POST(post({ ...body, trial_hp_ref_7q: 'http://spam.test' }))
    expect(res.status).toBe(200)
    expect(sendMail).not.toHaveBeenCalled()
  })
  it('over the limit → 429 and nothing sent; under it → sent', async () => {
    const { POST } = await import('@/app/api/trial-signup/route')
    allow = false
    expect((await POST(post(body))).status).toBe(429)
    expect(sendMail).not.toHaveBeenCalled()
    allow = true
    expect((await POST(post(body))).status).toBe(200)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})

// ---- 6. host fence on crew links and comp agreements; small removals ---------------------------------------------------
describe('host fence on crew links / comp agreements, and removed surfaces', () => {
  it("a crew trade link opened on another company's address is not a link", async () => {
    const { resolveCrewLink } = jest.requireActual('@/lib/crew-link') as typeof import('@/lib/crew-link')
    const TOKEN = 'a'.repeat(64)
    const db = createFakeDb({
      work_orders: [{ id: 'w1', org_id: 'org-a', job_id: 'j1', trade: 'roofing', status: 'scheduled', scheduled_date: '2099-01-01', install_days: 1, assigned_sub_id: 's1', crew_link_token: TOKEN }],
      production_jobs: [{ id: 'j1', org_id: 'org-a', job_number: '1', address_text: 'x', cancelled_at: null }],
      orgs: [{ id: 'org-a', timezone: 'UTC' }],
    })
    fence = { kind: 'org', orgId: 'org-b', source: 'host' }
    expect(await resolveCrewLink(db.client as never, TOKEN)).toEqual({ ok: false, reason: 'invalid', orgId: null })
    fence = { kind: 'org', orgId: 'org-a', source: 'host' }
    expect(await resolveCrewLink(db.client as never, TOKEN)).toMatchObject({ ok: true, ctx: { orgId: 'org-a', workOrderId: 'w1' } })
  })
  it('crew day links and comp agreement signing check the same fence', () => {
    expect(read('lib/service-plans-access.ts')).toMatch(/if \(!fenceAllowsOrg\(await getRequestHostFence\(\), crew\.orgId\)\) return null/)
    expect(read('app/api/comp-agreements/sign/[token]/route.ts')).toMatch(/!fenceAllowsOrg\(await getRequestHostFence\(\), agreement\.org_id\)/)
    expect(read('app/comp-agreements/sign/[token]/page.tsx')).toMatch(/!fenceAllowsOrg\(await getRequestHostFence\(\), data\.org_id\)/)
  })
  it('/api/whoami is gone; the contract signing 500 never returns internal error text', () => {
    expect(fs.existsSync(path.join(ROOT, 'app/api/whoami/route.ts'))).toBe(false)
    const sign = read('app/api/contracts/sign/route.ts')
    expect(sign).not.toMatch(/error instanceof Error \? error\.message : 'Failed to sign contract'/)
  })
})
