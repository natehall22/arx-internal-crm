/** @jest-environment node */
/**
 * Two-step sign-in (lib/mfa.ts, lib/mfa-server.ts, lib/auth.ts): required roles at aal1 are refused on pages and APIs, aal2 passes,
 * the grace window works, field roles are unaffected, the iPhone Bearer path is checked the same way, the hand-rolled routes'
 * drop-in refuses an enrolled aal1 session, owner reset is audited (no audit row → no reset), and support never reaches it.
 */
type Row = Record<string, unknown>

let authHeader: string | null = null
let cookieToken: string | null = null
let users: Record<string, { factors?: Array<{ id: string; status: string; factor_type: string }>; app_metadata?: Row }> = {}
let profiles: Row[] = []
let orgSettings: Row = {}
let auditRows: Row[] = []
let auditFails = false
let rpcCalls: Array<{ fn: string; args: Row }> = []
let deleted: Array<{ userId: string; id: string }> = []

function jwt(sub: string, aal: 'aal1' | 'aal2'): string {
  const b = Buffer.from(JSON.stringify({ sub, aal })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `h.${b}.s`
}
function subOf(token: string): string | null {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString()).sub
  } catch {
    return null
  }
}

jest.mock('next/headers', () => ({
  headers: () => new Map(authHeader ? [['authorization', authHeader]] : []),
  cookies: () => ({
    getAll: () => (cookieToken ? [{ name: 'sb-proj-auth-token', value: JSON.stringify({ access_token: cookieToken }) }] : []),
  }),
}))
jest.mock('next/navigation', () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }),
}))

function query(table: string) {
  const filters: Array<[string, unknown]> = []
  let insertRow: Row | null = null
  const rows = (): Row[] => {
    if (table === 'users') return profiles.filter((p) => filters.every(([k, v]) => p[k] === v))
    if (table === 'orgs') return [{ id: 'org-a', settings: orgSettings, timezone: 'America/New_York', name: 'Acme' }]
    return []
  }
  const done = () => {
    if (insertRow) {
      if (table === 'permission_audit') {
        if (auditFails) return { data: null, error: { message: 'boom' } }
        auditRows.push(insertRow)
      }
      return { data: null, error: null }
    }
    return { data: rows(), error: null }
  }
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (k: string, v: unknown) => {
      filters.push([k, v])
      return q
    },
    order: () => q,
    insert: (r: Row) => {
      insertRow = r
      return q
    },
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej),
  }
  return q
}

jest.mock('@supabase/supabase-js', () => {
  const actual = jest.requireActual('@supabase/supabase-js')
  return {
    ...actual,
    createClient: () => ({
      auth: {
        getUser: async (token?: string) => {
          const sub = token ? subOf(token) : null
          return sub && users[sub] ? { data: { user: { id: sub, email: `${sub}@x.test`, ...users[sub] } }, error: null } : { data: { user: null }, error: { message: 'bad' } }
        },
        getSession: async () => ({ data: { session: null } }),
        admin: {
          getUserById: async (id: string) => ({ data: { user: users[id] ? { id, ...users[id] } : null }, error: null }),
          updateUserById: async (id: string, attrs: { app_metadata?: Row }) => {
            users[id] = { ...users[id], app_metadata: { ...(users[id]?.app_metadata ?? {}), ...(attrs.app_metadata ?? {}) } }
            return { data: {}, error: null }
          },
          mfa: {
            listFactors: async ({ userId }: { userId: string }) => ({ data: { factors: users[userId]?.factors ?? [] }, error: null }),
            deleteFactor: async ({ userId, id }: { userId: string; id: string }) => {
              deleted.push({ userId, id })
              users[userId] = { ...users[userId], factors: (users[userId]?.factors ?? []).filter((f) => f.id !== id) }
              return { data: { id }, error: null }
            },
          },
        },
      },
      from: (t: string) => query(t),
      rpc: async (fn: string, args: Row) => {
        rpcCalls.push({ fn, args })
        if (fn === 'merge_org_settings') orgSettings = { ...orgSettings, [String((args.p_path as string[])[0])]: { ...((orgSettings[(args.p_path as string[])[0]] as Row) ?? {}), ...(args.p_set as Row) } }
        return { data: null, error: null }
      },
    }),
  }
})

