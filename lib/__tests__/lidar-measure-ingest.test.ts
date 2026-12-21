/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { ExteriorMeasureConflictError } from '@/lib/exterior-measure-api'
import { ingestLidarPayload, ingestRefusal, planFaceMatches, protectionReason } from '@/lib/lidar-measure-ingest'

jest.mock('@/lib/files/storage', () => ({ FILES_BUCKET: 'files', safeUploadFilename: (n: string) => n }))

const ORG = 'org-1'
const OPP = 'opp-1'
const FACE_A = '11111111-1111-4111-8111-111111111111'
const FACE_B = '22222222-2222-4222-8222-222222222222'

const report = (over: Record<string, unknown> = {}) => ({ id: 'rep-1', org_id: ORG, opportunity_id: OPP, status: 'draft', updated_at: '2026-12-01T10:00:00.000Z', ...over })
const wall = (over: Record<string, unknown>) => ({
  org_id: ORG, report_id: 'rep-1', opportunity_id: OPP, elevation_name: 'Front', sort_order: 0,
  wall_width_ft: 0, wall_height_ft: 0, gable_width_ft: 0, gable_height_ft: 0, waste_percent: null,
  soffit_depth_ft: 0, soffit_length_ft: 0, fascia_lf: 0, gutter_lf: 0, starter_strip_lf: 0, j_channel_lf: 0,
  inside_corners: 0, outside_corners: 0, notes: null, ...over,
})

