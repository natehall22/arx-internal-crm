import { emptyFor, quickCreateFor, shortcutsFor, startFor, withStarts } from '@/lib/home-actions'
import { todayTile } from '@/lib/today-cards'
import { runningByDay } from '@/lib/dashboard-cards-server'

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

  it('runs the month day by day through today, and draws nothing for an empty month', () => {
    expect(runningByDay([{ group: '2026-12-02', value: 100 }, { group: '2026-12-03', value: 50 }], '2026-12-04')).toEqual([0, 100, 150, 150])
    expect(runningByDay([], '2026-12-04')).toBeUndefined()
  })
})
