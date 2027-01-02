/** @jest-environment node */
import { claimNextTile, downloadIndexes, packIndex, planStep, saveIndex, unpackIndex, type PlanOptions, downloadWithRanges, failTile, tileFailureIsRed, GONE_TILE_ATTEMPTS, LEAD_WINDOW_DAYS, loadVpc, planLidarTiles, planRowsForDataset, readPlanPoints, type IndexCache, type PlanPoint, type VpcTile } from '@/lib/lidar/ingest-queue'
import { NC_LIDAR_DATASETS } from '@/lib/lidar/sources'
import { droppedSectionsNotice, lidarBadgeNote } from '@/components/roof-measure/load-notices'

const MECK = NC_LIDAR_DATASETS.find((d) => d.county === 'Mecklenburg')!
/** A real index is never empty: counties with nothing near the test points answer with this. */
const elsewhere: VpcTile = { name: 'far', bbox: [-70, 40, -69.9, 40.1], href: 'http://x/far.laz' }
const tileA: VpcTile = { name: 'A', bbox: [-81, 35, -80.9, 35.1], href: 'http://x/A.laz' }
const tileB: VpcTile = { name: 'B', bbox: [-80.9, 35, -80.8, 35.1], href: 'http://x/B.laz' }
const inA: PlanPoint = { lat: 35.05, lng: -80.95 }
const inB: PlanPoint = { lat: 35.05, lng: -80.85 }

const noSleep = async () => {}

const copies = new WeakMap<object, IndexCache>()
function memoryCache(): IndexCache {
  const store = new Map<string, { tiles: VpcTile[]; fetchedAt: number }>()
  let noTile: any = null
  return {
    read: async (ds) => store.get(ds.county) ?? null,
    write: async (ds, tiles) => void store.set(ds.county, { tiles, fetchedAt: Date.now() }),
    readNoTile: async () => noTile,
    writeNoTile: async (l) => void (noTile = l),
  }
}

/** A worker's plan step, as scripts/lidar-ingest.ts runs it: fetch the missing indexes, then plan from copies. */
async function plan(db: any, o: PlanOptions & { loadTiles?: (ds: any, ms: number) => Promise<VpcTile[]>; sleep?: (ms: number) => Promise<void> }) {
  const { loadTiles, sleep = noSleep, ...opts } = o
  const indexCache = opts.indexCache ?? copies.get(db) ?? memoryCache()
  copies.set(db, indexCache)
  return planStep(
    {
      wantedIndexes: async () => (await planLidarTiles(db, { ...opts, indexCache, indexListOnly: true })).wantedIndexes,
      saveIndex: (ds, tiles) => indexCache.write(ds, tiles),
      plan: () => planLidarTiles(db, { ...opts, indexCache }),
    },
    { fetchTiles: loadTiles, sleep, now: opts.now },
  )
}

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
        update: (patch: any) => ({ eq: async (_c: string, id: string) => { Object.assign(rows.get(id), patch); return { error: null } } }),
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
  return ds.county === 'Mecklenburg' ? [tileA, tileB] : [elsewhere]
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
  it('one deal outranks leads, and keeps only tiles that hold work', () => {
    const rows = planRowsForDataset(MECK, [tileA, tileB], [{ pts: [inA], weight: 100_000 }, { pts: [inA, inA], weight: 1 }])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: `${MECK.workunit}/A`, priority: 100_002, collected_end: MECK.collectedEnd })
  })
  it('all-tiles keeps every tile', () => {
    expect(planRowsForDataset(MECK, [tileA, tileB], [], { allTiles: true })).toHaveLength(2)
  })
})