function run(seed: Record<string, Array<Record<string, unknown>>>, elevations: unknown[], opts: { unique?: boolean; extra?: Record<string, unknown> } = {}) {
  const db = createFakeDb(
    { job_measure_reports: [], job_measure_elevations: [], job_measure_openings: [], ...seed } as never,
    opts.unique ? { unique: { job_measure_elevations: [{ name: 'idx_client_face', cols: ['report_id', 'client_face_id'] }] } } : {}
  )
  return { db, done: ingestLidarPayload(db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u1', userName: 'Rep Ann', payload: { elevations, confirmReplace: false, ...opts.extra } as never }) }
}

describe('planFaceMatches', () => {
  it('matches by stable id before name and never by a different phone wall', () => {
    const plans = planFaceMatches(
      [{ id: 'a', elevation_name: 'Front', client_face_id: FACE_A }],
      [{ elevation_name: 'Front', client_face_id: FACE_B }]
    )
    expect(plans[0]).toMatchObject({ action: 'create', name: 'Front 2' })
    const same = planFaceMatches([{ id: 'a', elevation_name: 'Old name', client_face_id: FACE_A }], [{ elevation_name: 'Renamed', client_face_id: FACE_A }])
    expect(same[0]).toMatchObject({ action: 'update', existingId: 'a' })
  })

  it('matches by name only when exactly one row and one incoming wall carry it', () => {
    expect(planFaceMatches([{ id: 'a', elevation_name: 'Front' }], [{ elevation_name: ' front ' }])[0]).toMatchObject({ action: 'update', existingId: 'a' })
    // two rows named Front: ambiguous -> new wall, nothing overwritten
    expect(planFaceMatches([{ id: 'a', elevation_name: 'Front' }, { id: 'b', elevation_name: 'Front' }], [{ elevation_name: 'Front' }])[0]).toMatchObject({ action: 'create', name: 'Front 2' })
  })

  it('keeps two incoming walls with one name apart (the second never overwrites the first)', () => {
    const plans = planFaceMatches([{ id: 'a', elevation_name: 'Front' }], [{ elevation_name: 'Front' }, { elevation_name: 'Front' }])
    expect(plans.map((p) => p.action)).toEqual(['create', 'create'])
    expect(plans.map((p) => (p as { name: string }).name)).toEqual(['Front 2', 'Front 3'])
    const fresh = planFaceMatches([], [{ elevation_name: 'Front' }, { elevation_name: 'Front' }])
    expect(fresh.map((p) => (p as { name: string }).name)).toEqual(['Front', 'Front 2'])
  })

  it('a phone id used twice in one payload belongs to the first wall only', () => {
    const plans = planFaceMatches([], [
      { elevation_name: 'A', client_face_id: FACE_A },
      { elevation_name: 'B', client_face_id: FACE_A },
    ])
    expect(plans[0]).toMatchObject({ clientFaceId: FACE_A })
    expect(plans[1]).toMatchObject({ clientFaceId: null })
  })
})

describe('protectionReason', () => {
  it('protects reviewed/final reports, hand edits after the last scan, and numbers typed before scans were tracked', () => {
    expect(protectionReason('final', { hasContent: false })).toBe('report_reviewed')
    expect(protectionReason('reviewed', { hasContent: false })).toBe('report_reviewed')
    expect(protectionReason('draft', { hand_edited_at: '2026-12-01T12:00:00Z', lidar_ingested_at: '2026-12-01T11:00:00Z', hasContent: true })).toBe('hand_edited')
    expect(protectionReason('draft', { hasContent: true })).toBe('has_values')
    expect(protectionReason('draft', { hasContent: false })).toBeNull()
    expect(protectionReason('draft', { hand_edited_at: '2026-12-01T10:00:00Z', lidar_ingested_at: '2026-12-01T11:00:00Z', hasContent: true })).toBeNull()
  })
})

describe('ingestLidarPayload', () => {
  it('a rescan with the same phone wall ids updates in place: no duplicate rows', async () => {
    const seed = { job_measure_reports: [report()] }
    const first = run(seed, [{ elevation_name: 'Front', client_face_id: FACE_A, wall_width_ft: 30, wall_height_ft: 9 }])
    const r1 = await first.done
    expect(r1.created).toHaveLength(1)
    const db = first.db
    const again = await ingestLidarPayload(db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u1', payload: { elevations: [{ elevation_name: 'Front', client_face_id: FACE_A, wall_width_ft: 31, wall_height_ft: 9 }] } })
    expect(again.created).toHaveLength(0)
    expect(again.updated).toHaveLength(1)
    expect(db.tables.job_measure_elevations).toHaveLength(1)
    expect(db.tables.job_measure_elevations[0].wall_width_ft).toBe(31)
  })

  it('does not create a new row on every scan when two existing rows share the name (lookup error no longer ignored)', async () => {
    const seed = {
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1' }), wall({ id: 'e2' })],
    }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }])
    const result = await done
    // Ambiguous name: a new distinct wall, the two existing ones untouched.
    expect(result.created).toHaveLength(1)
    expect(db.tables.job_measure_elevations.find((r) => r.id === 'e1')!.wall_width_ft).toBe(0)
    expect(db.tables.job_measure_elevations.find((r) => r.id === 'e2')!.wall_width_ft).toBe(0)
    expect(db.tables.job_measure_elevations.map((r) => r.elevation_name).sort()).toEqual(['Front', 'Front', 'Front 2'])
  })

  it('two scanned walls both named Front are both kept', async () => {
    const { db, done } = run({}, [
      { elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 },
      { elevation_name: 'Front', wall_width_ft: 12, wall_height_ft: 9 },
    ])
    const result = await done
    expect(result.created).toHaveLength(2)
    expect(db.tables.job_measure_elevations.map((r) => [r.elevation_name, r.wall_width_ft])).toEqual([['Front', 20], ['Front 2', 12]])
  })

  it('fills a blank row of the same name (the web page starts with four empty sides)', async () => {
    const seed = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', waste_percent: 10 })] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }])
    const result = await done
    expect(result.updated).toEqual(['e1'])
    expect(db.tables.job_measure_elevations[0]).toMatchObject({ wall_width_ft: 20, wall_height_ft: 9 })
    expect(db.tables.job_measure_elevations[0].lidar_ingested_at).toBeTruthy()
  })

  it('asks the rep instead of writing when the report is reviewed or final (names only, zero writes)', async () => {
    for (const status of ['reviewed', 'final']) {
      const seed = { job_measure_reports: [report({ status })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 })] }
      const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }, { elevation_name: 'Garage', wall_width_ft: 12 }])
      const result = await done
      expect(result.needsConfirm).toEqual(['Front', 'Garage'])
      expect(result.created).toEqual([])
      expect(result.updated).toEqual([])
      expect(db.writes).toEqual([])
      expect(db.tables.job_measure_reports[0].status).toBe(status)
      expect(ingestRefusal(result)).toMatchObject({ status: 409, body: { code: 'needs_confirm', affected: ['Front', 'Garage'] } })
    }
  })

  it('asks for a hand-edited wall, and for numbers typed before scans were tracked, without writing', async () => {
    const edited = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10, lidar_ingested_at: '2026-12-01T09:00:00Z', hand_edited_at: '2026-12-01T09:30:00Z' })] }
    const a = run(edited, [{ elevation_name: 'Front', wall_width_ft: 20 }])
    expect((await a.done).needsConfirm).toEqual(['Front'])
    expect(a.db.writes).toEqual([])
    const legacy = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 })] }
    const b = run(legacy, [{ elevation_name: 'Front', wall_width_ft: 20 }])
    expect((await b.done).needsConfirm).toEqual(['Front'])
    expect(b.db.tables.job_measure_elevations[0].wall_width_ft).toBe(40)
  })

  it('draft report, only untouched walls: writes straight in, no question', async () => {
    const seed = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1' })] }
    const { done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20 }, { elevation_name: 'Garage', wall_width_ft: 12 }])
    const r = await done
    expect(r.needsConfirm).toBeNull()
    expect(r.updated).toEqual(['e1'])
    expect(r.created).toHaveLength(1)
    expect(ingestRefusal(r)).toBeNull()
  })

  it('Replace (confirmReplace) writes the walls, returns the report to draft and notes who and when', async () => {
    const seed = { job_measure_reports: [report({ status: 'final', notes: 'Checked by Sam' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 })] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }, { elevation_name: 'Garage', wall_width_ft: 12 }], { extra: { confirmReplace: true, confirmedWalls: ['Front', 'Garage'] } })
    const r = await done
    expect(r.replaced).toEqual(['Front', 'Garage'])
    expect(db.tables.job_measure_elevations.map((x) => [x.elevation_name, x.wall_width_ft])).toEqual([['Front', 20], ['Garage', 12]])
    const rep = db.tables.job_measure_reports[0]
    expect(rep.status).toBe('draft')
    expect(String(rep.notes)).not.toMatch(/UTC/)
    expect(String(rep.notes)).toMatch(/^Checked by Sam\n\[.*\] Scan by Rep Ann replaced Front; added Garage; report was final, returned to draft\./)
    expect(rep.updated_at).not.toBe('2026-12-01T10:00:00.000Z')
  })

  it('Keep old writes nothing for the affected walls but still writes the rest', async () => {
    const seed = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 }), wall({ id: 'e2', elevation_name: 'Left' })] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20 }, { elevation_name: 'Left', wall_width_ft: 15 }], { extra: { keepOld: true } })
    const r = await done
    expect(r.keptOld).toEqual(['Front'])
    expect(r.updated).toEqual(['e2'])
    expect(db.tables.job_measure_elevations.find((x) => x.id === 'e1')!.wall_width_ft).toBe(40)
    expect(db.tables.job_measure_elevations.find((x) => x.id === 'e2')!.wall_width_ft).toBe(15)
    expect(ingestRefusal(r)).toBeNull()
    // Keep old on a final report writes nothing at all and leaves the report as it was.
    const fin = run({ job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }, [{ elevation_name: 'Front', wall_width_ft: 20 }], { extra: { keepOld: true } })
    const fr = await fin.done
    expect(fr.keptOld).toEqual(['Front'])
    expect(fin.db.writes).toEqual([])
    expect(fin.db.tables.job_measure_reports[0]).toMatchObject({ status: 'final', updated_at: '2026-12-01T10:00:00.000Z' })
  })

  it('Replace only replaces what the rep was shown: a different affected set asks again', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    for (const confirmedWalls of [[], ['Front', 'Garage'], undefined]) {
      const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20 }], { extra: { confirmReplace: true, confirmedWalls } })
      const r = await done
      expect(r.needsConfirm).toEqual(['Front'])
      expect(db.writes).toEqual([])
    }
  })

  it('an old app build (neither key) behaves as Keep old: protected walls kept, the rest written, no 409', async () => {
    const seed = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 }), wall({ id: 'e2', elevation_name: 'Left' })] }
    const db = createFakeDb({ job_measure_openings: [], ...seed } as never)
    const r = await ingestLidarPayload(db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: 20 }, { elevation_name: 'Left', wall_width_ft: 15 }] } })
    expect(r.needsConfirm).toBeNull()
    expect(r.keptOld).toEqual(['Front'])
    expect(db.tables.job_measure_elevations.map((x) => x.wall_width_ft)).toEqual([40, 15])
  })

  it('a failure before any wall is written leaves the report as it was: no false note, status unchanged', async () => {
    const seed = { job_measure_reports: [report({ status: 'final', notes: 'n' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    const db = createFakeDb({ job_measure_openings: [], ...seed } as never)
    const realFrom = (db.client as never as { from: (t: string) => Record<string, unknown> }).from
    const flaky = { from: (t: string) => (t === 'job_measure_elevations' ? { ...realFrom(t), update: () => { throw new Error('boom') } } : realFrom(t)) }
    await expect(ingestLidarPayload(flaky as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: 20 }], confirmReplace: true, confirmedWalls: ['Front'] } })).rejects.toThrow('boom')
    expect(db.tables.job_measure_reports[0]).toMatchObject({ status: 'final', notes: 'n', updated_at: '2026-12-01T10:00:00.000Z' })
  })

  it('a failure part-way still notes the walls already written and returns the report to draft; a new wall says "added"', async () => {
    const seed = {
      job_measure_reports: [report({ status: 'final' })],
      job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 }), wall({ id: 'e2', elevation_name: 'Left', wall_width_ft: 30 })],
    }
    const db = createFakeDb({ job_measure_openings: [], ...seed } as never)
    const realFrom = (db.client as never as { from: (t: string) => Record<string, unknown> }).from
    const flaky = { from: (t: string) => {
      const b = realFrom(t)
      if (t !== 'job_measure_elevations') return b
      return { ...b, update: (p: Record<string, unknown>) => { if (p.wall_width_ft === 15) throw new Error('boom'); return (b.update as (p: unknown) => unknown)(p) } }
    } }
    const err = await ingestLidarPayload(flaky as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', userName: 'Rep Ann', payload: { elevations: [{ elevation_name: 'Porch', wall_width_ft: 9 }, { elevation_name: 'Front', wall_width_ft: 20 }, { elevation_name: 'Left', wall_width_ft: 15 }], confirmReplace: true, confirmedWalls: ['Porch', 'Front', 'Left'] } }).catch((e) => e)
    expect(err.message).toBe('boom')
    const rep = db.tables.job_measure_reports[0]
    expect(rep.status).toBe('draft')
    expect(String(rep.notes)).toMatch(/replaced Front; added Porch/)
    expect(String(rep.notes)).not.toMatch(/Left/)
  })

  it('says so in the error when the note could not be written after walls were written', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 }), wall({ id: 'e2', elevation_name: 'Left', wall_width_ft: 30 })] }
    const db = createFakeDb({ job_measure_openings: [], ...seed } as never)
    const realFrom = (db.client as never as { from: (t: string) => Record<string, unknown> }).from
    const flaky = { from: (t: string) => {
      const b = realFrom(t)
      if (t === 'job_measure_reports') return { ...b, update: () => { throw new Error('report down') } }
      if (t === 'job_measure_elevations') return { ...b, update: (p: Record<string, unknown>) => { if (p.wall_width_ft === 15) throw new Error('boom'); return (b.update as (p: unknown) => unknown)(p) } }
      return b
    } }
    const err = await ingestLidarPayload(flaky as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: 20 }, { elevation_name: 'Left', wall_width_ft: 15 }], confirmReplace: true, confirmedWalls: ['Front', 'Left'] } }).catch((e) => e)
    expect(err.message).toMatch(/boom.*report note could not be written/)
  })

  it('long notes are trimmed from the front so the newest line survives', async () => {
    const seed = { job_measure_reports: [report({ status: 'final', notes: 'x'.repeat(5000) })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20 }], { extra: { confirmReplace: true, confirmedWalls: ['Front'] } })
    await done
    const notes = String(db.tables.job_measure_reports[0].notes)
    expect(notes.length).toBe(4000)
    expect(notes).toMatch(/replaced Front.*returned to draft\.$/)
  })

  it('a retry of Replace is idempotent: same walls, no duplicates', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, client_face_id: FACE_A })] }
    const first = run(seed, [{ elevation_name: 'Front', client_face_id: FACE_A, wall_width_ft: 20 }], { extra: { confirmReplace: true, confirmedWalls: ['Front'] } })
    await first.done
    const again = await ingestLidarPayload(first.db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u1', payload: { elevations: [{ elevation_name: 'Front', client_face_id: FACE_A, wall_width_ft: 20 }], confirmReplace: true, confirmedWalls: ['Front'] } })
    expect(first.db.tables.job_measure_elevations).toHaveLength(1)
    expect(again.needsConfirm).toBeNull()
    expect(first.db.tables.job_measure_elevations[0].wall_width_ft).toBe(20)
  })

  it('two replaces from the same starting point cannot both apply: the second gets a conflict', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    const db = createFakeDb({ job_measure_openings: [], ...seed } as never)
    const go = (w: number) => ingestLidarPayload(db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: w }], confirmReplace: true, confirmedWalls: ['Front'] } })
    const results = await Promise.allSettled([go(20), go(25)])
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toBeInstanceOf(ExteriorMeasureConflictError)
    expect(db.tables.job_measure_elevations).toHaveLength(1)
  })

  it('a wall last written by a scan and not edited since is replaced by the next scan', async () => {
    const seed = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10, lidar_ingested_at: '2026-12-01T09:00:00Z' })] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }])
    expect((await done).updated).toEqual(['e1'])
    expect(db.tables.job_measure_elevations[0].wall_width_ft).toBe(20)
  })

  it('bumps the report version so an open web page cannot save over the scan', async () => {
    const seed = { job_measure_reports: [report()] }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }])
    await done
    expect(db.tables.job_measure_reports[0].updated_at).not.toBe('2026-12-01T10:00:00.000Z')
  })

  it('writes nothing for a scan with no measurable wall (not even an empty report)', async () => {
    const { db, done } = run({}, [{ elevation_name: 'Front' }])
    const result = await done
    expect(result.elevationIds).toEqual([])
    expect(result.skipped).toBe(1)
    expect(db.tables.job_measure_reports).toHaveLength(0)
    expect(db.tables.job_measure_elevations).toHaveLength(0)
  })

  it('surfaces a failed report lookup instead of treating it as "no report"', async () => {
    const db = createFakeDb({})
    const failing = {
      from: (t: string) => {
        if (t !== 'job_measure_reports') return (db.client as never as { from: (t: string) => unknown }).from(t)
        const chain: Record<string, unknown> = {}
        for (const m of ['select', 'eq']) chain[m] = () => chain
        chain.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'boom' } })
        return chain
      },
    }
    await expect(
      ingestLidarPayload(failing as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: 10 }] } })
    ).rejects.toEqual({ message: 'boom' })
  })

  it('replaces openings only on a wall it may update, new set saved before the old one is removed', async () => {
    const seed = {
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1', lidar_ingested_at: '2026-12-01T09:00:00Z', wall_width_ft: 10 })],
      job_measure_openings: [{ id: 'o1', org_id: ORG, report_id: 'rep-1', elevation_id: 'e1' }],
    }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, openings: [{ opening_type: 'window', quantity: 2, width_ft: 3, height_ft: 4 }] }])
    await done
    expect(db.tables.job_measure_openings).toHaveLength(1)
    expect(db.tables.job_measure_openings[0]).toMatchObject({ quantity: 2, width_ft: 3 })
    const ops = db.writes.filter((w) => w.table === 'job_measure_openings').map((w) => w.op)
    expect(ops).toEqual(['insert', 'delete'])
  })

  it('an old app build (no gables, no openings, no source) keeps stored gables and openings', async () => {
    const seed = {
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1', lidar_ingested_at: '2026-12-01T09:00:00Z', wall_width_ft: 10, gable_width_ft: 24, gable_height_ft: 8 })],
      job_measure_openings: [{ id: 'o1', org_id: ORG, report_id: 'rep-1', elevation_id: 'e1', quantity: 2, width_ft: 3, height_ft: 4 }],
    }
    // Old build: only width/height. A phone that sends gables of 0 is also "not known", never "no gable".
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 30, wall_height_ft: 9, gable_width_ft: 0, gable_height_ft: 0 }])
    await done
    expect(db.tables.job_measure_elevations[0]).toMatchObject({ wall_width_ft: 30, gable_width_ft: 24, gable_height_ft: 8 })
    expect(db.tables.job_measure_openings).toHaveLength(1)
    expect(db.tables.job_measure_openings[0]).toMatchObject({ id: 'o1', quantity: 2 })
  })

  it('stores gables, openings and the source/confidence the new phone sends', async () => {
    const { db, done } = run({ job_measure_reports: [report()] }, [
      {
        elevation_name: 'Front', client_face_id: FACE_A, wall_width_ft: 30, wall_height_ft: 9,
        gable_width_ft: 20, gable_height_ft: 7, source: 'lidar', lidar_confidence: 0.8,
        openings: [{ opening_type: 'window', quantity: 1, width_ft: 3, height_ft: 4 }, { opening_type: 'door', quantity: 1, width_ft: 3, height_ft: 6.8 }],
      },
    ])
    await done
    expect(db.tables.job_measure_elevations[0]).toMatchObject({ gable_width_ft: 20, gable_height_ft: 7, scan_source: 'lidar', scan_confidence: 0.8 })
    expect(db.tables.job_measure_openings).toHaveLength(2)
    expect(db.tables.job_measure_openings.map((o) => o.opening_type).sort()).toEqual(['door', 'window'])
  })

  it('clear_gable removes a stored gable (0 then means remove); without it 0 keeps it', async () => {
    const seed = () => ({
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1', lidar_ingested_at: '2026-12-01T09:00:00Z', wall_width_ft: 10, gable_width_ft: 24, gable_height_ft: 8 })],
    })
    const cleared = run(seed(), [{ elevation_name: 'Front', wall_width_ft: 30, wall_height_ft: 9, gable_width_ft: 0, gable_height_ft: 0, clear_gable: true }])
    await cleared.done
    expect(cleared.db.tables.job_measure_elevations[0]).toMatchObject({ gable_width_ft: 0, gable_height_ft: 0 })
  })

  it('a renamed wall (numbers untouched) still asks before a scan replaces it', async () => {
    const seed = {
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1', lidar_ingested_at: '2026-12-01T09:00:00Z', renamed_at: '2026-12-02T09:00:00Z', wall_width_ft: 10 })],
    }
    const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 30, wall_height_ft: 9 }])
    const r = await done
    expect(r.needsConfirm).toEqual(['Front'])
    expect(db.tables.job_measure_elevations[0].wall_width_ft).toBe(10)
  })

  it('ignores an unknown source value', async () => {
    const { db, done } = run({ job_measure_reports: [report()] }, [{ elevation_name: 'Front', wall_width_ft: 30, wall_height_ft: 9, source: 'hacked' }])
    await done
    expect(db.tables.job_measure_elevations[0].scan_source).toBeUndefined()
  })

  it('works before the migration: optional columns are dropped; numbers present still ask first', async () => {
    const base = createFakeDb({
      job_measure_reports: [report()],
      job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })],
    } as never)
    // Emulate PostgREST: writes naming the new columns fail until the migration is applied.
    const cols = ['lidar_ingested_at', 'client_face_id', 'hand_edited_at']
    const guard = (t: string) => {
      const b = (base.client as never as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(t)
      const wrap = (op: string) => (p: Record<string, unknown>) => {
        const col = cols.find((c) => c in p)
        if (col) {
          const chain: Record<string, unknown> = {}
          for (const m of ['eq', 'select', 'in', 'is']) chain[m] = () => chain
          chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'PGRST204', message: `Could not find the '${col}' column` } }).then(res)
          return chain
        }
        return b[op](p)
      }
      return new Proxy(b, { get: (target, prop: string) => (prop === 'update' || prop === 'insert' ? wrap(prop) : target[prop]) })
    }
    const client = { from: guard }
    const payload = { elevations: [{ elevation_name: 'Front', wall_width_ft: 20 }], confirmReplace: false }
    const asked = await ingestLidarPayload(client as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload })
    expect(asked.needsConfirm).toEqual(['Front'])
    expect(base.tables.job_measure_elevations[0].wall_width_ft).toBe(40)
    const replaced = await ingestLidarPayload(client as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { ...payload, confirmReplace: true, confirmedWalls: ['Front'] } })
    expect(replaced.updated).toEqual(['e1'])
    expect(base.tables.job_measure_elevations[0].wall_width_ft).toBe(20)
  })
})
