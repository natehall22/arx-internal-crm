import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  fetchEffectiveSitOpportunitiesInPeriod,
  fetchFirstQualifyingSitOpportunitiesByIds,
  countSitsByOwner,
  countSitsBySetter,
  countSitsScoped,
  pickFirstQualifyingInspection,
  type EffectiveSitOpportunity,
  type OpportunityRowForSitMetrics,
} from '@/lib/dashboard-sit-metrics'

const sitOutcomeIdSet = new Set(['failed_credit', 'no_problems_found', 'moving_to_close'])
const nonSitOutcomeOpp: OpportunityRowForSitMetrics = { id: 'opp-x', lead_id: 'lead-x' }

const sampleSits: EffectiveSitOpportunity[] = [
  {
    id: 'opp-1',
    lead_id: 'lead-1',
    setter_user_id: 'setter-a',
    owner_user_id: 'closer-a',
    inspection_outcome: 'moving_to_close',
    inspection_outcome_at: '2026-05-29T20:03:06.798Z',
  },
  {
    id: 'opp-2',
    lead_id: 'lead-2',
    setter_user_id: 'setter-a',
    owner_user_id: 'closer-a',
    inspection_outcome: 'insurance_follow_up',
    inspection_outcome_at: '2026-05-26T19:48:47.691Z',
  },
  {
    id: 'opp-3',
    lead_id: 'lead-3',
    setter_user_id: 'setter-b',
    owner_user_id: 'closer-a',
    inspection_outcome: 'insurance_follow_up',
    inspection_outcome_at: '2026-05-28T12:00:00.000Z',
  },
]

describe('dashboard-sit-metrics attribution', () => {
  it('counts sits per setter', () => {
    const counts = countSitsBySetter(sampleSits, ['setter-a', 'setter-b', 'closer-a'])
    expect(counts.get('setter-a')).toBe(2)
    expect(counts.get('setter-b')).toBe(1)
    expect(counts.get('closer-a')).toBeUndefined()
  })

  it('counts sits per closer owner', () => {
    const counts = countSitsByOwner(sampleSits, ['closer-a', 'setter-a'])
    expect(counts.get('closer-a')).toBe(3)
  })

  it('counts scoped personal sits for setter lane', () => {
    expect(countSitsScoped(sampleSits, ['setter-a'], true)).toBe(2)
    expect(countSitsScoped(sampleSits, ['closer-a'], false)).toBe(3)
    expect(countSitsScoped(sampleSits, [], true)).toBe(3)
  })
})