describe('planLidarTiles', () => {
  it('queues a new deal tile once; a second run inserts nothing and reads no tile index', async () => {
    const { db, rows } = fakeDb()
    const calls: string[] = []
    const first = await plan(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: loader(calls) })
    expect(first.queued).toBe(1)
    expect(rows.size).toBe(1)
    const callsAfterFirst = calls.length
    const second = await plan(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: loader(calls) })
    expect(second.queued).toBe(0)
    expect(rows.size).toBe(1)
    expect(calls.length).toBe(callsAfterFirst) // covered by an existing tile row: no USGS index download
  })

  it('never resets an existing tile and only inserts the uncovered one', async () => {
    const existing = { id: `${MECK.workunit}/A`, status: 'ready', min_lng: -81, min_lat: 35, max_lng: -80.9, max_lat: 35.1 }
    const { db, rows, upserts } = fakeDb([existing])
    const res = await plan(db, { sleep: noSleep, readPoints: only([inA, inB]), loadTiles: loader([]) })
    expect(res.queued).toBe(1)
    expect(rows.get(existing.id).status).toBe('ready')
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('is bounded per run: highest priority first, rest deferred', async () => {
    const { db, upserts } = fakeDb()
    const res = await plan(db, { sleep: noSleep, readPoints: only([inA, inB, inB]), loadTiles: loader([]), maxNewTiles: 1 })
    expect(res.queued).toBe(1)
    expect(res.deferred).toBe(1)
    expect(upserts.flat().map((r) => r.tile_name)).toEqual(['B'])
  })

  it('spends the cap on the highest-priority tile across counties, not registry order', async () => {
    const { db, upserts } = fakeDb()
    const iredellTile: VpcTile = { name: 'I', bbox: [-80.95, 35.6, -80.9, 35.65], href: 'http://x/I.laz' }
    const res = await plan(db, {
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
    await plan(db, { readPoints: async (t) => (t === 'leads' ? [inA] : []), loadTiles: loader(calls), sleep: noSleep })
    expect(calls.sort()).toEqual(['Gaston', 'Mecklenburg'])
  })

  it('points outside every registered extent never download an index', async () => {
    const { db, rows } = fakeDb()
    const calls: string[] = []
    const res = await plan(db, { sleep: noSleep, readPoints: only([{ lat: 34.0, lng: -80.9 }]), loadTiles: loader(calls) }) // SC
    expect(calls).toEqual([])
    expect(res.queued).toBe(0)
    expect(rows.size).toBe(0)
  })

  it('keeps what was inserted when a later county fails; counts only inserted rows', async () => {
    const { db, rows } = fakeDb()
    const res = await plan(db, { sleep: noSleep, readPoints: only([inA]), loadTiles: async (ds) => { if (ds.county === 'Mecklenburg') return [tileA]; throw new Error('timeout') } })
    expect(rows.size).toBe(1)
    expect(res.queued).toBe(1)
  })

  it('one failing county index is reported, the rest still queue', async () => {
    const { db } = fakeDb()
    const res = await plan(db, {
      sleep: noSleep,
      readPoints: only([inA]),
      loadTiles: async (ds) => { if (ds.county === 'Gaston') throw new Error('HTTP 503'); return ds.county === 'Mecklenburg' ? [tileA] : [elsewhere] },
    })
    expect(res.queued).toBe(1)
    expect(res.errors).toEqual([]) // Mecklenburg has this address: said, not red
    expect(res.warnings.join()).toMatch(/Gaston index: HTTP 503/)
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
      readNoTile: async () => noTile,
      writeNoTile: async (list) => void (noTile = list),
    }
    let noTile: any = null
    return { store, waits, indexCache, now: () => t, sleep: async (ms: number) => { waits.push(ms); t += ms }, pass: (ms: number) => void (t += ms) }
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
      if (!String(url).includes('Mecklenburg')) return response(200, {}, [elsewhere])
      return ++mecklenburg === 1 ? response(429, { 'retry-after': '60' }) : response(200, {}, [tileA])
    }
    const res = await plan(db, { ...r, readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, fetchImpl as any, ms) })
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
    const down = await plan(db, { ...r, readPoints: only([inA]), loadTiles: async (ds) => { if (ds.county === 'Mecklenburg') { tries++; throw new Error('The operation was aborted due to timeout') } return [elsewhere] } })
    expect(tries).toBe(4)
    expect(down.errors).toEqual(['Mecklenburg: The operation was aborted due to timeout'])
    expect(rows.size).toBe(0)
    const later = await plan(db, { ...r, readPoints: only([inA]), loadTiles: loader([]) })
    expect(later.queued).toBe(1)
  })

  it('a Retry-After longer than the run stops all asking', async () => {
    const { db } = fakeDb()
    const r = rig()
    let asked = 0
    const res = await plan(db, { ...r, readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, (async () => { asked++; return response(429, { 'retry-after': '3600' }) }) as any, ms) })
    expect(asked).toBe(1)
    expect(res.errors).toHaveLength(2)
    expect(res.errors.join()).toMatch(/out of time/)
  })

  it('a 404 is not retried', async () => {
    const { db } = fakeDb()
    let asked = 0
    await plan(db, { ...rig(), readPoints: only([inA]), loadTiles: (ds, ms) => loadVpc(ds, (async () => { asked++; return response(404) }) as any, ms) })
    expect(asked).toBe(2) // Gaston and Mecklenburg, once each
  })

  it('a cached index is used without asking USGS, and covered addresses read nothing at all', async () => {
    const { db } = fakeDb()
    const r = rig({ Mecklenburg: [tileA], Gaston: [elsewhere] })
    const never = async () => { throw new Error('asked USGS') }
    const first = await plan(db, { ...r, readPoints: only([inA]), loadTiles: never })
    expect(first).toMatchObject({ queued: 1, errors: [], warnings: [] })
    let reads = 0
    const second = await plan(db, { readPoints: only([inA]), loadTiles: never, indexCache: { read: async () => { reads++; return null }, write: async () => {}, readNoTile: async () => { reads++; return null }, writeNoTile: async () => {} } })
    expect(second).toMatchObject({ queued: 0, errors: [] })
    expect(reads).toBe(0)
  })

  it('an old copy that cannot be refreshed stays in use when the refresh fails', async () => {
    const { db } = fakeDb()
    const r = rig({ Mecklenburg: [tileA], Gaston: [elsewhere] }, 31 * 86_400_000)
    const calls: string[] = []
    const res = await plan(db, { ...r, readPoints: only([inA]), loadTiles: async (ds) => { calls.push(ds.county); throw new Error('index HTTP 429') } })
    expect(calls).toHaveLength(8) // four tries each
    expect(res.queued).toBe(1)
    expect(res.errors).toEqual([])
    expect(res.warnings.join()).toMatch(/Mecklenburg index: index HTTP 429/)
  })

  it('no coordinate reaches the messages', async () => {
    const { db } = fakeDb()
    const res = await plan(db, { ...rig(), readPoints: only([inA]), loadTiles: async () => { throw new Error('index HTTP 429') } })
    expect(res.errors.length).toBeGreaterThan(0)
    expect([...res.errors, ...res.warnings].join()).not.toMatch(/35\.0|80\.9/)
  })

  it('reads every company, and every age of deal and measurement', async () => {
    const used: string[] = []
    const chain: any = new Proxy({}, { get: (_t, k: string) => (k === 'range' ? async () => ({ data: [{ lat: 35.05, lng: -80.95 }], error: null }) : () => { used.push(k); return chain }) })
    for (const table of ['opportunities', 'roof_measurements', 'leads']) {
      expect(await readPlanPoints({ from: () => chain } as any, table)).toEqual([inA])
    }
    expect(used.filter((k) => k === 'eq' || k === 'gte' || k === 'in')).toEqual([])
  })
})

