/** requireAuth({ next }) sends a signed-out person to sign-in and back to the same page; a foreign `next` is dropped. */
const redirect = jest.fn((to: string) => {
  throw new Error(`REDIRECT ${to}`)
})
jest.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }))
jest.mock('next/headers', () => ({ cookies: () => ({ getAll: () => [], get: () => undefined }), headers: () => new Headers() }))

import { requireAuth } from '@/lib/auth'

describe('requireAuth next', () => {
  const env = process.env
  beforeEach(() => {
    redirect.mockClear()
    process.env = { ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc' }
  })
  afterAll(() => {
    process.env = env
  })

  it('returns to the review page after sign-in', async () => {
    await expect(requireAuth({ next: '/ai-changes/abc' })).rejects.toThrow('REDIRECT /login?next=%2Fai-changes%2Fabc')
  })
  it('a foreign next is dropped (no open redirect)', async () => {
    await expect(requireAuth({ next: '//evil.example/x' })).rejects.toThrow(/^REDIRECT \/login$/)
  })
  it('no next: plain sign-in, as before', async () => {
    await expect(requireAuth()).rejects.toThrow(/^REDIRECT \/login$/)
  })
})