describe('pickFirstQualifyingInspection', () => {
  it('uses the first sit, ignoring a later re-attempt at the same opportunity (Jeremy Laws)', () => {
    const opp: OpportunityRowForSitMetrics = { id: 'opp-jeremy', lead_id: 'lead-jeremy' }
    const statusRows = [
      { opportunity_id: 'opp-jeremy', lead_id: 'lead-jeremy', outcome: 'failed_credit', created_at: '2026-07-08T23:30:02.978Z' },
      { opportunity_id: 'opp-jeremy', lead_id: 'lead-jeremy', outcome: 'failed_credit', created_at: '2026-07-01T12:46:12.778Z' },
    ]
    expect(pickFirstQualifyingInspection(opp, statusRows, sitOutcomeIdSet)).toEqual({
      outcome: 'failed_credit',
      outcome_at: '2026-07-01T12:46:12.778Z',
    })
  })

  it('skips a not_home/rescheduled first attempt and uses the first outcome that actually counts as a sit', () => {
    const opp: OpportunityRowForSitMetrics = { id: 'opp-reset', lead_id: 'lead-reset' }
    const statusRows = [
      { opportunity_id: 'opp-reset', lead_id: 'lead-reset', outcome: 'no_problems_found', created_at: '2026-07-08T20:00:00.000Z' },
      { opportunity_id: 'opp-reset', lead_id: 'lead-reset', outcome: 'rescheduled', created_at: '2026-07-03T18:00:00.000Z' },
      { opportunity_id: 'opp-reset', lead_id: 'lead-reset', outcome: 'not_home', created_at: '2026-07-01T15:00:00.000Z' },
    ]
    expect(pickFirstQualifyingInspection(opp, statusRows, sitOutcomeIdSet)).toEqual({
      outcome: 'no_problems_found',
      outcome_at: '2026-07-08T20:00:00.000Z',
    })
  })

  it('returns null when no candidate outcome counts as a sit', () => {
    const statusRows = [
      { opportunity_id: 'opp-x', lead_id: 'lead-x', outcome: 'not_home', created_at: '2026-07-01T15:00:00.000Z' },
    ]
    expect(pickFirstQualifyingInspection(nonSitOutcomeOpp, statusRows, sitOutcomeIdSet)).toBeNull()
  })

  it('ignores a status row tied to a different opportunity on the same re-knocked lead', () => {
    const currentOpp: OpportunityRowForSitMetrics = { id: 'opp-new', lead_id: 'lead-shared' }
    const statusRows = [
      // Belongs to an older, unrelated opportunity on the same lead (lead re-knocked later).
      { opportunity_id: 'opp-old', lead_id: 'lead-shared', outcome: 'no_problems_found', created_at: '2025-01-01T12:00:00.000Z' },
      // This opportunity's own, more recent sit.
      { opportunity_id: 'opp-new', lead_id: 'lead-shared', outcome: 'moving_to_close', created_at: '2026-07-08T20:00:00.000Z' },
    ]
    expect(pickFirstQualifyingInspection(currentOpp, statusRows, sitOutcomeIdSet)).toEqual({
      outcome: 'moving_to_close',
      outcome_at: '2026-07-08T20:00:00.000Z',
    })
  })

  it('does not let an orphaned status row match a lead with more than one opportunity in the batch (no double-pay)', () => {
    // Same shared lead, but this time there's no non-orphaned row disambiguating
    // which opportunity the legacy row belongs to — without the ambiguousLeadIds
    // guard, both opp-old and opp-new would independently claim this one row.
    const oppOld: OpportunityRowForSitMetrics = { id: 'opp-old', lead_id: 'lead-shared' }
    const oppNew: OpportunityRowForSitMetrics = { id: 'opp-new', lead_id: 'lead-shared' }
    const statusRows = [
      { opportunity_id: null, lead_id: 'lead-shared', outcome: 'moving_to_close', created_at: '2026-07-01T12:00:00.000Z' },
    ]
    const ambiguousLeadIds = new Set(['lead-shared'])

    expect(pickFirstQualifyingInspection(oppOld, statusRows, sitOutcomeIdSet, ambiguousLeadIds)).toBeNull()
    expect(pickFirstQualifyingInspection(oppNew, statusRows, sitOutcomeIdSet, ambiguousLeadIds)).toBeNull()
  })

  it('still falls back to a legacy status row that has a lead_id but no opportunity_id', () => {
    const opp: OpportunityRowForSitMetrics = { id: 'opp-legacy', lead_id: 'lead-legacy' }
    const statusRows = [
      { opportunity_id: null, lead_id: 'lead-legacy', outcome: 'said_no', created_at: '2026-07-02T10:00:00.000Z' },
    ]
    expect(pickFirstQualifyingInspection(opp, statusRows, new Set(['said_no']))).toEqual({
      outcome: 'said_no',
      outcome_at: '2026-07-02T10:00:00.000Z',
    })
  })

  it('skips a candidate with an unparseable created_at instead of letting it corrupt the sort', () => {
    const opp: OpportunityRowForSitMetrics = { id: 'opp-bad-ts', lead_id: 'lead-bad-ts' }
    const statusRows = [
      { opportunity_id: 'opp-bad-ts', lead_id: 'lead-bad-ts', outcome: 'no_problems_found', created_at: 'not-a-date' },
      { opportunity_id: 'opp-bad-ts', lead_id: 'lead-bad-ts', outcome: 'no_problems_found', created_at: '2026-07-05T09:00:00.000Z' },
    ]
    expect(pickFirstQualifyingInspection(opp, statusRows, sitOutcomeIdSet)).toEqual({
      outcome: 'no_problems_found',
      outcome_at: '2026-07-05T09:00:00.000Z',
    })
  })

  it('falls back to the opportunity columns when there are no status-update rows', () => {
    const opp: OpportunityRowForSitMetrics = {
      id: 'opp-james',
      lead_id: 'lead-james',
      inspection_outcome: 'no_problems_found',
      inspection_outcome_at: '2026-07-08T23:30:57.382Z',
    }
    expect(pickFirstQualifyingInspection(opp, [], sitOutcomeIdSet)).toEqual({
      outcome: 'no_problems_found',
      outcome_at: '2026-07-08T23:30:57.382Z',
    })
  })
})