describe('deals first, and no old lead backlog', () => {
  const cab: VpcTile[] = Array.from({ length: 199 }, (_, i) => {
    const lng = -80.44 + i * 0.0008
    return { name: `C${i}`, bbox: [lng, 35.4, lng + 0.0005, 35.401] as [number, number, number, number], href: 'http://x/c.laz' }
  })
  const leads = cab.flatMap((t) => [0, 1, 2].map(() => ({ lat: 35.4005, lng: t.bbox[0] + 0.0002 })))
  const gastonTile: VpcTile = { name: 'G', bbox: [-81.3, 35.2, -81.2, 35.3], href: 'http://x/g.laz' }
  const deal: PlanPoint = { lat: 35.25, lng: -81.25 }
  const loadTiles = async (ds: any) => (ds.county === 'Cabarrus' ? cab : ds.county === 'Gaston' ? [gastonTile] : [elsewhere])

  it('a deal in Gaston is queued before 199 lead-only Cabarrus tiles', async () => {
    const { db, upserts } = fakeDb()
    const res = await plan(db, { sleep: noSleep, loadTiles, maxNewTiles: 199, readPoints: async (t) => (t === 'leads' ? leads : t === 'opportunities' ? [deal] : []) })
    expect(res.queued).toBe(199)
    expect(res.deferred).toBe(1)
    expect(upserts.flat()[0].tile_name).toBe('G')
  })

  it('a deal on a waiting tile raises it; the retry clock is left alone', async () => {
    const waiting = { id: `${MECK.workunit}/A`, status: 'failed', priority: 40, updated_at: 'then', min_lng: -81, min_lat: 35, max_lng: -80.9, max_lat: 35.1 }
    const ready = { ...waiting, id: `${MECK.workunit}/B`, status: 'ready', min_lng: -80.9, max_lng: -80.8 }
    const { db, rows } = fakeDb([waiting, ready])
    await plan(db, { readPoints: async (t) => (t === 'opportunities' ? [inA, inB] : []) })
    expect(rows.get(waiting.id)).toMatchObject({ priority: 100_000, updated_at: 'then' })
    expect(rows.get(ready.id).priority).toBe(40)
  })

  it('asks for leads made in the last 14 days, and every deal and measurement', async () => {
    const { db } = fakeDb()
    const asked: Record<string, Date | undefined> = {}
    const at = Date.parse('2026-12-31T00:00:00Z')
    await plan(db, { now: () => at, readPoints: async (t, since) => { asked[t] = since; return [] } })
    expect(LEAD_WINDOW_DAYS).toBe(14)
    expect(asked).toEqual({ opportunities: undefined, roof_measurements: undefined, leads: new Date('2026-12-17T00:00:00Z') })
  })
})

