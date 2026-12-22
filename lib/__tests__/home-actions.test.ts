/** @jest-environment node */
const navSpy = jest.fn()
jest.mock('@/lib/nav-context', () => {
  const real = jest.requireActual('@/lib/nav-context')
  return { navContextFor: (input: unknown) => { navSpy(input); return real.navContextFor(input) } }
})
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { loadHomeActions } from '@/lib/home-server'
import { resolveOrgProfile } from '@/lib/org-profile'
import { emptyFor, quickCreateFor, shortcutsFor, startFor, weeklySeries, withStarts } from '@/lib/home-actions'
import { todayTile } from '@/lib/today-cards'

const base = { pages: ['/leads', '/proposals'], quoteWord: 'Quote', visitWord: 'Visit', visitEdit: false, tasks: false }

describe('home screens top', () => {
  it('offers only what the person may create', () => {
    const none = quickCreateFor({ ...base, fullAccess: false, permissionNames: new Set() })
    expect(none).toEqual({ leadHref: null, quote: null, visitLabel: null, task: false })
    const lead = quickCreateFor({ ...base, fullAccess: false, permissionNames: new Set(['leads:create']) })
    expect(lead.leadHref).toBe('/leads/new')
    expect(lead.quote).toBeNull()
    // Full access still needs the page in their menu (quotes switched off = no quote item).
    expect(quickCreateFor({ ...base, pages: [], fullAccess: true, permissionNames: new Set() }).quote).toBeNull()
  })

  it('draws shortcuts only for menu rows, and a count only above zero', () => {
    const items = [{ key: 'schedule', href: '/ops/schedule', label: 'Schedule' }, { key: 'customers', href: '/customers', label: 'Customers' }]
    const out = shortcutsFor('owner', items, { schedule: { count: 0, text: 'today' }, invoices: { count: 4, text: 'unpaid' } })
    expect(out.map((s) => [s.key, s.count])).toEqual([['schedule', null], ['customers', null]])
  })

  it('says words instead of $0, never over a failed read or a fall from a real number', () => {
    expect(emptyFor('revenue-month', 0, 0)?.text).toBeTruthy()
    expect(emptyFor('revenue-month', null, 0)).toBeUndefined()
    expect(emptyFor('revenue-month', 0, 500)).toBeUndefined()
    const failed = todayTile({ kind: 'tile', key: 'revenue-month', label: 'Revenue', display: 'money', value: null, goal: null }, { marginTarget: null })
    expect(failed?.empty).toBeUndefined()
    expect(failed?.value).toBeNull()
  })

  it('an empty tile links only to a flow Quick create offers', () => {
    const empty: { text: string; start?: 'lead' | 'quote' | 'visit'; cta?: string } | undefined = emptyFor('open-pipeline', 0, undefined)
    expect(startFor(empty, { leadHref: null, quote: null, visitLabel: null, task: false })).toBeUndefined()
    const [t] = withStarts([{ href: '/proposals', empty }], { leadHref: null, quote: { href: '/proposals/builder', label: 'New quote' }, visitLabel: null, task: false })
    expect(t.href).toBe('/proposals/builder')
    expect(t.empty?.cta).toBe('New quote ›')
  })

  it('a failed earlier-period read keeps the number, never the empty words', () => {
    expect(emptyFor('revenue-month', 0, null)).toBeUndefined()
  })

  it('draws eight real weeks, and no line under three points', () => {
    const today = '2026-12-22'
    expect(weeklySeries([{ day: '2026-12-22', value: 5 }, { day: '2026-12-16', value: 1 }, { day: '2026-12-15', value: 2 }, { day: '2026-12-03', value: 4 }], today)).toEqual([4, 2, 6])
    expect(weeklySeries([{ day: '2026-12-22', value: 5 }, { day: '2026-12-15', value: 2 }], today)).toBeUndefined()
    expect(weeklySeries([], today)).toBeUndefined()
    expect(weeklySeries([{ day: '2026-09-01', value: 9 }], today)).toBeUndefined()
  })
})

describe('the menu rules get the custom role names (as Nav does)', () => {
  it('returns the role names with the permissions, so an Inside Sales custom role is read the same way', async () => {
    const q = (data: unknown) => { const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data, error: null }), then: (r: (v: unknown) => void) => r({ data: Array.isArray(data) ? data : [], error: null }) }; return c }
    const admin = { from: (t: string) => (t === 'custom_roles' ? q({ name: 'inside_sales_rep', display_name: 'Inside Sales Rep' }) : q([])) }
    const perms = await resolveEffectivePermissionNames(admin as never, 'u1', { role: 'sales_rep', custom_role_id: 'r1' })
    expect(perms).toMatchObject({ customRoleName: 'inside_sales_rep', customRoleDisplayName: 'Inside Sales Rep' })
    await loadHomeActions(admin as never, { userId: 'u1', profile: { id: 'u1', org_id: 'o1', role: 'sales_rep' } as never, perms, orgProfile: resolveOrgProfile({ profile: { id: 'roofing' } }) })
    expect(navSpy).toHaveBeenCalledWith(expect.objectContaining({ customRoleName: 'inside_sales_rep', customRoleDisplayName: 'Inside Sales Rep' }))
  })
})
