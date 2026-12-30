/** @jest-environment node */
/** A signed-out person goes to sign-in and comes back to the same page, tab included, and only ever on this site. */
import { NextRequest } from 'next/server'

import { safeNextPath } from '@/lib/safe-next-path'
import { middleware } from '@/middleware'

const env = process.env
beforeAll(() => {
  process.env = { ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', APP_BASE_DOMAIN: '', DEPLOYMENT_ORG_ID: '' }
})
afterAll(() => {
  process.env = env
})

const signIn = async (path: string) => {
  const res = await middleware(new NextRequest(`https://crm.example${path}`, { headers: { host: 'crm.example' } }))
  return new URL(res.headers.get('location')!)
}

describe('middleware: the page asked for', () => {
  it('keeps the path and the query, encoded once', async () => {
    const url = await signIn('/admin/pricing?tab=price-book')
    expect(url.pathname).toBe('/login')
    expect(url.search).toBe('?next=%2Fadmin%2Fpricing%3Ftab%3Dprice-book')
    expect(safeNextPath(url.searchParams.get('next'), '')).toBe('/admin/pricing?tab=price-book')
  })

  it('an address too long for sign-in keeps the page and drops the query', async () => {
    expect((await signIn(`/customers?q=${'a'.repeat(2100)}`)).searchParams.get('next')).toBe('/customers')
  })

  it('a path alone is as before', async () => {
    expect((await signIn('/customers')).search).toBe('?next=%2Fcustomers')
  })

  it('a next typed onto a page never becomes the next', async () => {
    expect((await signIn('/customers?next=https://evil.example')).searchParams.get('next')).toBe('/customers?next=https://evil.example')
    expect((await signIn('/today?next=/customers')).searchParams.get('next')).toBeNull()
  })

  it.each(['//evil.example/x', '/admin//evil.example?x=1', '/%2F%2Fevil.example'])('%s never leaves this site', async (path) => {
    const url = await signIn(path)
    expect(url.host).toBe('crm.example')
    const next = safeNextPath(url.searchParams.get('next'), '/today')
    expect(new URL(next, 'https://crm.example').host).toBe('crm.example')
  })
})
