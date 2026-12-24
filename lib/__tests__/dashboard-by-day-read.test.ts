/** @jest-environment node */
// Billed / collected month cards: ONE rpt_revenue read gives the month, the same days last month and the weekly line.
import { dashboardCardByKey } from '@/lib/dashboard-cards'
import { dayReadKey, loadDashboardCardData, type DashboardViewerInfo } from '@/lib/dashboard-cards-server'
import { resolveOrgProfile } from '@/lib/org-profile'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const ORG = 'o1'
const row = (id: string, event_date: string, billed: number, collected: number, org_id = ORG) => ({ revenue_id: id, org_id, event_date, billed, collected })

test('same numbers as the separate reads, from one read', async () => {
  const db = createFakeDb({
    rpt_revenue: [
      row('a', '2026-12-01', 100.1, 10), row('b', '2026-12-23', 200.2, 20), row('c', '2026-12-31', 5, 0), // later this month still counts
      row('d', '2026-11-01', 40, 4), row('e', '2026-11-23', 50, 5), row('f', '2026-11-24', 999, 99), // after the same days: not in "previous"
      row('g', '2026-11-10', 30.3, 3), row('x', '2026-12-05', 7777, 7777, 'other'),
    ],
    orgs: [{ id: ORG, timezone: 'America/New_York' }],
  })
  let reads = 0
  const client = db.client as unknown as { from: (t: string) => unknown }
  const from = client.from.bind(client)
  client.from = (t: string) => { if (t === 'rpt_revenue') reads += 1; return from(t) }
  const viewer: DashboardViewerInfo = { userId: 'u1', audiences: new Set(['owner'] as const), financials: true, books: true, ledSubIds: null }
  const features = resolveOrgProfile({ profile: { id: 'roofing', version: 6 } }).features
  const cards = ['revenue-month', 'collected-month'].map((k) => ({ card: dashboardCardByKey(k)!, goal: null }))
  const perms = { fullAccess: true, permissionNames: new Set<string>() }
  const out = await loadDashboardCardData(db.client as never, { profile: { id: 'u1', org_id: ORG, role: 'admin' } as never, viewer, cards, features, now: new Date('2026-12-23T17:00:00Z'), compare: true, timeZone: 'America/New_York', perms })
  expect(out).toEqual([
    expect.objectContaining({ key: 'revenue-month', value: 305.3, previous: 120.3, vs: 'vs Nov 1–23' }),
    expect.objectContaining({ key: 'collected-month', value: 30, previous: 12 }),
  ])
  expect(reads).toBe(1)
})

test('a read is never shared across money access or across whose rows are read', () => {
  const spec = { dataset: 'revenue' as const, filters: [] }
  const ctx = { finance: true, scope: 'own' as const, scopedUserIds: ['u1', 'u2'] }
  const key = dayReadKey(spec, ctx)
  expect(dayReadKey(spec, { ...ctx, scopedUserIds: ['u2', 'u1'] })).toBe(key)
  expect(dayReadKey(spec, { ...ctx, finance: false })).not.toBe(key)
  expect(dayReadKey(spec, { ...ctx, scopedUserIds: ['u3'] })).not.toBe(key)
  expect(dayReadKey(spec, { ...ctx, scopedUserIds: null })).not.toBe(key)
})