import { getAuthContext, MfaRequiredError, requireAuth, requireAuthApi, requireAuthForTwoStep } from '@/lib/auth'
import { mfaDecision, mfaGraceOpen, mfaRequiredFor, normalizeBackupCode, readMfaSettings, tokenAal } from '@/lib/mfa'
import { getUserMfaChecked, issueBackupCodes, spendBackupCode } from '@/lib/mfa-server'
import { supportRequestRefusal } from '@/lib/support/token'
import { createClient } from '@supabase/supabase-js'

const VERIFIED = [{ id: 'f-1', status: 'verified', factor_type: 'totp' }]
const DAY = 86_400_000

function person(id: string, profile: Row, factors: typeof VERIFIED | [] = []) {
  users[id] = { factors }
  profiles.push({ id, org_id: 'org-a', active: true, email: `${id}@x.test`, ...profile })
}
function signIn(id: string, aal: 'aal1' | 'aal2', via: 'bearer' | 'cookie' = 'cookie') {
  const t = jwt(id, aal)
  authHeader = via === 'bearer' ? `Bearer ${t}` : null
  cookieToken = via === 'cookie' ? t : null
}

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key'
  delete process.env.DEPLOYMENT_ORG_ID
  delete process.env.APP_BASE_DOMAIN
})
beforeEach(() => {
  authHeader = null
  cookieToken = null
  users = {}
  profiles = []
  orgSettings = { twoStep: { graceDays: 7, graceStartedAt: new Date().toISOString() } }
  auditRows = []
  auditFails = false
  rpcCalls = []
  deleted = []
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('pure rules', () => {
  test('who must use it: owners, super admins and the payroll roles; never field roles', () => {
    for (const role of ['admin', 'owner', 'operations']) expect(mfaRequiredFor({ role, active: true })).toBe(true)
    expect(mfaRequiredFor({ role: 'sales_manager', is_super_admin: true, active: true })).toBe(true)
    for (const role of ['setter', 'canvasser', 'inside_sales', 'field_tech', 'sales_rep', 'closer', 'regional_manager']) expect(mfaRequiredFor({ role, active: true })).toBe(false)
    expect(mfaRequiredFor(null)).toBe(false)
  })
  test('the decision', () => {
    expect(mfaDecision({ aal: 'aal2', enrolled: true, required: true, graceOpen: false })).toBe('ok')
    expect(mfaDecision({ aal: 'aal1', enrolled: true, required: false, graceOpen: true })).toBe('challenge')
    expect(mfaDecision({ aal: 'aal1', enrolled: false, required: true, graceOpen: true })).toBe('ok')
    expect(mfaDecision({ aal: 'aal1', enrolled: false, required: true, graceOpen: false })).toBe('enroll')
    expect(mfaDecision({ aal: 'aal1', enrolled: false, required: false, graceOpen: false })).toBe('ok')
  })
  test('settings: default 7 days, clamped 0..30; window counted from the clock start', () => {
    expect(readMfaSettings({}).graceDays).toBe(7)
    expect(readMfaSettings({ twoStep: { graceDays: 99 } }).graceDays).toBe(30)
    expect(readMfaSettings({ twoStep: { graceDays: -3 } }).graceDays).toBe(0)
    const now = new Date('2027-01-10T12:00:00Z')
    expect(mfaGraceOpen({ graceDays: 7, graceStartedAt: '2027-01-05T12:00:00Z' }, now)).toBe(true)
    expect(mfaGraceOpen({ graceDays: 7, graceStartedAt: '2027-01-02T12:00:00Z' }, now)).toBe(false)
    expect(mfaGraceOpen({ graceDays: 0, graceStartedAt: '2027-01-10T11:00:00Z' }, now)).toBe(false)
  })
  test('token aal and code shapes', () => {
    expect(tokenAal(jwt('u', 'aal2'))).toBe('aal2')
    expect(tokenAal(jwt('u', 'aal1'))).toBe('aal1')
    expect(tokenAal('garbage')).toBe('aal1')
    expect(normalizeBackupCode('abcde-fghjk')).toBe('ABCDEFGHJK')
    expect(normalizeBackupCode('short')).toBeNull()
  })
})

describe('enforcement in requireAuth / requireAuthApi (one place)', () => {
  test('a required role with an app at aal1: API 401 (MfaRequiredError), page → /two-step, layouts get null', async () => {
    person('adm', { role: 'admin' }, VERIFIED)
    signIn('adm', 'aal1')
    await expect(requireAuthApi()).rejects.toBeInstanceOf(MfaRequiredError)
    await expect(requireAuthApi()).rejects.toMatchObject({ need: 'challenge', status: 401 })
    await expect(requireAuth({ next: '/ops' })).rejects.toThrow('REDIRECT:/two-step?next=%2Fops')
    await expect(getAuthContext()).resolves.toBeNull()
  })
  test('aal2 passes', async () => {
    person('own', { role: 'owner' }, VERIFIED)
    signIn('own', 'aal2')
    await expect(requireAuthApi()).resolves.toMatchObject({ profile: { id: 'own' }, mfa: { need: 'ok', aal: 'aal2' } })
  })
  test('the iPhone app (Bearer) is checked the same way', async () => {
    person('ops', { role: 'operations' }, VERIFIED)
    signIn('ops', 'aal1', 'bearer')
    await expect(requireAuthApi()).rejects.toBeInstanceOf(MfaRequiredError)
    signIn('ops', 'aal2', 'bearer')
    await expect(requireAuthApi()).resolves.toMatchObject({ profile: { id: 'ops' } })
  })
  test('grace: a required person with no app works while the window is open, then must set one up', async () => {
    person('adm', { role: 'admin' })
    signIn('adm', 'aal1')
    await expect(requireAuthApi()).resolves.toMatchObject({ mfa: { need: 'ok', required: true, enrolled: false } })
    orgSettings = { twoStep: { graceDays: 7, graceStartedAt: new Date(Date.now() - 8 * DAY).toISOString() } }
    await expect(requireAuthApi()).rejects.toMatchObject({ need: 'enroll' })
    await expect(requireAuth()).rejects.toThrow('REDIRECT:/two-step')
    // the two-step page itself still knows who it is
    await expect(requireAuthForTwoStep()).resolves.toMatchObject({ context: { mfa: { need: 'enroll' } }, bearer: false })
  })
  test('the grace clock starts (once) the first time the company needs it', async () => {
    orgSettings = {}
    person('adm', { role: 'admin' })
    signIn('adm', 'aal1')
    await expect(requireAuthApi()).resolves.toBeTruthy()
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]).toMatchObject({ fn: 'merge_org_settings', args: { p_path: ['twoStep'] } })
    expect(typeof (rpcCalls[0].args.p_set as Row).graceStartedAt).toBe('string')
  })
  test('field roles are unaffected (grace over, no app), and can opt in (then the code is asked)', async () => {
    orgSettings = { twoStep: { graceDays: 0, graceStartedAt: new Date(Date.now() - DAY).toISOString() } }
    for (const role of ['setter', 'canvasser', 'field_tech', 'sales_rep']) {
      profiles = []
      person(`p-${role}`, { role })
      signIn(`p-${role}`, 'aal1')
      await expect(requireAuthApi()).resolves.toMatchObject({ profile: { role } })
    }
    expect(rpcCalls).toHaveLength(0)
    profiles = []
    person('set', { role: 'setter' }, VERIFIED)
    signIn('set', 'aal1')
    await expect(requireAuthApi()).rejects.toMatchObject({ need: 'challenge' })
  })
})

