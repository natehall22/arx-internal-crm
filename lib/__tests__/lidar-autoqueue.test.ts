/** @jest-environment node */
import { loadVpc, planLidarTiles, planRowsForDataset, readPlanPoints, type IndexCache, type PlanPoint, type VpcTile } from '@/lib/lidar/ingest-queue'
import { NC_LIDAR_DATASETS } from '@/lib/lidar/sources'
import { droppedSectionsNotice, lidarBadgeNote } from '@/components/roof-measure/load-notices'

const MECK = NC_LIDAR_DATASETS.find((d) => d.county === 'Mecklenburg')!
const tileA: VpcTile = { name: 'A', bbox: [-81, 35, -80.9, 35.1], href: 'http://x/A.laz' }
const tileB: VpcTile = { name: 'B', bbox: [-80.9, 35, -80.8, 35.1], href: 'http://x/B.laz' }
const inA: PlanPoint = { lat: 35.05, lng: -80.95 }
const inB: PlanPoint = { lat: 35.05, lng: -80.85 }

const noSleep = async () => {}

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
          order: () => ({ range: async (a: number, b: number) => ({ data: Array.from(rows.values()).slice(a, b + 1), error: null }) }),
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
    const first = await planLidarTiles(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: loader(calls) })
    expect(first.queued).toBe(1)
    expect(rows.size).toBe(1)
    const callsAfterFirst = calls.length
    const second = await planLidarTiles(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: loader(calls) })
    expect(second.queued).toBe(0)
    expect(rows.size).toBe(1)
    expect(calls.length).toBe(callsAfterFirst) // covered by an existing tile row: no USGS index download
  })

  it('never resets an existing tile and only inserts the uncovered one', async () => {
    const existing = { id: `${MECK.workunit}/A`, status: 'ready', min_lng: -81, min_lat: 35, max_lng: -80.9, max_lat: 35.1 }
    const { db, rows, upserts } = fakeDb([existing])
    const res = await planLidarTiles(db, { sleep: noSleep, readPoints: only([inA, inB]), loadTiles: loader([]) })
    expect(res.queued).toBe(1)
    expect(rows.get(existing.id).status).toBe('ready')
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('is bounded per run: highest priority first, rest deferred', async () => {
    const { db, upserts } = fakeDb()
    const res = await planLidarTiles(db, { sleep: noSleep, readPoints: only([inA, inB, inB]), loadTiles: loader([]), maxNewTiles: 1 })
    expect(res.queued).toBe(1)
    expect(res.deferred).toBe(1)
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('spends the cap on the highest-priority tile across counties, not registry order', async () => {
    const { db, upserts } = fakeDb()
    const iredellTile: VpcTile = { name: 'I', bbox: [-80.95, 35.6, -80.9, 35.65], href: 'http://x/I.laz' }
    const res = await planLidarTiles(db, {
      sleep: noSleep,
      readPoints: async (t) => (t === 'opportunities' ? [{ lat: 35.62, lng: -80.92 }, { lat: 35.62, lng: -80.92 }, inA] : []),
      loadTiles: async (ds) => (ds.county === 'Iredell' ? [iredellTile] : ds.county === 'Mecklenburg' ? [tileA] : []),
      maxNewTiles: 1,
    })
    expect(res.queued).toBe(1)
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['I'])
  })

  it('only plans registered datasets whose extent holds the point', async () => {
    const { db } = fakeDb()
    const calls: string[] = []
    await planLidarTiles(db, { readPoints: async (t) => (t === 'leads' ? [inA] : []), loadTiles: loader(calls), sleep: noSleep })
    expect(calls.sort()).toEqual(['Gaston', 'Mecklenburg'])
  })

  it('points outside every registered extent never download an index', async () => {
    const { db, rows } = fakeDb()
    const calls: string[] = []
    const res = await planLidarTiles(db, { sleep: noSleep, readPoints: only([{ lat: 34.0, lng: -80.9 }]), loadTiles: loader(calls) }) // SC
    expect(calls).toEqual([])
    expect(res.queued).toBe(0)
    expect(rows.size).toBe(0)
  })

  it('keeps what was inserted when a later county fails; counts only inserted rows', async () => {
    const { db, rows } = fakeDb()
    const res = await planLidarTiles(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: async (ds) => { if (ds.county === 'Mecklenburg') return [tileA]; throw new Error('timeout') } })
    expect(rows.size).toBe(1)
    expect(res.queued).toBe(1)
  })

  it('one failing county index is reported, the rest still queue', async () => {
    const { db } = fakeDb()
    const res = await planLidarTiles(db, {
      sleep: noSleep,
      readPoints: only([inA]),
      loadTiles: async (ds) => { if (ds.county === 'Gaston') throw new Error('HTTP 503'); return ds.county === 'Mecklenburg' ? [tileA] : [] },
    })
    expect(res.queued).toBe(1)
    expect(res.errors.join()).toMatch(/Gaston: HTTP 503/)
  })
})

