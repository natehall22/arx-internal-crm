import { approvedChangeCents, buildProgress, crewStatus, crewsThisWeek, invoiceStatus, jobNeeds, overviewTiles, phaseState, purchaseOrderStatus, OVERVIEW_TILES } from '@/lib/job-overview'
import { crewLastDay } from '@/lib/job-trades'

const all = Object.fromEntries(OVERVIEW_TILES.map((k) => [k, true]))

describe('job overview', () => {
  it('orders tiles by trade and keeps only those the viewer has', () => {
    expect(overviewTiles('roofing', all)[0]).toBe('purchaseOrders')
    expect(overviewTiles('lawn_landscape', all)[0]).toBe('crews')
    for (const p of ['roofing', 'lawn_landscape', 'exterior_cleaning', 'service_trades', 'home_builder', 'unknown']) expect([...overviewTiles(p, all)].sort()).toEqual([...OVERVIEW_TILES].sort())
    expect(overviewTiles('roofing', { ...all, invoices: false, costs: false })).not.toContain('invoices')
  })
  it('says one short thing per record', () => {
    expect(purchaseOrderStatus([{ status: 'sent' }, { status: 'received' }, { status: 'cancelled' }])).toEqual({ count: 2, status: '1 waiting on delivery' })
    expect(purchaseOrderStatus([])).toEqual({ count: 0, status: 'None yet' })
    expect(crewStatus([{ status: 'scheduled', scheduled_date: null }], (d) => d)).toEqual({ count: 1, status: '1 not scheduled' })
    expect(crewStatus([{ status: 'completed', scheduled_date: '2026-10-01' }], (d) => d).status).toBe('Done')
    expect(invoiceStatus([{ id: 'a', status: 'sent' }, { id: 'b', status: 'void' }], { a: 100 })).toEqual({ count: 1, status: '1 unpaid' })
  })
  it('approved changes are signed ones only, and unknown rather than guessed', () => {
    expect(approvedChangeCents([{ status: 'completed', original_amount: 100, updated_total: 150.5 }, { status: 'sent', original_amount: 1, updated_total: 9 }])).toBe(5050)
    expect(approvedChangeCents([{ status: 'completed', original_amount: null, updated_total: 150 }])).toBeNull()
  })
  it('phases: progress is phases marked done, never a guess', () => {
    const s = [
      { key: 'a', name: 'A', start: '2026-10-01', end: '2026-10-02', doneAt: '2026-10-02' },
      { key: 'b', name: 'B', start: '2026-10-03', end: '2026-10-04' },
    ]
    expect(buildProgress(s)).toMatchObject({ done: 1, total: 2, percent: 50, current: s[1], plannedEnd: '2026-10-04' })
    expect(buildProgress([])).toBeNull()
    expect(phaseState(s[1], '2026-10-10')).toBe('late')
    expect(phaseState(s[1], '2026-10-01')).toBe('next')
  })
  it('crews this week run Monday to Sunday', () => {
    const t = (name: string, scheduled_date: string) => ({ status: 'scheduled', scheduled_date, install_days: 1, name })
    expect(crewsThisWeek([t('Mon', '2026-10-19'), t('Sun', '2026-10-25'), t('Next', '2026-10-26')], '2026-10-22', crewLastDay)).toEqual(['Mon', 'Sun'])
  })
  it('lists what needs somebody, and nothing when nothing does', () => {
    const quiet = { attention: [], todayYmd: '2026-10-25', orders: null, changeOrders: [], invoicesOverdue: 0, permitWaiting: false, materialsLabel: '' }
    expect(jobNeeds(quiet)).toEqual([])
    expect(jobNeeds({ ...quiet, orders: [{ status: 'sent', date: '2026-10-01', dateKind: 'delivery' }], invoicesOverdue: 2 }).map((n) => n.key)).toEqual(['po-late', 'overdue'])
  })
})
