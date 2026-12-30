/** @jest-environment node */
/**
 * Roles + Presets and Price book + Service types became two tabbed pages, and Team pay got a door from Payroll. Nothing
 * about who may open what changed: this is the role x tab table, checked through the server pages themselves and
 * through each tab's own data route.
 */
import { NextRequest } from 'next/server'

import { pickTab, pricingTabsFor, rolesTabsFor } from '@/lib/admin-tabs'
import { navContextFor } from '@/lib/nav-context'
import { menuGroups, visibleNav } from '@/lib/nav-config'
import { isPayrollAdminRole, PAYROLL_ADMIN_ROLES } from '@/lib/payroll-admin-access'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'

const mockProfile = { role: 'admin' }
jest.mock('@/lib/auth', () => ({
  requireAuth: jest.fn(async () => ({ profile: mockProfile })),
  requireAuthApi: jest.fn(async () => ({ authUser: { id: 'u1' }, profile: { ...mockProfile, org_id: 'o1' } })),
}))
jest.mock('@/lib/supabase/active-session', () => ({ getActiveSessionUser: jest.fn(async () => ({ data: { user: { id: 'u1' } }, error: null })) }))
// Every read answers: the signed-in person's row from `users`, nothing anywhere else. Only the route's gate matters here.
jest.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      let one = false
      const chain: object = new Proxy({}, {
        get: (_t, key) => {
          if (key === 'then') {
            const data = table === 'users' ? (one ? { id: 'u1', org_id: 'o1', role: mockProfile.role } : []) : one ? null : []
            return (done: (v: unknown) => void) => done({ data, error: null })
          }
          return () => {
            if (key === 'single' || key === 'maybeSingle') one = true
            return chain
          }
        },
      })
      return chain
    },
  }),
}))
jest.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
jest.mock('@/app/admin/roles/RolesAndPermissions', () => () => null)
jest.mock('@/app/admin/pricing/PricingScreen', () => () => null)

const RolesPage = require('@/app/admin/roles/page').default
const PricingPage = require('@/app/admin/pricing/page').default

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'

type Handler = (r: NextRequest) => Promise<Response>
const call = async (route: string, method: string, query = '') => {
  const handler = (require(`@/app/api/admin/${route}/route`) as Record<string, Handler>)[method]
  const body = method === 'POST' || method === 'PATCH' ? '{}' : undefined
  const req = new NextRequest(`https://crm.example/api/admin/${route}${query}`, { method, body, headers: { cookie: `sb-x-auth-token=${encodeURIComponent(JSON.stringify({ access_token: 't' }))}` } })
  const res = await handler(req)
  expect(res.status).not.toBe(401)
  return res.status !== 403
}
// role: [roles, presets, people, price-book, services]. 1 = may open. The same before (the separate pages) and after,
// except that Service types is now closed to the roles its route never let change anything.
const TABLE: Record<string, [number, number, number, number, number]> = {
  admin: [1, 1, 1, 1, 1],
  owner: [1, 1, 1, 0, 1],
  operations: [0, 1, 0, 1, 1],
  regional_manager: [1, 1, 1, 1, 0],
  regional_setter_manager: [0, 1, 0, 0, 0],
  sales_manager: [0, 1, 0, 1, 0],
  setter_manager: [0, 1, 0, 0, 0],
  sales_rep: [0, 1, 0, 0, 0],
  closer: [0, 1, 0, 0, 0],
  setter: [0, 1, 0, 0, 0],
  canvasser: [0, 1, 0, 0, 0],
  field_tech: [0, 1, 0, 0, 0],
}

const open = async (page: (p: unknown) => Promise<{ props: { tabs: string[]; active: string } }>, tab?: string) =>
  (await page({ searchParams: tab ? { tab } : {} })).props

describe('role x tab', () => {
  it.each(Object.entries(TABLE))('%s', async (role, [roles, presets, people, priceBook, services]) => {
    mockProfile.role = role
    const wantRoles = [roles && 'roles', presets && 'presets', people && 'people'].filter(Boolean)
    const wantPricing = [priceBook && 'price-book', services && 'services'].filter(Boolean)
    expect(rolesTabsFor(role)).toEqual(wantRoles)
    expect(pricingTabsFor(role)).toEqual(wantPricing)
    // asking for a tab by address never opens one this person does not have
    for (const asked of ['roles', 'presets', 'people']) {
      const props = await open(RolesPage, asked)
      expect(props.tabs).toEqual(wantRoles)
      expect(wantRoles).toContain(props.active)
      if (wantRoles.includes(asked)) expect(props.active).toBe(asked)
    }
    if (wantPricing.length === 0) await expect(open(PricingPage)).rejects.toThrow('redirect:/dashboard')
    else {
      for (const asked of ['price-book', 'services']) {
        const props = await open(PricingPage, asked)
        expect(wantPricing).toContain(props.active)
        if (wantPricing.includes(asked)) expect(props.active).toBe(asked)
      }
    }
  })

  it('the old service types address still opens service types', async () => {
    mockProfile.role = 'admin'
    expect((await open(PricingPage)).active).toBe('services')
    expect(pickTab(['price-book'], 'services')).toBe('price-book')
  })

  // The tab rules are the data routes' own rules: each route is called, and its gate answers.
  it.each(Object.entries(TABLE))('the data routes answer %s as the tabs do', async (role, [roles, presets, people, priceBook, services]) => {
    mockProfile.role = role
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await call('roles', 'GET')).toBe(!!roles)
    expect(await call('presets', 'GET')).toBe(!!presets)
    expect(await call('user-permissions', 'GET', '?userId=u2')).toBe(!!people)
    expect(await call('proposals', 'GET')).toBe(!!priceBook)
    for (const method of ['POST', 'PATCH', 'DELETE']) expect([method, await call('roofing-types', method)]).toEqual([method, !!services])
  })

  it('old addresses redirect to their tab', async () => {
    const rows: Array<{ source: string; destination: string }> = await require('../../next.config.js').redirects()
    const to = Object.fromEntries(rows.map((r) => [r.source, r.destination]))
    expect(to['/admin/presets']).toBe('/admin/roles?tab=presets')
    expect(to['/admin/proposals']).toBe('/admin/pricing?tab=price-book')
  })
})

describe('Team pay', () => {
  const menu = (role: string, payroll = true) => {
    const c = navContextFor({ role, permsReady: true, permissionNames: new Set<string>(), features: { payroll } } as never)
    return menuGroups(visibleNav(c)).flatMap((g) => g.items.map((i) => i.href))
  }

  it('PAYROLL_ADMIN_ROLES is unchanged', () => {
    expect([...PAYROLL_ADMIN_ROLES]).toEqual(['admin', 'owner', 'operations'])
  })

  it.each(['setter_manager', 'sales_manager', 'regional_setter_manager', 'regional_manager'])('%s keeps a way in and gets no other payroll page', (role) => {
    expect(canUseManagerStatementView(role)).toBe(true)
    expect(isPayrollAdminRole(role)).toBe(false)
    const hrefs = menu(role)
    expect(hrefs).toContain('/commissions/team')
    for (const h of ['/admin/payroll', '/admin/time']) expect(hrefs).not.toContain(h)
  })

  it('payroll admins use Payroll; people without direct-report access get nothing new', () => {
    for (const role of ['admin', 'owner', 'operations', 'sales_rep', 'closer', 'setter', 'canvasser', 'field_tech']) expect([role, menu(role).includes('/commissions/team')]).toEqual([role, false])
  })

  it('a company without payroll has no Team pay entry', () => {
    expect(menu('sales_manager', false)).not.toContain('/commissions/team')
  })
})
