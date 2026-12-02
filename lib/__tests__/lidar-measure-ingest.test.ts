/** @jest-environment node */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { ingestLidarPayload, ingestWroteSomething, planFaceMatches, protectionReason } from '@/lib/lidar-measure-ingest'
import { applyPendingDecision, resolvePendingScan } from '@/lib/exterior-measure-pending'
import { exteriorMeasureErrorStatus } from '@/lib/exterior-measure-api'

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

function run(seed: Record<string, Array<Record<string, unknown>>>, elevations: unknown[], opts: { unique?: boolean } = {}) {
  const db = createFakeDb(
    { job_measure_reports: [], job_measure_elevations: [], job_measure_openings: [], ...seed } as never,
    opts.unique ? { unique: { job_measure_elevations: [{ name: 'idx_client_face', cols: ['report_id', 'client_face_id'] }] } } : {}
  )
  return { db, done: ingestLidarPayload(db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u1', payload: { elevations } as never }) }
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

  it('never overwrites a wall in a reviewed or final report: the scan waits as pending_scan', async () => {
    for (const status of ['reviewed', 'final']) {
      const seed = { job_measure_reports: [report({ status })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 })] }
      const { db, done } = run(seed, [{ elevation_name: 'Front', wall_width_ft: 20, wall_height_ft: 9 }])
      const result = await done
      expect(result.updated).toEqual([])
      expect(result.held).toEqual([expect.objectContaining({ kind: 'wall', elevationId: 'e1', reason: 'report_reviewed', stored: true })])
      const row = db.tables.job_measure_elevations[0]
      expect(row).toMatchObject({ wall_width_ft: 40, wall_height_ft: 10 })
      expect((row.pending_scan as { values: Record<string, number> }).values).toMatchObject({ wall_width_ft: 20, wall_height_ft: 9 })
    }
  })

  it('never overwrites a hand-edited wall, nor numbers typed before scans were tracked', async () => {
    const edited = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10, lidar_ingested_at: '2026-12-01T09:00:00Z', hand_edited_at: '2026-12-01T09:30:00Z' })] }
    const a = await run(edited, [{ elevation_name: 'Front', wall_width_ft: 20 }]).done
    expect(a.held[0].reason).toBe('hand_edited')
    const legacy = { job_measure_reports: [report()], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10 })] }
    const b = run(legacy, [{ elevation_name: 'Front', wall_width_ft: 20 }])
    expect((await b.done).held[0].reason).toBe('has_values')
    expect(b.db.tables.job_measure_elevations[0].wall_width_ft).toBe(40)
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

  it('works before the migration: optional columns are dropped, a held scan is reported as not stored', async () => {
    const base = createFakeDb({
      job_measure_reports: [report({ status: 'final' })],
      job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })],
    } as never)
    // Emulate PostgREST: writes naming the new columns fail until the migration is applied.
    const guard = (t: string) => {
      const b = (base.client as never as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(t)
      const wrap = (op: string) => (p: Record<string, unknown>) => {
        if (['pending_scan', 'lidar_ingested_at', 'client_face_id'].some((c) => c in p)) {
          const col = ['pending_scan', 'lidar_ingested_at', 'client_face_id'].find((c) => c in p)!
          const chain: Record<string, unknown> = {}
          for (const m of ['eq', 'select', 'in']) chain[m] = () => chain
          chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'PGRST204', message: `Could not find the '${col}' column` } }).then(res)
          return chain
        }
        return b[op](p)
      }
      return new Proxy(b, { get: (target, prop: string) => (prop === 'update' || prop === 'insert' ? wrap(prop) : target[prop]) })
    }
    const client = { from: guard }
    const result = await ingestLidarPayload(client as never, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Front', wall_width_ft: 20 }] } })
    expect(result.held[0]).toMatchObject({ elevationId: 'e1', stored: false })
    expect(base.tables.job_measure_elevations[0].wall_width_ft).toBe(40)
    // Nothing was stored: the caller must see "nothing written", and no version moved.
    expect(ingestWroteSomething(result)).toBe(false)
    expect(base.tables.job_measure_reports[0].updated_at).toBe('2026-12-01T10:00:00.000Z')
  })
})