describe('county indexes that hang, come back empty or have no tile', () => {
  function world(hanging: string[]) {
    let t = 1_000_000_000_000
    const store = new Map<string, { tiles: VpcTile[]; fetchedAt: number }>()
    let noTile: any = null
    const asked: string[] = []
    return {
      asked,
      store,
      pass: (ms: number) => void (t += ms),
      opts: {
        now: () => t,
        sleep: async (ms: number) => void (t += ms),
        indexCache: {
          read: async (ds: any) => store.get(ds.county) ?? null,
          write: async (ds: any, tiles: VpcTile[]) => void store.set(ds.county, { tiles, fetchedAt: t }),
          readNoTile: async () => noTile,
          writeNoTile: async (l: any) => void (noTile = l),
        } as IndexCache,
        loadTiles: async (ds: any, timeoutMs: number) => {
          asked.push(ds.county)
          if (hanging.includes(ds.county)) { t += timeoutMs; throw new Error('timeout') }
          t += 10_000
          return ds.county === 'Mecklenburg' ? [tileA] : [elsewhere]
        },
      },
    }
  }

  it('three hanging counties do not block Mecklenburg', async () => {
    const hanging = ['Cabarrus', 'Rowan', 'Iredell']
    const w = world(hanging)
    const deals: PlanPoint[] = [{ lat: 35.4, lng: -80.5 }, { lat: 35.7, lng: -80.4 }, { lat: 35.9, lng: -80.8 }, inA]
    const read = async (t: string) => (t === 'opportunities' ? deals : [])
    const { db, rows } = fakeDb()
    await plan(db, { ...w.opts, readPoints: read })
    w.pass(3_600_000)
    await plan(db, { ...w.opts, readPoints: read })
    expect(rows.has(`${MECK.workunit}/A`)).toBe(true)
  })

  it('indexes that all take 32 s are all saved after enough runs', async () => {
    let at = 1_000_000_000_000
    const w = world([])
    const slow = async (_ds: any, timeoutMs: number) => {
      at += Math.min(timeoutMs, 32_000)
      if (timeoutMs < 32_000) throw new Error('timeout')
      return [elsewhere]
    }
    const everywhere = NC_LIDAR_DATASETS.map((d) => ({ lat: (d.bbox[1] + d.bbox[3]) / 2, lng: (d.bbox[0] + d.bbox[2]) / 2 }))
    const { db } = fakeDb()
    for (let run = 0; run < 24; run++) {
      await plan(db, { ...w.opts, now: () => at, sleep: async (ms) => void (at += ms), loadTiles: slow, readPoints: only(everywhere) })
      at += 3_600_000
    }
    expect(w.store.size).toBe(NC_LIDAR_DATASETS.length)
  })

  it('counties with a deal are asked before counties with only leads', async () => {
    const w = world([])
    const { db } = fakeDb()
    await plan(db, { ...w.opts, readPoints: async (t) => (t === 'leads' ? [{ lat: 35.9, lng: -80.2 }] : t === 'opportunities' ? [inA] : []) })
    expect(w.asked.indexOf('Davidson')).toBe(w.asked.length - 1)
  })

  it('an empty index is not kept, and the run says so', async () => {
    const w = world([])
    const { db } = fakeDb()
    const res = await plan(db, { ...w.opts, loadTiles: async () => [], readPoints: only([inA]) })
    expect(w.store.size).toBe(0)
    expect(res.errors.join()).toMatch(/index came back empty/)
  })

  it('a point with no tile in any index is not looked up again', async () => {
    const w = world([])
    const { db } = fakeDb()
    const nowhere = only([{ lat: 35.2, lng: -80.95 }])
    await plan(db, { ...w.opts, readPoints: nowhere })
    let reads = 0
    const res = await plan(db, { ...w.opts, readPoints: nowhere, indexCache: { ...w.opts.indexCache, read: async () => { reads++; return null } } })
    expect(reads).toBe(0)
    expect(res.errors).toEqual([])
  })
})

