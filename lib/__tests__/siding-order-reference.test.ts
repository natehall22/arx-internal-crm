/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { calculateExteriorMeasureTotals } from '@/lib/exterior-measure'
import { keepStoredReference, orderedSidingSquares, parseReference, recordSidingOrderReference, stripReference, withReference } from '@/lib/siding-order-reference'

jest.mock('@/lib/files/storage', () => ({ FILES_BUCKET: 'files', safeUploadFilename: (n: string) => n }))

describe('siding order reference', () => {
  it('sums siding lines quantified in squares and ignores everything else', () => {
    expect(orderedSidingSquares([{ trade: 'siding', qty: '32 sq · 8 bundles' }, { trade: 'siding', qty: '3.5 squares' }, { trade: 'roofing', qty: '40 sq' }, { trade: 'siding', qty: '12 pieces' }])).toBe(35.5)
    expect(orderedSidingSquares([{ trade: 'roofing', qty: '40 sq' }])).toBeNull()
  })

  it('round-trips one line in the notes, replaces the old one, and survives a save with the box stripped', () => {
    const n1 = withReference('Field note', { measuredSq: 32.4, orderedSq: 35, po: '26-0141-A', date: '2026-12-21' })
    expect(parseReference(n1)).toEqual({ measuredSq: 32.4, orderedSq: 35, po: '26-0141-A', date: '2026-12-21' })
    const n2 = withReference(n1, { measuredSq: 30, orderedSq: 33, po: null, date: null })
    expect(n2.split('\n').filter((l) => l.startsWith('[Order reference]'))).toHaveLength(1)
    expect(stripReference(n2)).toBe('Field note')
    expect(keepStoredReference('typed by rep', n2)).toContain('Ordered 33 sq')
    expect(keepStoredReference('typed by rep', 'no line')).toBe('typed by rep')
    expect(keepStoredReference(null, null)).toBeNull()
  })

  it('records measured vs ordered on the job report (measured = the existing formula)', async () => {
    const walls = [{ id: 'w1', org_id: 'o', report_id: 'r1', wall_width_ft: 40, wall_height_ft: 10, gable_width_ft: 0, gable_height_ft: 0, waste_percent: null }]
    const db = createFakeDb({
      job_measure_reports: [{ id: 'r1', org_id: 'o', job_id: 'j1', notes: 'hello', waste_percent: 10, updated_at: '2026-12-01T00:00:00Z' }],
      job_measure_elevations: walls,
      job_measure_openings: [{ id: 'op', org_id: 'o', report_id: 'r1', elevation_id: 'w1', quantity: 1, width_ft: 3, height_ft: 5 }],
    } as never)
    const ok = await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [{ trade: 'siding', qty: '5 sq' }], poLabel: '26-1-A', today: '2026-12-21' })
    expect(ok).toBe(true)
    const expected = calculateExteriorMeasureTotals([{ ...walls[0], waste_percent: 10, openings: [{ quantity: 1, width_ft: 3, height_ft: 5 }] }]).siding_squares
    const row = db.tables.job_measure_reports[0]
    expect(parseReference(row.notes as string)).toMatchObject({ measuredSq: expected, orderedSq: 5, po: '26-1-A' })
    expect(row.updated_at).toBe('2026-12-01T00:00:00Z')
    expect(String(row.notes).startsWith('hello')).toBe(true)
  })

  it('does nothing without a siding measure or without siding squares on the order', async () => {
    const db = createFakeDb({ job_measure_reports: [], job_measure_elevations: [], job_measure_openings: [] } as never)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [{ trade: 'siding', qty: '5 sq' }], poLabel: null, today: '2026-12-21' })).toBe(false)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [{ trade: 'roofing', qty: '5 sq' }], poLabel: null, today: '2026-12-21' })).toBe(false)
  })
})
