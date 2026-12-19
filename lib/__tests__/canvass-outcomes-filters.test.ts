import { inspectionOutcomeDisplayLabel, REMOVED_OUTCOME_LABEL } from '@/lib/inspection-outcomes'
import { loadCanvassLeadOutcomes } from '@/lib/canvass-lead-outcome'
import { matchesCanvassTimeFilter, parseCanvassTimeFilter } from '@/lib/canvass-pin-filter'

describe('inspectionOutcomeDisplayLabel', () => {
  const rows = [{ id: 'outcome_1', label: 'Wants a Quote', description: '', active: true, converts_to_opportunity: false, sort_order: 0 }] as any
  it('uses the company row, the profile wording, or a default', () => {
    expect(inspectionOutcomeDisplayLabel(rows, 'outcome_1')).toBe('Wants a Quote')
    expect(inspectionOutcomeDisplayLabel(rows, 'outcome_1', 'Visit booked')).toBe('Wants a Quote')
    expect(inspectionOutcomeDisplayLabel(rows, 'sale', 'Visit booked')).toBe('Visit booked')
    expect(inspectionOutcomeDisplayLabel(null, 'sale')).toBe('Sale')
  })
  it('never shows a raw id', () => {
    expect(inspectionOutcomeDisplayLabel(rows, 'outcome_1774467567968')).toBe(REMOVED_OUTCOME_LABEL)
    expect(inspectionOutcomeDisplayLabel(rows, null)).toBeNull()
  })
})

describe('matchesCanvassTimeFilter', () => {
  const now = Date.parse('2026-12-19T12:00:00Z')
  it('keeps recent pins and drops older ones', () => {
    expect(matchesCanvassTimeFilter({ t: '2026-12-15T00:00:00Z' }, '7d', now)).toBe(true)
    expect(matchesCanvassTimeFilter({ t: '2026-12-01T00:00:00Z' }, '7d', now)).toBe(false)
    expect(matchesCanvassTimeFilter({ created_at: '2026-10-25T00:00:00Z' }, '90d', now)).toBe(true)
    expect(matchesCanvassTimeFilter({ t: '2020-01-01T00:00:00Z' }, 'all', now)).toBe(true)
  })
  it('keeps a pin with no readable time and ignores a bad saved value', () => {
    expect(matchesCanvassTimeFilter({}, '7d', now)).toBe(true)
    expect(parseCanvassTimeFilter('bogus')).toBe('all')
    expect(parseCanvassTimeFilter('30d')).toBe('30d')
  })
})

function fakeAdmin(tables: Record<string, any[]>) {
  const calls: Array<{ table: string; orgEq?: string }> = []
  const chain = (table: string) => {
    const call: { table: string; orgEq?: string } = { table }
    calls.push(call)
    const q: any = {
      select: () => q, in: () => q, not: () => q, order: () => q, limit: () => q,
      eq: (col: string, v: string) => { if (col === 'org_id') call.orgEq = v; return q },
      then: (res: any) => res({ data: tables[table] ?? [], error: null }),
    }
    return q
  }
  return { admin: { from: chain } as any, calls }
}

describe('loadCanvassLeadOutcomes', () => {
  it('labels the newest inspection and close outcome, org-scoped, no raw ids', async () => {
    const { admin, calls } = fakeAdmin({
      inspection_status_updates: [
        { lead_id: 'L1', outcome: 'outcome_999', created_at: '2026-12-10T00:00:00Z', closer: { full_name: 'Sam' } },
        { lead_id: 'L1', outcome: 'sale', created_at: '2026-12-01T00:00:00Z', closer: { full_name: 'Old' } },
      ],
      opportunities: [{ id: 'O1', lead_id: 'L1' }],
      close_appointments: [{ opportunity_id: 'O1', outcome: 'sold', outcome_submitted_at: '2026-12-12T00:00:00Z' }],
    })
    const m = await loadCanvassLeadOutcomes(admin, 'org-1', ['L1'], null)
    const r = m.get('L1')!
    expect(r.inspection_outcome_label).toBe(REMOVED_OUTCOME_LABEL)
    expect(r.inspection_outcome_by).toBe('Sam')
    expect(r.close_outcome_label).toBe('Sold')
    expect(calls.every((c) => c.orgEq === 'org-1')).toBe(true)
  })
  it('merges the opportunity own outcome with status updates by the one rule (newest wins)', async () => {
    const { admin } = fakeAdmin({
      inspection_status_updates: [{ lead_id: 'L1', opportunity_id: 'O1', outcome: 'sale', created_at: '2026-12-01T00:00:00Z', closer: { full_name: 'Old' } }],
      opportunities: [{ id: 'O1', lead_id: 'L1', inspection_outcome: 'said_no', inspection_outcome_at: '2026-12-05T00:00:00Z', updated_at: '2026-12-06T00:00:00Z' }],
    })
    const r = (await loadCanvassLeadOutcomes(admin, 'org-1', ['L1'], null, {}, 'America/New_York')).get('L1')!
    expect(r.inspection_outcome_label).toBe('Said No')
    expect(r.inspection_outcome_at).toBe('2026-12-05T00:00:00Z')
    expect(r.outcome_time_zone).toBe('America/New_York')
  })
  it('an opportunity-only outcome shows with no status update at all', async () => {
    const { admin } = fakeAdmin({
      opportunities: [{ id: 'O1', lead_id: 'L1', inspection_outcome: 'sale', inspection_outcome_at: '2026-12-05T00:00:00Z' }],
    })
    expect((await loadCanvassLeadOutcomes(admin, 'o', ['L1'], null)).get('L1')?.inspection_outcome_label).toBe('Sale')
  })
  it('returns nothing for no leads and never throws', async () => {
    const { admin } = fakeAdmin({})
    expect((await loadCanvassLeadOutcomes(admin, 'o', [], null)).size).toBe(0)
    const boom = { from: () => { throw new Error('x') } } as any
    expect((await loadCanvassLeadOutcomes(boom, 'o', ['L'], null)).size).toBe(0)
  })
})