describe('tile queue and downloads', () => {
  /** Records the claim filter and the writes. */
  function queueDb(readError: string | null) {
    const seen = { or: '', patches: [] as any[] }
    const chain: any = {
      select: () => chain, order: () => chain, eq: () => chain,
      or: (f: string) => { seen.or = f; return chain },
      limit: async () => ({ data: readError ? null : [], error: readError ? { message: readError } : null }),
      update: (p: any) => { seen.patches.push(p); return chain },
      then: (res: any) => res({ error: null }),
    }
    return { db: { from: () => chain } as any, seen }
  }

  it('a failed claim read throws instead of looking like an empty queue', async () => {
    await expect(claimNextTile(queueDb('boom').db)).rejects.toThrow('claim read: boom')
  })

  it('a failed tile waits before it can be claimed again; a gone one never is', async () => {
    const { db, seen } = queueDb(null)
    await claimNextTile(db)
    expect(seen.or).toMatch(/and\(status\.eq\.failed,attempts\.lt\.3,updated_at\.lt\./)
    expect(seen.or).not.toMatch(/status\.in\.\(pending,failed\)/)
    expect(seen.or).toContain(`attempts.lt.${GONE_TILE_ATTEMPTS},updated_at.lt.`)
    await failTile(db, 'x', 'USGS HTTP 404')
    await failTile(db, 'x', 'upload HTTP 404')
    await failTile(db, 'x', 'USGS HTTP 429')
    expect(seen.patches.map((p) => p.attempts)).toEqual([GONE_TILE_ATTEMPTS, undefined, undefined])
  })

  it('a tile just found gone ends the run red; an early ordinary failure does not', () => {
    expect(tileFailureIsRed(1, 'USGS HTTP 404')).toBe(true)
    expect(tileFailureIsRed(1, 'USGS HTTP 429')).toBe(false)
    expect(tileFailureIsRed(3, 'USGS HTTP 429')).toBe(true)
  })

  it('retries the size request, waits as told, and asks for 4 ranges at most', async () => {
    const waits: number[] = []
    let heads = 0, inFlight = 0, most = 0
    const real = global.fetch
    global.fetch = (async (_u: string, init: any) => {
      const reply = (status: number, headers: Record<string, string>, body = new Uint8Array(0)) => ({ status, headers: { get: (k: string) => headers[k] ?? null }, arrayBuffer: async () => body.buffer })
      if (init.method === 'HEAD') return ++heads === 1 ? reply(429, { 'retry-after': '30' }) : reply(200, { 'content-length': '16' })
      most = Math.max(most, ++inFlight)
      await Promise.resolve()
      inFlight--
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range)!
      return reply(206, {}, new Uint8Array(Number(b) - Number(a) + 1).fill(7))
    }) as any
    try {
      const out = await downloadWithRanges('http://x/t.laz', undefined, async (ms) => void waits.push(ms))
      expect(out).toEqual(new Uint8Array(16).fill(7))
    } finally {
      global.fetch = real
    }
    expect(heads).toBe(2)
    expect(most).toBe(4)
    expect(Math.max(...waits)).toBeGreaterThan(25_000)
  })
})