describe('hand-rolled routes: getUserMfaChecked', () => {
  test('an enrolled aal1 session gets no user; aal2 and un-enrolled pass', async () => {
    const client = createClient('u', 'k')
    users = { a: { factors: VERIFIED }, b: { factors: [] } }
    expect((await getUserMfaChecked(client, jwt('a', 'aal1'))).data.user).toBeNull()
    expect((await getUserMfaChecked(client, jwt('a', 'aal1'))).error).toMatchObject({ code: 'mfa_required' })
    expect((await getUserMfaChecked(client, jwt('a', 'aal2'))).data.user).toMatchObject({ id: 'a' })
    expect((await getUserMfaChecked(client, jwt('b', 'aal1'))).data.user).toMatchObject({ id: 'b' })
    expect((await getUserMfaChecked(client, 'bad')).data.user).toBeNull()
  })
  test('no raw auth.getUser left in server routes (only lib/auth.ts, lib/mfa-server.ts, client pages and the whoami debug route)', () => {
    const { execSync } = jest.requireActual('child_process') as typeof import('child_process')
    const out = execSync("grep -rln 'await [A-Za-z]*\\.auth\\.getUser(' app lib --include=*.ts --include=*.tsx || true", { cwd: process.cwd() }).toString().split('\n').filter(Boolean)
    const allowed = new Set(['lib/auth.ts', 'lib/mfa-server.ts', 'app/api/whoami/route.ts', 'app/admin/campaigns/page.tsx', 'app/commissions/estimator/page.tsx', 'app/(canvass-app)/canvass/stats/page.tsx'])
    expect(out.filter((f) => !allowed.has(f) && !f.includes('__tests__'))).toEqual([])
  })
})

