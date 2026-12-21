/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { ExteriorMeasureConflictError, exteriorMeasureErrorStatus, saveExteriorMeasure } from '@/lib/exterior-measure-api'

jest.mock('@/lib/files/storage', () => ({ FILES_BUCKET: 'files', safeUploadFilename: (n: string) => n }))

const ORG = 'org-1'
const OPP = 'opp-1'
const context = { orgId: ORG, opportunityId: OPP, jobId: null }
const V1 = '2026-12-01T10:00:00.000Z'

const wall = (over: Record<string, unknown>) => ({
  org_id: ORG, report_id: 'rep-1', opportunity_id: OPP, elevation_name: 'Front', sort_order: 0,
  wall_width_ft: 30, wall_height_ft: 9, gable_width_ft: 0, gable_height_ft: 0, waste_percent: null,
  soffit_depth_ft: 0, soffit_length_ft: 0, fascia_lf: 0, gutter_lf: 0, starter_strip_lf: 0, j_channel_lf: 0,
  inside_corners: 0, outside_corners: 0, notes: null, updated_at: V1, ...over,
})
const seed = () => ({
  job_measure_reports: [{ id: 'rep-1', org_id: ORG, opportunity_id: OPP, status: 'draft', waste_percent: 10, updated_at: V1 }],
  job_measure_elevations: [wall({ id: 'e1' }), wall({ id: 'e2', elevation_name: 'Right', sort_order: 1 })],
  job_measure_openings: [],
  job_measure_photos: [],
})
const save = (db: ReturnType<typeof createFakeDb>, body: Record<string, unknown>) =>
  saveExteriorMeasure({ supabase: db.client, context, authUserId: 'u1', body })
const el = (id: string, over: Record<string, unknown> = {}) => ({ id, elevation_name: id === 'e1' ? 'Front' : 'Right', wall_width_ft: 30, wall_height_ft: 9, waste_percent: null, updated_at: V1, openings: [], ...over })

describe('saveExteriorMeasure', () => {
  it('renaming a wall alone is not a hand edit of its numbers (the source badge stays)', async () => {
    const db = createFakeDb(seed() as never)
    await save(db, { report: {}, elevations: [el('e1', { elevation_name: 'Street side' }), el('e2')], expected_report_updated_at: V1 })
    const rows = db.tables.job_measure_elevations
    expect(rows.find((r) => r.id === 'e1')!.elevation_name).toBe('Street side')
    expect(rows.find((r) => r.id === 'e1')!.hand_edited_at).toBeUndefined()
    expect(rows.find((r) => r.id === 'e1')!.renamed_at).toBeTruthy()
    expect(rows.find((r) => r.id === 'e2')!.renamed_at).toBeUndefined()
  })

  it('a save keeps the stored order-reference line when the notes box comes back without it', async () => {
    const ref = '[Order reference] Measured 10 sq · Ordered 11 sq'
    const db = createFakeDb({ ...seed(), job_measure_reports: [{ ...seed().job_measure_reports[0], notes: `old\n${ref}` }] } as never)
    await save(db, { report: { notes: 'new note' }, elevations: [el('e1'), el('e2')], expected_report_updated_at: V1 })
    expect(db.tables.job_measure_reports[0].notes).toBe(`new note\n${ref}`)
  })

  it('does not delete walls the page did not send (a scan landed while it was open)', async () => {
    const db = createFakeDb({ ...seed(), job_measure_elevations: [...seed().job_measure_elevations, wall({ id: 'scan', elevation_name: 'Rear', updated_at: V1 })] } as never)
    await save(db, { report: {}, elevations: [el('e1'), el('e2')], expected_report_updated_at: V1 })
    expect(db.tables.job_measure_elevations.map((r) => r.id).sort()).toEqual(['e1', 'e2', 'scan'])
  })

  it('an old page that sends no versions saves, and still deletes nothing', async () => {
    const db = createFakeDb(seed() as never)
    await save(db, { report: {}, elevations: [el('e1')] })
    expect(db.tables.job_measure_elevations).toHaveLength(2)
  })

  it('deletes exactly the walls the page removed, and only walls of this report', async () => {
    const s = seed()
    const db = createFakeDb({ ...s, job_measure_elevations: [...s.job_measure_elevations, wall({ id: 'other', report_id: 'rep-2' })] } as never)
    await save(db, { report: {}, elevations: [el('e1')], deleted_elevation_ids: ['e2', 'other', 'e1'], expected_report_updated_at: V1 })
    expect(db.tables.job_measure_elevations.map((r) => r.id).sort()).toEqual(['e1', 'other'])
  })

  it('refuses (409) when the report changed since the page loaded, and writes nothing', async () => {
    const db = createFakeDb(seed() as never)
    const err = await save(db, { report: {}, elevations: [el('e1', { wall_width_ft: 99 })], expected_report_updated_at: '2026-12-01T09:00:00.000Z' }).catch((e) => e)
    expect(err).toBeInstanceOf(ExteriorMeasureConflictError)
    expect(exteriorMeasureErrorStatus(err)).toBe(409)
    expect(db.writes).toHaveLength(0)
  })

  it('refuses when one wall changed since it was loaded, before any write', async () => {
    const s = seed()
    s.job_measure_elevations[0] = wall({ id: 'e1', updated_at: '2026-12-01T10:30:00.000Z' })
    const db = createFakeDb(s as never)
    await expect(save(db, { report: {}, elevations: [el('e1'), el('e2')], expected_report_updated_at: V1 })).rejects.toBeInstanceOf(ExteriorMeasureConflictError)
    expect(db.writes).toHaveLength(0)
  })

  it('refuses a first save when a scan already created the report', async () => {
    const db = createFakeDb(seed() as never)
    await expect(save(db, { report: {}, elevations: [el('x')], expected_report_updated_at: null })).rejects.toBeInstanceOf(ExteriorMeasureConflictError)
  })

  it('saves and returns a new report version the page sends next time', async () => {
    const db = createFakeDb(seed() as never)
    const first = await save(db, { report: {}, elevations: [el('e1', { wall_width_ft: 31 }), el('e2')], expected_report_updated_at: V1 })
    const v2 = (first.report as { updated_at: string }).updated_at
    expect(v2).not.toBe(V1)
    await save(db, { report: {}, elevations: first.elevations, expected_report_updated_at: v2 })
    await expect(save(db, { report: {}, elevations: first.elevations, expected_report_updated_at: V1 })).rejects.toBeInstanceOf(ExteriorMeasureConflictError)
  })

  it('marks a wall hand-edited only when a person changed it', async () => {
    const db = createFakeDb(seed() as never)
    await save(db, { report: {}, elevations: [el('e1', { wall_width_ft: 31 }), el('e2')], expected_report_updated_at: V1 })
    const rows = db.tables.job_measure_elevations
    expect(rows.find((r) => r.id === 'e1')!.hand_edited_at).toBeTruthy()
    expect(rows.find((r) => r.id === 'e2')!.hand_edited_at).toBeUndefined()
  })
})
