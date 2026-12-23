import { activeMenuHref, menuGroups, phoneBar, UNBUILT_MENU_ITEMS, visibleNav, type NavContext } from '@/lib/nav-config'
import { resolveOrgProfile } from '@/lib/org-profile'

const flags = { isOpsOnly: false, canSeeOpsDashboard: false, canSeeJobBoard: false, canSeeInsideSales: false, projectsBarred: false, salesDocBarred: false, customerRecords: false, reports: false, isPayrollAdmin: false, earnsPay: false, payWeek: true }
const ctx = (o: Partial<Omit<NavContext, 'flags'>> & { flags?: Partial<NavContext['flags']> } = {}): NavContext => ({
  permsReady: true, role: 'sales_rep', fullAccess: false, permissionNames: new Set(), ...o, flags: { ...flags, ...o.flags },
})
const owner = ctx({ role: 'owner', fullAccess: true, features: { projectTools: true, quoteApproval: true }, flags: { canSeeOpsDashboard: true, canSeeJobBoard: true, canSeeInsideSales: true, isPayrollAdmin: true, earnsPay: true, reports: true } })
const closer = ctx({ permissionNames: new Set(['leads:view', 'opportunities:view', 'customers:view', 'scheduling:view']), flags: { earnsPay: true } })
const setter = ctx({ role: 'setter', permissionNames: new Set(['leads:view', 'canvass:view']) })
const crew = ctx({ role: 'field_tech', flags: { customerRecords: false } })

const every = (c: NavContext) => {
  const n = visibleNav(c)
  return [...n.sections.flatMap((s) => (s.children.length ? s.children.map((l) => l.href) : [s.href])), ...(n.canvass ? ['/canvass'] : [])]
}
const rows = (c: NavContext) => menuGroups(visibleNav(c)).flatMap((g) => g.items.map((i) => i.href))
const DISPATCH = '/ops/schedule?view=day'
const bar = (c: NavContext, tabs?: string[]) => phoneBar(visibleNav(c), tabs).map((t) => t.label)