describe('new walls in a reviewed/final report', () => {
  it('are held as pending_walls instead of inserted, and replace their own earlier hold on a rescan', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    const first = run(seed, [{ elevation_name: 'Garage', client_face_id: FACE_A, wall_width_ft: 12, wall_height_ft: 8 }])
    const r1 = await first.done
    expect(r1.created).toEqual([])
    expect(r1.held).toEqual([expect.objectContaining({ kind: 'new_wall', name: 'Garage', stored: true })])
    expect(r1.elevationIds).toEqual([])
    expect(first.db.tables.job_measure_elevations).toHaveLength(1)
    expect(ingestWroteSomething(r1)).toBe(true)
    const again = await ingestLidarPayload(first.db.client, { orgId: ORG, opportunityId: OPP, jobId: null, userId: 'u', payload: { elevations: [{ elevation_name: 'Garage', client_face_id: FACE_A, wall_width_ft: 13 }] } })
    expect(again.held).toHaveLength(1)
    const walls = first.db.tables.job_measure_reports[0].pending_walls as Array<{ values: Record<string, number> }>
    expect(walls).toHaveLength(1)
    expect(walls[0].values.wall_width_ft).toBe(13)
  })

  it('Add wall inserts it once (retry safe) and clears the hold; Ignore only clears it', async () => {
    const seed = { job_measure_reports: [report({ status: 'final' })], job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40 })] }
    const { db, done } = run(seed, [{ elevation_name: 'Porch', client_face_id: FACE_A, wall_width_ft: 12, wall_height_ft: 8, openings: [{ opening_type: 'door', quantity: 1, width_ft: 3, height_ft: 7 }] }])
    const held = (await done).held[0]
    const entry = (db.tables.job_measure_reports[0].pending_walls as Array<{ id: string; received_at: string }>)[0]
    expect(held.elevationId).toBe(entry.id)
    const ctx = { orgId: ORG, opportunityId: OPP, jobId: null }
    await applyPendingDecision({ supabase: db.client, context: ctx, userId: 'u', body: { wall_id: entry.id, action: 'add_wall', received_at: entry.received_at } })
    expect(db.tables.job_measure_elevations.map((r) => r.elevation_name)).toEqual(['Front', 'Porch'])
    expect(db.tables.job_measure_openings).toHaveLength(1)
    expect(db.tables.job_measure_reports[0].pending_walls).toEqual([])
    await expect(applyPendingDecision({ supabase: db.client, context: ctx, userId: 'u', body: { wall_id: entry.id, action: 'add_wall', received_at: entry.received_at } })).rejects.toThrow(/no longer waiting/)

    const second = run(seed, [{ elevation_name: 'Garage', wall_width_ft: 12 }])
    await second.done
    const e2 = (second.db.tables.job_measure_reports[0].pending_walls as Array<{ id: string; received_at: string }>)[0]
    await applyPendingDecision({ supabase: second.db.client, context: ctx, userId: 'u', body: { wall_id: e2.id, action: 'ignore_wall', received_at: e2.received_at } })
    expect(second.db.tables.job_measure_elevations).toHaveLength(1)
    expect(second.db.tables.job_measure_reports[0].pending_walls).toEqual([])
  })
})

