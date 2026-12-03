import { planLidarTiles, planRowsForDataset, type PlanPoint, type VpcTile } from '@/lib/lidar/ingest-queue'
import { NC_LIDAR_DATASETS } from '@/lib/lidar/sources'
import { droppedSectionsNotice, lidarBadgeNote } from '@/components/roof-measure/load-notices'

const MECK = NC_LIDAR_DATASETS.find((d) => d.county === 'Mecklenburg')!
const tileA: VpcTile = { name: 'A', bbox: [-81, 35, -80.9, 35.1], href: 'http://x/A.laz' }
const tileB: VpcTile = { name: 'B', bbox: [-80.9, 35, -80.8, 35.1], href: 'http://x/B.laz' }
const inA: PlanPoint = { lat: 35.05, lng: -80.95 }
const inB: PlanPoint = { lat: 35.05, lng: -80.85 }

/** Minimal in-memory stand-in for the lidar_tiles table calls the planner makes. */
function fakeDb(initial: any[] = []) {
  const rows = new Map<string, any>(initial.map((r) => [r.id, r]))
  const upserts: any[][] = []
  const db: any = {
    from(table: string) {
      if (table !== 'lidar_tiles') throw new Error(`unexpected table ${table}`)
      return {
        select: (cols: string) => ({
          in: async (_c: string, ids: string[]) => ({ data: ids.filter((i) => rows.has(i)).map((id) => ({ id })) }),
          then: (res: any) => res({ data: Array.from(rows.values()), error: null }),
        }),
        upsert: (batch: any[], opts: any) => {
          expect(opts).toEqual({ onConflict: 'id', ignoreDuplicates: true })
          upserts.push(batch)
          const inserted = batch.filter((r) => !rows.has(r.id))
          inserted.forEach((r) => rows.set(r.id, r))
          return { select: async () => ({ data: inserted.map((r) => ({ id: r.id })), error: null }) }
        },
      }
    },
  }
  return { db, rows, upserts }
}

const only = (pts: PlanPoint[]) => async (table: string) => (table === 'opportunities' ? pts : [])
const loader = (calls: string[]) => async (ds: any) => {
  calls.push(ds.county)
  return ds.county === 'Mecklenburg' ? [tileA, tileB] : []
}

// Extremes of the READY tiles in prod lidar_tiles (read-only query, 2026-12-03). A dataset box that
// does not contain them would silently stop new deals near those edges from being queued.
const READY_EXTENTS: Record<string, [number, number, number, number]> = {
  NC_Phase4_Cabarrus_2016: [-80.7807129686123, 35.2568507300843, -80.4011288179955, 35.505215562022],
  NC_Phase4_Iredell_2017: [-80.9081297288878, 35.5026837598898, -80.738870831301, 35.7968628699866],
  NC_Phase4_Mecklenburg_2016: [-80.9891180340939, 35.0799870400225, -80.6407922814854, 35.5075332221392],
  NC_Phase4_Rowan_2017: [-80.7226565682337, 35.5037534891567, -80.3304630560108, 35.7200805646075],
}
describe('dataset extents', () => {
  it.each(Object.entries(READY_EXTENTS))('%s box contains every ready tile', (workunit, e) => {
    const b = NC_LIDAR_DATASETS.find((d) => d.workunit === workunit)!.bbox
    expect([e[0] >= b[0], e[1] >= b[1], e[2] <= b[2], e[3] <= b[3]]).toEqual([true, true, true, true])
  })
})

describe('planRowsForDataset (shared planner core)', () => {
  it('scores deals 20, leads 1 and keeps only tiles that hold work', () => {
    const rows = planRowsForDataset(MECK, [tileA, tileB], [{ pts: [inA], weight: 20 }, { pts: [inA, inA], weight: 1 }])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: `${MECK.workunit}/A`, priority: 22, collected_end: MECK.collectedEnd })
  })
  it('all-tiles keeps every tile', () => {
    expect(planRowsForDataset(MECK, [tileA, tileB], [], { allTiles: true })).toHaveLength(2)
  })
})