describe('menu B', () => {
  it.each([['owner', owner], ['closer', closer], ['setter', setter], ['crew', crew]] as const)('%s: every visible page has exactly one row, and nothing else appears', (_name, c) => {
    const all = rows(c)
    // Dispatch is a view of Schedule, not a page of its own: it shows exactly when Schedule does.
    expect(all.includes(DISPATCH)).toBe(all.includes('/ops/schedule'))
    const r = all.filter((h) => h !== DISPATCH)
    expect(new Set(all).size).toBe(all.length)
    for (const href of every(c)) expect(r).toContain(href)
    const pipeline = visibleNav(c).sections.find((s) => s.id === 'pipeline')?.href
    for (const href of r) expect([...every(c), pipeline]).toContain(href)
  })

  it('groups the owner menu as Sales / Operations / Money; unbuilt items are hidden', () => {
    const g = menuGroups(visibleNav(owner))
    expect(g.map((x) => x.label)).toEqual([null, 'Sales', 'Operations', 'Money'])
    expect(g[1].items.map((i) => i.label).slice(0, 5)).toEqual(['Pipeline', 'Proposals', 'Builders', 'Customers', 'Canvass'])
    expect(g[2].items.map((i) => i.label).slice(0, 3)).toEqual(['Jobs', 'Lots', 'Schedule'])
    expect(g[2].items[3]).toMatchObject({ label: 'Dispatch', href: DISPATCH })
    expect(g[3].items.map((i) => i.label).slice(0, 3)).toEqual(['Invoices', 'Payroll', 'Reports'])
    expect(UNBUILT_MENU_ITEMS).toEqual(['tasks'])
  })

  it('Equipment / Inventory: at the end of Operations only with their switch on, for owners / office; others get My equipment, never Inventory', () => {
    const on = { projectTools: true, quoteApproval: true, equipment: true, inventory: true }
    const g = menuGroups(visibleNav({ ...owner, features: on }))
    expect(g.map((x) => x.label)).toEqual([null, 'Sales', 'Operations', 'Money'])
    expect(g.find((x) => x.label === 'Operations')!.items.slice(-2).map((i) => [i.label, i.href])).toEqual([['Fleet & equipment', '/equipment'], ['Inventory', '/inventory']])
    expect(rows(owner)).not.toContain('/equipment')
    expect(rows(ctx({ role: 'operations', features: { equipment: true } }))).toContain('/equipment')
    // Everyone else gets "My equipment" (their own pieces), never Inventory; it is never a phone tab.
    const mine = (c: NavContext) => menuGroups(visibleNav(c)).flatMap((g) => g.items).filter((i) => i.href === '/equipment').map((i) => i.label)
    expect(mine({ ...crew, features: on })).toEqual(['My fleet & equipment'])
    expect(mine({ ...closer, features: on })).toEqual(['My fleet & equipment'])
    expect(mine({ ...owner, features: on })).toEqual(['Fleet & equipment'])
    expect(mine(crew)).toEqual([])
    expect(bar({ ...crew, features: on })).not.toContain('My fleet & equipment')
    expect(rows(ctx({ role: 'field_tech', fullAccess: true, features: on }))).not.toContain('/inventory')
    expect(rows({ ...closer, features: on })).not.toContain('/inventory')
    expect(rows(ctx({ role: 'operations', permsReady: false, features: on }))).not.toContain('/equipment')
  })

  it('a service company keeps its own section order and words inside the groups', () => {
    const profile = resolveOrgProfile({ profile: { id: 'lawn_landscape' } })
    const n = visibleNav({ ...owner, profile })
    const sell = menuGroups(n, profile.nav.order).find((g) => g.id === 'sell')!.items.map((i) => i.label)
    const at = (l: string) => sell.indexOf(l)
    const quotes = n.sections.find((s) => s.id === 'quotes')!.label
    expect(at(quotes)).toBeGreaterThan(at('Pipeline'))
    expect(at('Customers')).toBeGreaterThan(at(quotes))
    const rank = (to: string) => n.sections.findIndex((s) => s.pages.includes(to.split('?')[0]) || s.href === to.split('?')[0])
    for (const g of menuGroups(n, profile.nav.order)) {
      const r = g.items.filter((i) => i.key !== 'canvass' && i.key !== 'pipeline').map((i) => rank(i.href))
      expect(r).toEqual([...r].sort((a, b) => a - b))
    }
    expect(menuGroups(n, profile.nav.order).find((g) => g.id === 'run')!.items[0].label).toBe(n.sections.find((s) => s.id === 'jobs')!.label)
  })

  it('field roles get no money admin and no production rows; loading shows nothing gated', () => {
    for (const c of [setter, crew]) {
      for (const bad of ['/billing', '/admin/payroll', '/admin/job-profit-tracker', '/pricebook', '/ops', '/ops/schedule', '/reports']) expect(rows(c)).not.toContain(bad)
    }
    expect(rows(ctx({ permsReady: false, permissionNames: new Set(['jobs:view', 'money:record']) }))).toEqual(['/today', '/dashboard'])
  })

  it('switched-off features stay out', () => {
    expect(rows({ ...owner, features: { canvassing: false, incentives: false, projectTools: false } })).not.toEqual(expect.arrayContaining(['/canvass']))
    const r = rows({ ...owner, features: { canvassing: false, incentives: false, projectTools: false } })
    for (const off of ['/canvass', '/sisu', '/ops/developments', '/proposals']) expect(r).not.toContain(off)
  })

  it('lights one row: the longest match, and Pipeline for its Leads / Opportunities pages', () => {
    const n = visibleNav(owner)
    const g = menuGroups(n)
    expect(activeMenuHref('/ops/schedule', n, g)).toBe('/ops/schedule')
    expect(activeMenuHref('/ops/jobs/abc', n, g)).toBe('/ops')
    expect(activeMenuHref('/opportunities/1', n, g)).toBe('/leads')
    expect(activeMenuHref('/admin/payroll/periods', n, g)).toBe('/admin/payroll')
    expect(activeMenuHref('/nowhere', n, g)).toBeNull()
  })

  it('phone bar: Today / Pipeline / Jobs / Schedule, filled by role; a profile with its own tabs keeps them', () => {
    expect(bar(owner)).toEqual(['Today', 'Pipeline', 'Jobs', 'Schedule'])
    expect(bar(closer)).toEqual(['Today', 'Pipeline', 'Customers', 'Money'])
    expect(bar(setter)).toEqual(['Today', 'Pipeline', 'Canvass'])
    expect(bar(crew)).toEqual(['Today'])
    expect(bar(owner, ['today', 'customers', 'jobs'])).toEqual(['Today', 'Customers', 'Jobs', 'Pipeline'])
  })

  it('Team (who’s where) shows under Operations only when the server says this person may see it (owners / office, setting on)', () => {
    expect(rows(owner)).not.toContain('/team')
    const withTeam = ctx({ ...owner, flags: { ...owner.flags, teamStatus: true } })
    const run = menuGroups(visibleNav(withTeam)).find((g) => g.id === 'run')!
    expect(run.items.map((i) => i.label)).toContain('Team')
    // Field roles never get the flag (canViewTeamStatus: no job board, field-role deny), so their menu has no Team row.
    expect(rows(setter)).not.toContain('/team')
    expect(rows(crew)).not.toContain('/team')
  })
})
