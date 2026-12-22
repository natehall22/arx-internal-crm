/** @jest-environment node */
/**
 * lib/auth.ts: one auth answer per server request (perRequest = React's request-scoped cache), and the profile read that starts
 * while the token is checked. Proves: one token check + one profile read per request however many callers; nothing carries into
 * the next request (another person, another company); callers cannot change each other's profile; the early read is used only
 * when the VERIFIED user id matches the id the token claims.
 */
const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'

/** A token shaped like a JWT whose payload claims `sub`. */
function token(sub: string, tag: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${b64({ alg: 'HS256' })}.${b64({ sub, tag })}.sig-${tag}`
}

let currentToken = ''
/** token → the user Supabase verifies it as (null = invalid). */
const verified = new Map<string, string | null>()
const profiles: Record<string, Record<string, unknown>> = {
  [USER_A]: { id: USER_A, org_id: 'org-a', role: 'admin', active: true, full_name: 'A' },
  [USER_B]: { id: USER_B, org_id: 'org-b', role: 'admin', active: true, full_name: 'B' },
}
let getUserCalls = 0
let profileReads: string[] = []

// A stand-in for React.cache: memo inside a "request" scope, a plain call outside one (exactly React's two behaviours).
let scope: Map<string, unknown> | null = null
jest.mock('@/lib/per-request', () => ({
  perRequest:
    <F extends (...args: never[]) => unknown>(fn: F) =>
    (...args: Parameters<F>) => {
      if (!scope) return fn(...args)
      const key = JSON.stringify(args)
      if (!scope.has(key)) scope.set(key, fn(...args))
      return scope.get(key)
    },
}))
async function inRequest<T>(run: () => Promise<T>): Promise<T> {
  scope = new Map()
  try {
    return await run()
  } finally {
    scope = null
  }
}

jest.mock('next/headers', () => ({
  headers: () => new Map([['authorization', `Bearer ${currentToken}`]]),
  cookies: () => ({ getAll: () => [], get: () => undefined }),
}))
jest.mock('next/navigation', () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`)
  }),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getUser: async (t: string) => {
        getUserCalls += 1
        const id = verified.get(t) ?? null
        return id ? { data: { user: { id, email: `${id}@example.test` } }, error: null } : { data: { user: null }, error: { message: 'bad' } }
      },
    },
    // Only the users table counts as a profile read (an admin with no authenticator app also reads the company's two-step
    // grace setting from orgs: lib/mfa-server.ts).
    from: (table: string) => ({
      select: () => ({
        eq: async (_col: string, id: string) => {
          if (table !== 'users') return { data: null, error: { message: 'not mocked' } }
          profileReads.push(id)
          return { data: profiles[id] ? [profiles[id]] : [], error: null }
        },
      }),
    }),
  }),
}))

import { getAuthContext, requireAuthApi, unverifiedTokenSubject } from '@/lib/auth'

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service'
  delete process.env.DEPLOYMENT_ORG_ID
})
beforeEach(() => {
  getUserCalls = 0
  profileReads = []
  verified.clear()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('one auth answer per request', () => {
  test('three callers in one request share one token check and one profile read', async () => {
    currentToken = token(USER_A, 'a1')
    verified.set(currentToken, USER_A)
    await inRequest(async () => {
      const [x, y, z] = await Promise.all([requireAuthApi(), getAuthContext(), requireAuthApi()])
      expect([x.profile.id, y?.profile.id, z.profile.id]).toEqual([USER_A, USER_A, USER_A])
    })
    expect(getUserCalls).toBe(1)
    expect(profileReads).toEqual([USER_A])
  })

  test('the next request starts empty: another person (another company) gets their own answer', async () => {
    currentToken = token(USER_A, 'a2')
    verified.set(currentToken, USER_A)
    const a = await inRequest(() => requireAuthApi())
    currentToken = token(USER_B, 'b2')
    verified.set(currentToken, USER_B)
    const b = await inRequest(() => requireAuthApi())
    expect(a.profile.org_id).toBe('org-a')
    expect(b.profile.org_id).toBe('org-b')
    expect(b.authUser.id).toBe(USER_B)
    expect(getUserCalls).toBe(2)
  })

  test('a signed-out request after a signed-in one is signed out (nothing remembered)', async () => {
    currentToken = token(USER_A, 'a3')
    verified.set(currentToken, USER_A)
    await inRequest(() => requireAuthApi())
    currentToken = token(USER_A, 'revoked')
    verified.set(currentToken, null)
    await expect(inRequest(() => requireAuthApi())).rejects.toThrow('Unauthorized')
  })

  test('outside a request scope nothing is memoized (every call checks the token)', async () => {
    currentToken = token(USER_A, 'a4')
    verified.set(currentToken, USER_A)
    await requireAuthApi()
    await requireAuthApi()
    expect(getUserCalls).toBe(2)
  })

  test('a caller changing its profile object does not change another caller\'s', async () => {
    currentToken = token(USER_A, 'a5')
    verified.set(currentToken, USER_A)
    await inRequest(async () => {
      const first = await requireAuthApi()
      ;(first.profile as { role: string }).role = 'setter'
      first.authUser.id = 'tampered'
      const second = await requireAuthApi()
      expect(second.profile.role).toBe('admin')
      expect(second.authUser.id).toBe(USER_A)
    })
  })
})

describe('the early profile read', () => {
  test('token claims B but Supabase verifies A: A\'s profile is read and returned, never B\'s', async () => {
    currentToken = token(USER_B, 'forged')
    verified.set(currentToken, USER_A)
    const ctx = await requireAuthApi()
    expect(ctx.profile.id).toBe(USER_A)
    expect(ctx.profile.org_id).toBe('org-a')
    expect(profileReads).toEqual([USER_B, USER_A])
  })

  test('claim matches the verified user: one profile read only', async () => {
    currentToken = token(USER_A, 'ok')
    verified.set(currentToken, USER_A)
    await requireAuthApi()
    expect(profileReads).toEqual([USER_A])
  })

  test('an invalid token is refused even though a profile read had started', async () => {
    currentToken = token(USER_A, 'bad')
    verified.set(currentToken, null)
    await expect(requireAuthApi()).rejects.toThrow('Unauthorized')
  })

  test('a token with no readable claim reads the profile after the check, as before', async () => {
    currentToken = 'not-a-jwt'
    verified.set(currentToken, USER_A)
    const ctx = await requireAuthApi()
    expect(ctx.profile.id).toBe(USER_A)
    expect(profileReads).toEqual([USER_A])
  })
})

describe('unverifiedTokenSubject', () => {
  test('reads a uuid sub; anything else is null', () => {
    expect(unverifiedTokenSubject(token(USER_A, 'x'))).toBe(USER_A)
    expect(unverifiedTokenSubject(token('not-a-uuid', 'x'))).toBeNull()
    expect(unverifiedTokenSubject('a.b')).toBeNull()
    expect(unverifiedTokenSubject('')).toBeNull()
  })
})