describe('owner reset (audited) and backup codes', () => {
  const ownerReset = async (body: Row) => {
    const { POST } = await import('@/app/api/admin/two-step/route')
    return POST(new Request('https://x.test/api/admin/two-step', { method: 'POST', body: JSON.stringify(body) }) as never)
  }
  test('an owner resets a same-company person: audit row first, then the apps are removed', async () => {
    person('own', { role: 'owner' }, VERIFIED)
    person('adm', { role: 'admin' }, [{ id: 'f-9', status: 'verified', factor_type: 'totp' }])
    signIn('own', 'aal2')
    const res = await ownerReset({ action: 'reset', userId: 'adm' })
    expect(res.status).toBe(200)
    expect(auditRows).toEqual([expect.objectContaining({ org_id: 'org-a', actor_user_id: 'own', target_user_id: 'adm', permission_name: 'two_step_sign_in', action: 'default' })])
    expect(deleted).toEqual([{ userId: 'adm', id: 'f-9' }])
  })
  test('no audit row → no reset', async () => {
    person('own', { role: 'owner' }, VERIFIED)
    person('adm', { role: 'admin' }, VERIFIED)
    signIn('own', 'aal2')
    auditFails = true
    expect((await ownerReset({ action: 'reset', userId: 'adm' })).status).toBe(500)
    expect(deleted).toEqual([])
  })
  test('an admin who is not an owner is refused; another company’s person is not found', async () => {
    person('adm', { role: 'admin' }, VERIFIED)
    person('own', { role: 'owner' }, VERIFIED)
    profiles.push({ id: 'other', org_id: 'org-b', role: 'admin', active: true })
    signIn('adm', 'aal2')
    expect((await ownerReset({ action: 'reset', userId: 'own' })).status).toBe(403)
    signIn('own', 'aal2')
    expect((await ownerReset({ action: 'reset', userId: 'other' })).status).toBe(404)
    expect(deleted).toEqual([])
  })
  test('backup codes: stored as hashes only, each works once, a new set replaces the old', async () => {
    const client = createClient('u', 'k')
    users = { a: { factors: VERIFIED } }
    const codes = (await issueBackupCodes(client, 'a'))!
    expect(codes).toHaveLength(10)
    const stored = users.a.app_metadata?.mfa_backup as string[]
    expect(stored).toHaveLength(10)
    expect(stored.join(' ')).not.toContain(codes[0].replace('-', ''))
    const c = normalizeBackupCode(codes[3])!
    expect(await spendBackupCode(client, 'a', c)).toBe(true)
    expect(await spendBackupCode(client, 'a', c)).toBe(false)
    await issueBackupCodes(client, 'a')
    expect(await spendBackupCode(client, 'a', normalizeBackupCode(codes[4])!)).toBe(false)
  })
})

describe('support access never touches two-step sign-in', () => {
  test.each(['/api/auth/mfa', '/two-step', '/api/admin/two-step', '/admin/two-step'])('%s is refused in every mode and method', (path) => {
    for (const level of ['view', 'full'] as const) for (const m of ['GET', 'POST']) expect(supportRequestRefusal(m, path, level)).toBe('Not available in support access')
  })
})