describe('indexes come from the worker, never from the route', () => {
  const cab = NC_LIDAR_DATASETS.find((d) => d.county === 'Cabarrus')!
  const good = (name: string, dx = 0): VpcTile => ({ name, bbox: [-80.6 + dx, 35.3, -80.59 + dx, 35.31], href: `${cab.baseUrl}/LAZ/${name}.laz` })

  it('planning uses saved copies only: no request leaves it, and a missing copy is said', async () => {
    const real = global.fetch
    const spy = jest.fn(async () => { throw new Error('asked') })
    global.fetch = spy as any
    try {
      const { db, rows } = fakeDb()
      const res = await planLidarTiles(db, { indexCache: memoryCache(), readPoints: only([inA]) })
      expect(res.errors).toEqual(['Mecklenburg: no saved tile index yet', 'Gaston: no saved tile index yet'])
      expect(res.wantedIndexes.sort()).toEqual(['NC_Phase4_Gaston_2016', 'NC_Phase4_Mecklenburg_2016'])
      expect(rows.size).toBe(0)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      global.fetch = real
    }
  })

  it('asking for the list writes nothing', async () => {
    const waiting = { id: 'x', status: 'pending', priority: 0, min_lng: -81, min_lat: 35, max_lng: -80.9, max_lat: 35.1 }
    const { db, rows, upserts } = fakeDb([waiting])
    await planLidarTiles(db, { indexListOnly: true, indexCache: memoryCache(), readPoints: only([inA, inB]) })
    expect(rows.get('x').priority).toBe(0)
    expect(upserts).toEqual([])
  })

  it('refuses a foreign address, an unknown county, an empty list, a bad box, a path in a name', async () => {
    const cache = memoryCache()
    const bad = (t: Partial<VpcTile>) => saveIndex(cache, cab.workunit, [{ ...good('A'), ...t }])
    for (const href of ['https://evil.example/A.laz', `${cab.baseUrl}.evil.example/A.laz`, `${cab.baseUrl}/../other/A.laz`, `${cab.baseUrl}/%2e%2e/A.laz`]) {
      expect(await bad({ href })).toMatch(/bad name or address/)
    }
    expect(await saveIndex(cache, 'NC_Phase4_Wake_2016', [good('A')])).toBe('unknown county')
    expect(await saveIndex(cache, cab.workunit, [])).toBe('empty tile list')
    expect(await saveIndex(cache, cab.workunit, unpackIndex('not gzip'))).toBe('empty tile list')
    expect(await bad({ bbox: [-70, 40, -69.9, 40.1] })).toMatch(/box/)
    expect(await bad({ bbox: [-80.8, 35.2, -80.3, 35.5] })).toMatch(/box/)
    expect(await bad({ name: '../x' })).toMatch(/name/)
    expect(await cache.read(cab)).toBeNull()
  })

  it('skips a tile with a bad box and keeps the rest; refuses the list when a quarter are bad', async () => {
    const many = Array.from({ length: 1200 }, (_, i) => good(`T${i}`, i * 0.0001))
    const outside: VpcTile = { ...good('out'), bbox: [-70, 40, -69.99, 40.01] }
    const cache = memoryCache()
    let skipped = 0
    expect(await saveIndex(cache, cab.workunit, [...many, outside], (n) => (skipped = n))).toBeNull()
    expect((await cache.read(cab))!.tiles).toHaveLength(1200)
    expect(skipped).toBe(1)
    const quarter = [good('a'), good('b'), good('c'), outside]
    const empty = memoryCache()
    expect(await saveIndex(empty, cab.workunit, quarter)).toBe('1 of 4 tiles have a bad box')
    expect(await empty.read(cab)).toBeNull()
    expect(await saveIndex(empty, cab.workunit, [...many, { ...outside, href: 'https://evil.example/x.laz' }])).toMatch(/address/)
  })

  it('sends a save that failed on the way twice more, and says how many tiles were skipped', async () => {
    let sent = 0
    const res = await planStep(
      {
        wantedIndexes: async () => [cab.workunit],
        saveIndex: async () => { if (++sent < 3) throw Object.assign(new Error('index HTTP 502'), { retry: true }); return 2 },
        plan: async () => ({ queued: 1, deferred: 0, errors: [] }),
      },
      { fetchTiles: async () => [good('A')], sleep: noSleep },
    )
    expect(sent).toBe(3)
    expect(res.errors).toEqual([])
    expect(res.warnings).toEqual(['Cabarrus index: 2 tiles with a bad box skipped'])
  })

  it('never replaces a good copy with a much smaller one', async () => {
    const cache = memoryCache()
    const ten = Array.from({ length: 10 }, (_, i) => good(`T${i}`, i * 0.01))
    expect(await saveIndex(cache, cab.workunit, unpackIndex(packIndex(ten)))).toBeNull()
    expect(await saveIndex(cache, cab.workunit, ten.slice(0, 7))).toMatch(/far fewer/)
    expect((await cache.read(cab))!.tiles).toEqual(ten)
    expect(await saveIndex(cache, cab.workunit, ten.slice(0, 9))).toBeNull()
  })

  it('a county the route refuses is named in the red run and not downloaded again this run', async () => {
    let asked = 0
    const res = await planStep(
      {
        wantedIndexes: async () => [cab.workunit],
        saveIndex: async () => { throw Object.assign(new Error('index HTTP 422: far fewer tiles'), { retry: false }) },
        plan: async () => ({ queued: 0, deferred: 0, errors: ['Cabarrus: no saved tile index yet'] }),
      },
      { fetchTiles: async () => { asked++; return [good('A')] }, sleep: noSleep },
    )
    expect(asked).toBe(1)
    expect(res.errors).toEqual(['Cabarrus: index not saved: index HTTP 422: far fewer tiles'])
  })

  it('a worker that cannot get the list still plans, and ends red', async () => {
    const res = await planStep({
      wantedIndexes: async () => { throw new Error('indexes HTTP 500') },
      saveIndex: async () => {},
      plan: async () => ({ queued: 3, deferred: 0, errors: [] }),
    })
    expect(res.queued).toBe(3)
    expect(res.errors).toEqual(['index list: indexes HTTP 500'])
    expect((await downloadIndexes([], { save: async () => {} })).size).toBe(0)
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
