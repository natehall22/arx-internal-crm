/**
 * Roles + Presets and Price book + Service types became two tabbed pages, and Team pay got a door from Payroll. Nothing
 * about who may open what changed: this is the role x tab table, checked through the server pages themselves.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { pickTab, pricingTabsFor, rolesTabsFor } from '@/lib/admin-tabs'
import { navContextFor } from '@/lib/nav-context'
import { menuGroups, visibleNav } from '@/lib/nav-config'
import { isPayrollAdminRole, PAYROLL_ADMIN_ROLES } from '@/lib/payroll-admin-access'
import { canUseManagerStatementView } from '@/lib/payroll-statement-roles'

const mockProfile = { role: 'admin' }
jest.mock('@/lib/auth', () => ({ requireAuth: jest.fn(async () => ({ profile: mockProfile })) }))
jest.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
jest.mock('@/app/admin/roles/RolesAndPermissions', () => () => null)
jest.mock('@/app/admin/pricing/PricingScreen', () => () => null)

const RolesPage = require('@/app/admin/roles/page').default
const PricingPage = require('@/app/admin/pricing/page').default

const read = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8')

// role: [roles, presets, people, price-book, services]. 1 = may open. The same before (the separate pages) and after.
const TABLE: Record<string, [number, number, number, number, number]> = {
  admin: [1, 1, 1, 1, 1],
  owner: [1, 1, 1, 0, 0],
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

  it('the tab rules are the data routes’ own rules', () => {
    expect(read('app/api/admin/roles/route.ts')).toContain("!isOrgSuperuserRoleSlug(profile.role) && profile.role !== 'regional_manager'")
    expect(read('app/api/admin/pricing/route.ts')).toContain("!['admin', 'operations'].includes(profile.role)")
    expect(read('app/api/admin/proposals/route.ts')).toContain('!canViewProposalSettings(profile.role)')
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