describe('900 leads in a period: no read carries an id list the address cannot hold', () => {
  const pad = (v: number) => String(v).padStart(4, '0')
  const at = '2026-05-10T15:00:00.000Z'
  // Ids run in another order than the reads find them, so an answer left in chunk order would show.
  const n = (i: number) => pad((i * 7) % 900)
  const every = Array.from({ length: 900 }, (_, i) => i)
  /** Each lead has an old and a new deal. One lead in three was answered on its OLD deal (two rows at the same instant), the rest on the lead alone. */
  const run = async <T,>(read: (client: never) => Promise<T>) => {
    const db = createFakeDb({
      orgs: [{ id: 'o', settings: {} }],
      close_appointments: [],
      opportunities: every.flatMap((i) => [
        { org_id: 'o', id: `a${n(i)}`, lead_id: `L${n(i)}`, setter_user_id: 's', owner_user_id: 'c', created_at: '2026-01-01T00:00:00.000Z' },
        { org_id: 'o', id: `b${n(i)}`, lead_id: `L${n(i)}`, setter_user_id: 's', owner_user_id: 'c', created_at: '2026-04-01T00:00:00.000Z' },
      ]),
      inspection_status_updates: every.flatMap((i): Record<string, unknown>[] => i % 3 === 0
        ? [{ org_id: 'o', id: `u${n(i)}a`, opportunity_id: `a${n(i)}`, lead_id: `L${n(i)}`, outcome: 'failed_credit', created_at: at }, { org_id: 'o', id: `u${n(i)}b`, opportunity_id: `a${n(i)}`, lead_id: `L${n(i)}`, outcome: 'not_home', created_at: at }]
        : [{ org_id: 'o', id: `u${n(i)}a`, opportunity_id: null, lead_id: `L${n(i)}`, outcome: 'failed_credit', created_at: at }]),
    })
    const lists: number[] = []
    const real = db.client as unknown as { from: (t: string) => Record<string, unknown> }
    const watch = (q: Record<string, unknown>): unknown => new Proxy(q, { get: (t, k) => {
      const v = t[k as string]
      if (typeof v !== 'function') return v
      return (...args: unknown[]) => {
        if (k === 'in') lists.push((args[1] as unknown[]).length)
        if (k === 'or') lists.push(String(args[0]).split(',').length)
        const out = (v as (...a: unknown[]) => unknown).apply(t, args)
        return out === t ? watch(t) : out
      }
    } })
    const out = await read({ from: (t: string) => watch(real.from(t)) } as never)
    expect(lists.length).toBeGreaterThan(4)
    expect(Math.max(...lists)).toBeLessThanOrEqual(200)
    return out
  }
  const period = { orgId: 'o', startIso: '2026-05-01T04:00:00.000Z', endIso: '2026-06-01T04:00:00.000Z', sitOutcomeIdSet }
  const old = every.filter((i) => i % 3 === 0).map((i) => `a${n(i)}`).sort()

  it('dashboards: one deal a lead, the answered one, else the newest; in id order', async () => {
    const rows = await run((c) => fetchEffectiveSitOpportunitiesInPeriod(c, period))
    expect(rows.map((r) => r.id)).toEqual([...old, ...every.filter((i) => i % 3 !== 0).map((i) => `b${n(i)}`).sort()])
  })
  it('payroll: the deal that was answered, never a guess between two deals of one lead', async () => {
    const rows = await run((c) => fetchEffectiveSitOpportunitiesInPeriod(c, { ...period, eligibilityMode: 'first_qualifying' }))
    expect(rows.map((r) => r.id)).toEqual(old)
    expect(new Set(rows.map((r) => r.inspection_outcome_at))).toEqual(new Set([at]))
  })
  it('payroll: the look-back over a known list of deals', async () => {
    const rows = await run((c) => fetchFirstQualifyingSitOpportunitiesByIds(c, { orgId: 'o', opportunityIds: every.flatMap((i) => [`a${n(i)}`, `b${n(i)}`]), sitOutcomeIdSet }))
    expect(rows.map((r) => r.id)).toEqual(old)
  })
})