describe('county tile indexes', () => {
  /** An index cache in memory, plus a clock that only the planner's own waits move. */
  function rig(seed: Record<string, VpcTile[]> = {}, age = 0) {
    let t = 1_000_000_000_000
    const store = new Map(Object.entries(seed).map(([k, tiles]) => [k, { tiles, fetchedAt: t - age }]))
    const waits: number[] = []
    const indexCache: IndexCache = {
      read: async (ds) => store.get(ds.county) ?? null,
      write: async (ds, tiles) => void store.set(ds.county, { tiles, fetchedAt: t }),
    }
    return { store, waits, indexCache, now: () => t, sleep: async (ms: number) => { waits.push(ms); t += ms } }
  }
  const response = (status: number, headers: Record<string, string> = {}, tiles: VpcTile[] = []) => ({
    ok: status === 200,
    status,
    headers: { get: (k: string) => headers[k] ?? null },
    json: async () => ({
      features: tiles.map((t) => ({ id: t.name, bbox: [t.bbox[0], t.bbox[1], 0, t.bbox[2], t.bbox[3], 1], properties: { 'proj:wkt2': 'North Carolina (ftUS)' }, assets: { data: { href: `./LAZ/${t.name}.laz` } } })),
    }),
  }) as any

  it('429 then success: waits as long as Retry-After says, one request at a time', async () => {
    const { db, upserts } = fakeDb()
    const r = rig()
    let inFlight = 0, most = 0, mecklenburg = 0
    const fetchImpl = async (url: any) => {
      most = Math.max(most, ++inFlight)
      await Promise.resolve()
      inFlight--
      if (!String(url).includes('Mecklenburg')) return response(200)
      return ++mecklenburg === 1 ? response(429, { 'retry-after': '60' }) : response(200, {}, [tileA])
    }
    const res = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, fetchImpl as any, ms) })
    expect(res.errors).toEqual([])
    expect(res.queued).toBe(1)
    expect(most).toBe(1)
    expect(Math.max(...r.waits)).toBeGreaterThanOrEqual(58_000)
    expect(upserts.flat()[0].tile_name).toBe('A')
    expect(r.store.has('Mecklenburg')).toBe(true)
  })

  it('a timeout is tried four times, then the run is told why; the next run still wants the address', async () => {
    const { db, rows } = fakeDb()
    const r = rig()
    let tries = 0
    const down = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: async (ds) => { if (ds.county === 'Mecklenburg') { tries++; throw new Error('The operation was aborted due to timeout') } return [] } })
    expect(tries).toBe(4)
    expect(down.errors).toEqual(['Mecklenburg: The operation was aborted due to timeout'])
    expect(rows.size).toBe(0)
    const later = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: loader([]) })
    expect(later.queued).toBe(1)
  })

  it('a Retry-After longer than the run stops all asking', async () => {
    const { db } = fakeDb()
    const r = rig()
    let asked = 0
    const res = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, (async () => { asked++; return response(429, { 'retry-after': '3600' }) }) as any, ms) })
    expect(asked).toBe(1)
    expect(res.errors).toHaveLength(2)
    expect(res.errors.join()).toMatch(/out of time/)
  })

  it('a 404 is not retried', async () => {
    const { db } = fakeDb()
    let asked = 0
    await planLidarTiles(db, { ...rig(), readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, (async () => { asked++; return response(404) }) as any, ms) })
    expect(asked).toBe(2) // Gaston and Mecklenburg, once each
  })

  it('a cached index is used without asking USGS, and covered addresses read nothing at all', async () => {
    const { db } = fakeDb()
    const r = rig({ Mecklenburg: [tileA], Gaston: [] })
    const never = async () => { throw new Error('asked USGS') }
    const first = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: never })
    expect(first).toMatchObject({ queued: 1, errors: [], warnings: [] })
    let reads = 0
    const second = await planLidarTiles(db, { readPoints: only([inA]), loadTiles: never, indexCache: { read: async () => { reads++; return null }, write: async () => {} } })
    expect(second).toMatchObject({ queued: 0, errors: [] })
    expect(reads).toBe(0)
  })

  it('an old copy is refreshed once, and stays in use when the refresh fails', async () => {
    const { db } = fakeDb()
    const r = rig({ Mecklenburg: [tileA], Gaston: [] }, 31 * 86_400_000)
    const calls: string[] = []
    const res = await planLidarTiles(db, { ...r, readPoints: only([inA]), loadTiles: async (ds) => { calls.push(ds.county); throw new Error('index HTTP 429') } })
    expect(calls).toHaveLength(2)
    expect(res.queued).toBe(1)
    expect(res.errors).toEqual([])
    expect(res.warnings.join()).toMatch(/using the old index copy/)
  })

  it('no coordinate reaches the messages', async () => {
    const { db } = fakeDb()
    const res = await planLidarTiles(db, { ...rig(), readPoints: only([inA]), loadTiles: async () => { throw new Error('index HTTP 429') } })
    expect(res.errors.length).toBeGreaterThan(0)
    expect([...res.errors, ...res.warnings].join()).not.toMatch(/35\.0|80\.9/)
  })

  it('reads every company and every age of row', async () => {
    const used: string[] = []
    const chain: any = new Proxy({}, { get: (_t, k: string) => (k === 'range' ? async () => ({ data: [{ lat: 35.05, lng: -80.95 }], error: null }) : () => { used.push(k); return chain }) })
    for (const table of ['opportunities', 'roof_measurements', 'leads']) {
      expect(await readPlanPoints({ from: () => chain } as any, table)).toEqual([inA])
    }
    expect(used.filter((k) => k === 'eq' || k === 'gte' || k === 'in')).toEqual([])
  })
})

describe('roof measure load notices (display only)', () => {
  it('badge', () => {
    expect(lidarBadgeNote(true).long).toBe('Lidar used')
    expect(lidarBadgeNote(false).long).toBe('Satellite used')
    expect(lidarBadgeNote(null).long).toBe('Reference only — not applied')
    expect(lidarBadgeNote(false, true).long).toBe('Satellite used: laser data not loaded yet')
    expect(lidarBadgeNote(true, true).long).toBe('Lidar used')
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