describe('planLidarTiles', () => {
  it('queues a new deal tile once; a second run inserts nothing and reads no tile index', async () => {
    const { db, rows } = fakeDb()
    const calls: string[] = []
    const first = await planLidarTiles(db, { readPoints: only([inA]), loadTiles: loader(calls) })
    expect(first.queued).toBe(1)
    expect(rows.size).toBe(1)
    const callsAfterFirst = calls.length
    const second = await planLidarTiles(db, { readPoints: only([inA]), loadTiles: loader(calls) })
    expect(second.queued).toBe(0)
    expect(rows.size).toBe(1)
    expect(calls.length).toBe(callsAfterFirst) // covered by an existing tile row: no USGS index download
  })

  it('never resets an existing tile and only inserts the uncovered one', async () => {
    const existing = { id: `${MECK.workunit}/A`, status: 'ready', min_lng: -81, min_lat: 35, max_lng: -80.9, max_lat: 35.1 }
    const { db, rows, upserts } = fakeDb([existing])
    const res = await planLidarTiles(db, { readPoints: only([inA, inB]), loadTiles: loader([]) })
    expect(res.queued).toBe(1)
    expect(rows.get(existing.id).status).toBe('ready')
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('is bounded per run: highest priority first, rest deferred', async () => {
    const { db, upserts } = fakeDb()
    const res = await planLidarTiles(db, { readPoints: only([inA, inB, inB]), loadTiles: loader([]), maxNewTiles: 1 })
    expect(res.queued).toBe(1)
    expect(res.deferred).toBe(1)
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('spends the cap on the highest-priority tile across counties, not registry order', async () => {
    const { db, upserts } = fakeDb()
    const iredellTile: VpcTile = { name: 'I', bbox: [-80.95, 35.6, -80.9, 35.65], href: 'http://x/I.laz' }
    const res = await planLidarTiles(db, {
      readPoints: async (t) => (t === 'opportunities' ? [{ lat: 35.62, lng: -80.92 }, { lat: 35.62, lng: -80.92 }, inA] : []),
      loadTiles: async (ds) => (ds.county === 'Iredell' ? [iredellTile] : ds.county === 'Mecklenburg' ? [tileA] : []),
      maxNewTiles: 1,
    })
    expect(res.queued).toBe(1)
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['I'])
  })

  it('passes the recent window to the reader and only plans registered datasets', async () => {
    const { db } = fakeDb()
    const since = new Date('2026-12-01T00:00:00Z')
    const seen: (Date | undefined)[] = []
    const calls: string[] = []
    await planLidarTiles(db, { since, readPoints: async (t, s) => { seen.push(s); return t === 'leads' ? [inA] : [] }, loadTiles: loader(calls) })
    expect(seen).toEqual([since, since, since])
    expect(calls.sort()).toEqual(['Gaston', 'Mecklenburg']) // only datasets whose extent holds the point
  })

  it('points outside every registered extent never download an index', async () => {
    const { db, rows } = fakeDb()
    const calls: string[] = []
    const res = await planLidarTiles(db, { readPoints: only([{ lat: 34.0, lng: -80.9 }]), loadTiles: loader(calls) }) // SC
    expect(calls).toEqual([])
    expect(res.queued).toBe(0)
    expect(rows.size).toBe(0)
  })

  it('keeps what was inserted when a later county fails; counts only inserted rows', async () => {
    const { db, rows } = fakeDb()
    const res = await planLidarTiles(db, { readPoints: only([inA]), loadTiles: async (ds) => { if (ds.county === 'Mecklenburg') return [tileA]; throw new Error('timeout') } })
    expect(rows.size).toBe(1)
    expect(res.queued).toBe(1)
  })

  it('one failing county index is reported, the rest still queue', async () => {
    const { db } = fakeDb()
    const res = await planLidarTiles(db, {
      readPoints: only([inA]),
      loadTiles: async (ds) => { if (ds.county === 'Gaston') throw new Error('HTTP 503'); return ds.county === 'Mecklenburg' ? [tileA] : [] },
    })
    expect(res.queued).toBe(1)
    expect(res.errors.join()).toMatch(/Gaston: HTTP 503/)
  })
})

describe('roof measure load notices (display only)', () => {
  it('badge', () => {
    expect(lidarBadgeNote(true).long).toBe('Lidar used')
    expect(lidarBadgeNote(false).long).toBe('Satellite used')
    expect(lidarBadgeNote(null).long).toBe('Reference only — not applied')
  })
  it('dropped-sections toast', () => {
    expect(droppedSectionsNotice({ received: 5, attempted: 3, placed: 0, lidar: false })).toBe('Satellite found 3 roof sections but none could be placed — draw by hand')
    expect(droppedSectionsNotice({ received: 1, attempted: 1, placed: 0, lidar: false })).toBe('Satellite found 1 roof section but none could be placed — draw by hand')
    expect(droppedSectionsNotice({ received: 3, attempted: 3, placed: 1, lidar: false })).toBeNull()
    expect(droppedSectionsNotice({ received: 0, attempted: 0, placed: 0, lidar: false })).toBeNull()
    // only flat/low-slope planes waiting as drafts is not a drop
    expect(droppedSectionsNotice({ received: 2, attempted: 0, placed: 0, lidar: true })).toBeNull()
  })
})
