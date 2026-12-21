/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { calculateExteriorMeasureTotals } from '@/lib/exterior-measure'
import { removePoFromReference, skippedSidingLines, addPoToReference, keepStoredReference, orderedSidingSquares, parseReference, recordSidingOrderReference, stripReference, withReference } from '@/lib/siding-order-reference'

jest.mock('@/lib/files/storage', () => ({ FILES_BUCKET: 'files', safeUploadFilename: (n: string) => n }))

const line = (label: string, qty: string | null, trade = 'siding') => ({ trade, label, qty })

describe('siding order reference', () => {
  it('counts only siding product lines quantified in squares (not sq ft, housewrap, soffit or trim)', () => {
    expect(orderedSidingSquares([
      line('Vinyl siding lap 4"', '32 sq · 8 bundles'),
      line('Fiber cement siding', '3.5 squares'),
      line('Siding panels', '320 sq ft'),
      line('Housewrap', '4 sq'),
      line('Vinyl soffit', '6 sq'),
      line('Siding trim coil', '2 sq'),
      line('Roofing shingles', '40 sq', 'roofing'),
      line('Vinyl siding lap', '12 pieces'),
    ])).toBe(35.5)
    expect(orderedSidingSquares([line('Siding panels', '320 sq. ft')])).toBeNull()
    expect(orderedSidingSquares([line('Roofing shingles', '40 sq', 'roofing')])).toBeNull()
  })

  it('whole words only: Ventura / Trimline siding still counts, a vent or trim line does not; unmatched lines are listed', () => {
    expect(orderedSidingSquares([line('Ventura vinyl siding lap', '10 sq'), line('Trimline fiber cement siding', '5 sq')])).toBe(15)
    expect(orderedSidingSquares([line('Siding ridge vent', '2 sq'), line('Siding trim', '2 sq'), line('Siding vents', '1 sq')])).toBeNull()
    expect(skippedSidingLines([line('Housewrap', '4 sq'), line('Vinyl siding lap', '10 sq'), line('Mystery item', '3 sq')])).toEqual(['Housewrap [4 sq]', 'Mystery item [3 sq]'])
  })

  it('a cancelled PO drops its entry from the total; the last one removes the line', async () => {
    let ref = addPoToReference(null, { measuredSq: 30, poLabel: '26-1-A', orderedSq: 20, date: null })
    ref = addPoToReference(ref, { measuredSq: 30, poLabel: '26-1-B', orderedSq: 15, date: null })
    expect(removePoFromReference(ref, '26-1-A')?.orderedSq).toBe(15)
    expect(removePoFromReference(removePoFromReference(ref, '26-1-A'), '26-1-B')).toBeNull()
    const db = createFakeDb(base() as never)
    await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('5 sq'), poLabel: 'A', today: '2026-12-21' })
    await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('2 sq'), poLabel: 'B', today: '2026-12-21' })
    await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [], poLabel: 'A', today: '2026-12-21', cancelled: true })
    expect(parseReference(db.tables.job_measure_reports[0].notes as string)?.orderedSq).toBe(2)
    await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [], poLabel: 'B', today: '2026-12-21', cancelled: true })
    expect(parseReference(db.tables.job_measure_reports[0].notes as string)).toBeNull()
    expect(String(db.tables.job_measure_reports[0].notes)).toBe('hello')
  })

  it('round-trips one line in the notes, keeps a save from erasing it, strips it for display and print', () => {
    const ref = addPoToReference(null, { measuredSq: 32.4, poLabel: '26-0141-A', orderedSq: 35, date: '2026-12-21' })
    const n1 = withReference('Field note', ref)
    expect(parseReference(n1)).toEqual({ measuredSq: 32.4, orderedSq: 35, pos: { '26-0141-A': 35 }, date: '2026-12-21' })
    expect(n1.split('\n').filter((l) => l.startsWith('[Order reference]'))).toHaveLength(1)
    expect(stripReference(n1)).toBe('Field note')
    expect(keepStoredReference('typed by rep', n1)).toContain('Ordered 35 sq')
    expect(keepStoredReference('typed by rep', 'no line')).toBe('typed by rep')
    expect(keepStoredReference(null, null)).toBeNull()
  })

  it('a second PO adds to the ordered total; a revision of the same PO replaces its own entry', () => {
    let ref = addPoToReference(null, { measuredSq: 30, poLabel: '26-1-A', orderedSq: 20, date: null })
    ref = addPoToReference(ref, { measuredSq: 30, poLabel: '26-1-B', orderedSq: 15, date: null })
    expect(ref.orderedSq).toBe(35)
    ref = addPoToReference(ref, { measuredSq: 30, poLabel: '26-1-A-R1', orderedSq: 22, date: null })
    expect(ref.orderedSq).toBe(37)
    expect(parseReference(withReference('', ref))?.orderedSq).toBe(37)
  })

  const base = (over: Record<string, unknown> = {}) => ({
    job_measure_reports: [{ id: 'r1', org_id: 'o', job_id: 'j1', opportunity_id: 'opp1', notes: 'hello', waste_percent: 10, updated_at: '2026-12-01T00:00:00Z', ...over }],
    job_measure_elevations: [{ id: 'w1', org_id: 'o', report_id: 'r1', wall_width_ft: 40, wall_height_ft: 10, gable_width_ft: 0, gable_height_ft: 0, waste_percent: null }],
    job_measure_openings: [{ id: 'op', org_id: 'o', report_id: 'r1', elevation_id: 'w1', quantity: 1, width_ft: 3, height_ft: 5 }],
  })
  const lines = (qty: string) => [line('Vinyl siding lap', qty)]

  it('records measured vs ordered on the job report (measured = the existing formula), twice for two POs', async () => {
    const db = createFakeDb(base() as never)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('5 sq'), poLabel: '26-1-A', today: '2026-12-21' })).toBe(true)
    const expected = calculateExteriorMeasureTotals([{ wall_width_ft: 40, wall_height_ft: 10, waste_percent: 10, openings: [{ quantity: 1, width_ft: 3, height_ft: 5 }] }]).siding_squares
    let row = db.tables.job_measure_reports[0]
    expect(parseReference(row.notes as string)).toMatchObject({ measuredSq: expected, orderedSq: 5 })
    expect(row.updated_at).toBe('2026-12-01T00:00:00Z')
    expect(String(row.notes).startsWith('hello')).toBe(true)
    await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('2 sq'), poLabel: '26-1-B', today: '2026-12-22' })
    row = db.tables.job_measure_reports[0]
    expect(parseReference(row.notes as string)?.orderedSq).toBe(7)
  })

  it('finds the report by the job\'s opportunity when the report is not linked to the job', async () => {
    const db = createFakeDb(base({ job_id: null }) as never)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('5 sq'), poLabel: null, today: '2026-12-21' })).toBe(false)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', opportunityId: 'opp1', lines: lines('5 sq'), poLabel: null, today: '2026-12-21' })).toBe(true)
  })

  it('does not write over a report a web save changed meanwhile (version-checked, retries once)', async () => {
    const db = createFakeDb(base() as never)
    const row = db.tables.job_measure_reports[0]
    const orig = (db.client as unknown as { from: (t: string) => unknown }).from.bind(db.client)
    let bumped = false
    ;(db.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      if (t === 'job_measure_elevations' && !bumped) { bumped = true; row.updated_at = '2026-12-02T00:00:00Z'; row.notes = 'edited on web' }
      return orig(t)
    }
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('5 sq'), poLabel: 'A', today: '2026-12-21' })).toBe(true)
    expect(String(db.tables.job_measure_reports[0].notes).startsWith('edited on web')).toBe(true)
  })

  it('does nothing without a siding measure or without siding squares on the order', async () => {
    const db = createFakeDb({ job_measure_reports: [], job_measure_elevations: [], job_measure_openings: [] } as never)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: lines('5 sq'), poLabel: null, today: '2026-12-21' })).toBe(false)
    expect(await recordSidingOrderReference(db.client, { orgId: 'o', jobId: 'j1', lines: [line('Roofing', '5 sq', 'roofing')], poLabel: null, today: '2026-12-21' })).toBe(false)
  })
})