describe('resolvePendingScan', () => {
  const pending = { received_at: '2026-12-01T11:00:00.000Z', values: { wall_width_ft: 20, wall_height_ft: 9 }, openings: [] }
  const seed = () => ({
    job_measure_reports: [report({ status: 'final' })],
    job_measure_elevations: [wall({ id: 'e1', wall_width_ft: 40, wall_height_ft: 10, pending_scan: pending })],
  })
  const ctx = { orgId: ORG, opportunityId: OPP, jobId: null }

  it('accept applies the scan values and clears the banner; dismiss keeps the wall', async () => {
    const a = createFakeDb(seed() as never)
    await resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: pending.received_at })
    expect(a.tables.job_measure_elevations[0]).toMatchObject({ wall_width_ft: 20, wall_height_ft: 9, pending_scan: null })
    const d = createFakeDb(seed() as never)
    await resolvePendingScan({ supabase: d.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'dismiss', receivedAt: pending.received_at })
    expect(d.tables.job_measure_elevations[0]).toMatchObject({ wall_width_ft: 40, pending_scan: null })
  })

  it('refuses when a newer scan replaced the one the person saw, and a second tap', async () => {
    const a = createFakeDb(seed() as never)
    await expect(resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: '2026-12-01T10:00:00.000Z' })).rejects.toThrow(/no longer waiting/)
    await resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'dismiss', receivedAt: pending.received_at })
    await expect(resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'dismiss', receivedAt: pending.received_at })).rejects.toThrow(/no longer waiting/)
  })

  it('cannot reach a wall of another opportunity', async () => {
    const a = createFakeDb(seed() as never)
    const err = await resolvePendingScan({ supabase: a.client, context: { ...ctx, opportunityId: 'other' }, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: pending.received_at }).catch((e) => e)
    expect(err.message).toMatch(/not found/)
    expect(exteriorMeasureErrorStatus(err)).toBe(404)
  })

  it('a wall that does not exist is a 404, and the scan the person saw is required (400)', async () => {
    const a = createFakeDb(seed() as never)
    const missing = await resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'nope', action: 'accept', receivedAt: pending.received_at }).catch((e) => e)
    expect(exteriorMeasureErrorStatus(missing)).toBe(404)
    const noStamp = await resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: null }).catch((e) => e)
    expect(exteriorMeasureErrorStatus(noStamp)).toBe(400)
  })

  it('accept swaps openings before it clears the banner, so a failed swap can be retried', async () => {
    const withOpenings = { ...seed(), job_measure_openings: [{ id: 'o1', org_id: ORG, report_id: 'rep-1', elevation_id: 'e1' }] }
    ;(withOpenings.job_measure_elevations[0] as Record<string, unknown>).pending_scan = { ...pending, openings: [{ opening_type: 'window', quantity: 1, width_ft: 3, height_ft: 4 }] }
    const a = createFakeDb(withOpenings as never)
    const realFrom = (a.client as never as { from: (t: string) => Record<string, unknown> }).from
    let fail = true
    const flaky = { from: (t: string) => {
      const b = realFrom(t)
      if (t === 'job_measure_openings' && fail) return { ...b, insert: () => Promise.resolve({ error: { message: 'boom' } }) }
      return b
    } }
    await expect(resolvePendingScan({ supabase: flaky as never, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: pending.received_at })).rejects.toEqual({ message: 'boom' })
    expect(a.tables.job_measure_elevations[0].pending_scan).not.toBeNull()
    fail = false
    await resolvePendingScan({ supabase: flaky as never, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: pending.received_at })
    expect(a.tables.job_measure_elevations[0].pending_scan).toBeNull()
    expect(a.tables.job_measure_openings).toHaveLength(1)
    expect(a.tables.job_measure_openings[0]).toMatchObject({ width_ft: 3 })
  })

  it('refuses when a newer scan replaced the one on screen even though the wall still has a banner', async () => {
    const a = createFakeDb(seed() as never)
    a.tables.job_measure_elevations[0].pending_scan = { ...pending, received_at: '2026-12-01T12:00:00.000Z' }
    await expect(resolvePendingScan({ supabase: a.client, context: ctx, userId: 'u', elevationId: 'e1', action: 'accept', receivedAt: pending.received_at })).rejects.toThrow(/no longer waiting/)
    expect(a.tables.job_measure_elevations[0].wall_width_ft).toBe(40)
  })
})
