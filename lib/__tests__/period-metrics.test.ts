/** @jest-environment node */
import { countContacts, fetchPeriodMetricRows, summarizePeriodRows } from '@/lib/reporting/period-metrics'

function fakeAdmin(tables: Record<string, Array<Record<string, unknown>>>) {
  const seen: string[] = []
  const admin = {
    from(view: string) {
      const q: any = {
        select: () => q,
        eq: (col: string, val: unknown) => { if (col === 'org_id') seen.push(`${view}:${String(val)}`); return q },
        gte: () => q, lt: () => q, order: () => q, is: () => q,
        maybeSingle: async () => ({ data: (tables[view] ?? [])[0] ?? null, error: null }),
        range: async (from: number) => ({ data: from === 0 ? tables[view] ?? [] : [], error: null }),
      }
      return q
    },
  }
  return { admin: admin as never, seen }
}

describe('period metrics from the reporting views', () => {
  it('fences every view to the org and counts one sale / one sit per opportunity', async () => {
    const { admin, seen } = fakeAdmin({
      orgs: [{ settings: {} }],
      // two pinned field knocks on two pins, one with no coordinates (not a door), one bulk import (not a door)
      canvass_knocks: [
        { id: 'k1', user_id: 'u1', lead_id: 'L1', created_at: '2026-10-19T14:00:00Z', source: 'canvass', disposition: 'not_home', leads: { lat: 35.1, lng: -80.1 } },
        { id: 'k2', user_id: 'u1', lead_id: 'L2', created_at: '2026-10-19T14:05:00Z', source: 'canvass', disposition: 'talked', leads: { lat: 35.2, lng: -80.2 } },
        { id: 'k3', user_id: 'u1', lead_id: 'L3', created_at: '2026-10-19T14:10:00Z', source: 'canvass', disposition: 'talked', leads: { lat: null, lng: null } },
        { id: 'k4', user_id: 'u1', lead_id: 'L4', created_at: '2026-10-19T14:15:00Z', source: 'csv_import', disposition: null, leads: { lat: 35.3, lng: -80.3 } },
      ],
      rpt_inspection_sets: [{ setter_user_id: 's1', closer_user_id: 'c1' }],
      rpt_sits: [
        { opportunity_id: 'o1', setter_user_id: 's1', closer_user_id: 'c1' },
        { opportunity_id: 'o1', setter_user_id: 's1', closer_user_id: 'c1' },
      ],
      // a split cash/finance deal: two signed agreements on one opportunity
      rpt_sales: [
        { opportunity_id: 'o9', contract_id: 'k1', setter_user_id: 's1', closer_user_id: 'c1' },
        { opportunity_id: 'o9', contract_id: 'k2', setter_user_id: 's1', closer_user_id: 'c1' },
        { opportunity_id: null, contract_id: 'k3', setter_user_id: null, closer_user_id: 'c2' },
      ],
      rpt_appointments: [{ closer_user_id: 'c1' }, { closer_user_id: null }],
    })
    const rows = await fetchPeriodMetricRows(admin, { orgId: 'org-1', startIso: '2026-10-18T04:00:00Z', endIso: '2026-10-25T04:00:00Z' })
    expect(new Set(seen.map((s) => s.split(':')[1]))).toEqual(new Set(['org-1']))
    expect(seen).toHaveLength(6) // canvass_knocks + 4 views + the test-account lookup (orgs is read by id)
    expect(rows.doors).toHaveLength(2)
    expect(rows.sits).toHaveLength(1)
    expect(rows.sales.map((s) => s.opportunity_id).sort()).toEqual(['k3', 'o9'])
    expect(rows.calendar.map((r) => r.closer_user_id)).toEqual(['c1'])
    expect(countContacts(rows.doors, new Set(['talked']))).toBe(1)
  })
  it('`only` reads that one view (a trend line never pages the doors)', async () => {
    const { admin, seen } = fakeAdmin({ orgs: [{ settings: {} }], rpt_sits: [{ opportunity_id: 'o1', closer_user_id: 'c1' }] })
    const rows = await fetchPeriodMetricRows(admin, { orgId: 'org-1', startIso: '2026-10-18T04:00:00Z', endIso: '2026-10-25T04:00:00Z', only: ['sits'] })
    expect(seen.map((s) => s.split(':')[0]).filter((v) => v.startsWith('rpt_') || v === 'canvass_knocks')).toEqual(['rpt_sits'])
    expect(rows.sits).toHaveLength(1)
    expect(rows.doors).toEqual([])
  })
})

describe('summarizePeriodRows', () => {
  const at = '2026-10-20T15:00:00.000Z'
  const rows = {
    doors: [{ user_id: 'u1', disposition: 'talked', at }, { user_id: 'u1', disposition: 'not_home', at }, { user_id: 'u2', disposition: 'talked', at }, { user_id: null, disposition: null, at }],
    sets: [{ setter_user_id: 'u1', closer_user_id: 'c1', at }, { setter_user_id: 'u2', closer_user_id: 'c1', at }],
    sits: [{ opportunity_id: 'o1', setter_user_id: 'u1', closer_user_id: 'c1', at }],
    sales: [{ opportunity_id: 'o1', setter_user_id: 'u1', closer_user_id: 'c1', at }, { opportunity_id: 'o2', setter_user_id: 'u2', closer_user_id: 'c1', at }],
    calendar: [{ closer_user_id: 'c1', at }, { closer_user_id: 'c1', at }],
  }
  const opts = { setterLane: false, contactDispositionIdSet: new Set(['talked']) }
  it('totals one person: setter lane vs closer lane, sale credited to setter AND closer once', () => {
    expect(summarizePeriodRows(rows, new Set(['u1']), { ...opts, setterLane: true })).toEqual({ doors: 2, contacts: 1, inspectionsSet: 1, inspectionsReceived: 0, sits: 1, sales: 1, softWashSales: 0, calendar: 0 })
    expect(summarizePeriodRows(rows, new Set(['c1']), opts)).toEqual({ doors: 0, contacts: 0, inspectionsSet: 0, inspectionsReceived: 2, sits: 1, sales: 2, softWashSales: 0, calendar: 2 })
    // a closer's sits are NOT counted in the setter lane
    expect(summarizePeriodRows(rows, new Set(['c1']), { ...opts, setterLane: true }).sits).toBe(0)
  })
  it('null scope = whole org (rows with no credited person still count)', () => {
    expect(summarizePeriodRows(rows, null, opts)).toMatchObject({ doors: 4, sales: 2, sits: 1, calendar: 2 })
  })
})
