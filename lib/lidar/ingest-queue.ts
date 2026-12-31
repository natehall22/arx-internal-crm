/**
 * The lidar tile queue (`lidar_tiles`) — one implementation for both workers:
 * scripts/lidar-ingest.ts running with the service key, and the GitHub Actions runner,
 * which never holds the service key and reaches these through /api/cron/lidar-ingest.
 */
import { gunzipSync, gzipSync } from 'node:zlib'
import type { SupabaseClient } from '@supabase/supabase-js'
import { LIDAR_BUILDINGS_BUCKET, NC_LIDAR_DATASETS, lidarStoragePath, lidarTileId, type LidarDataset } from './sources'

export type LidarTileRow = {
  id: string
  dataset: string
  tile_name: string
  source_url: string
  attempts: number
  priority: number
}

export const MAX_TILE_ATTEMPTS = 3
/** A tile stuck in `processing` this long belongs to a worker that died — hand it out again. */
const STALE_PROCESSING_MS = 30 * 60 * 1000
/** A tile that used up its tries gets one more each day: USGS throttling must not lose an address for good. */
const GIVEN_UP_RETRY_MS = 24 * 60 * 60 * 1000

/** Atomically take the highest-priority tile that still needs work. */
export async function claimNextTile(db: SupabaseClient): Promise<LidarTileRow | null> {
  const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS).toISOString()
  const dayBefore = new Date(Date.now() - GIVEN_UP_RETRY_MS).toISOString()
  const { data } = await db
    .from('lidar_tiles')
    .select('id, dataset, tile_name, source_url, attempts, priority, status, updated_at')
    .or(
      `and(status.in.(pending,failed),attempts.lt.${MAX_TILE_ATTEMPTS}),` +
        `and(status.eq.processing,updated_at.lt.${staleBefore},attempts.lt.${MAX_TILE_ATTEMPTS}),` +
        `and(status.in.(failed,processing),updated_at.lt.${dayBefore})`
    )
    .order('priority', { ascending: false })
    .limit(10)
  for (const row of data ?? []) {
    // Conditional update on the status we read: two workers can't both win the same tile.
    const { data: got } = await db
      .from('lidar_tiles')
      .update({ status: 'processing', attempts: row.attempts + 1, updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', row.status)
      .eq('updated_at', row.updated_at)
      .select('id, dataset, tile_name, source_url, attempts, priority')
      .maybeSingle()
    if (got) return got as LidarTileRow
  }
  return null
}

/** A one-time URL the worker PUTs the encoded tile to (no size limit through our API). */
export async function createTileUploadTarget(db: SupabaseClient, tile: Pick<LidarTileRow, 'dataset' | 'tile_name'>) {
  const path = lidarStoragePath(tile.dataset, tile.tile_name)
  const { data, error } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).createSignedUploadUrl(path, { upsert: true })
  if (error || !data) throw error ?? new Error('Could not create lidar upload URL')
  return { path, signedUrl: data.signedUrl }
}

export async function completeTile(
  db: SupabaseClient,
  id: string,
  stats: { storagePath: string; totalPoints: number; buildingPoints: number; storedBytes: number }
) {
  const { error } = await db
    .from('lidar_tiles')
    .update({
      status: 'ready',
      storage_path: stats.storagePath,
      total_points: stats.totalPoints,
      building_points: stats.buildingPoints,
      stored_bytes: stats.storedBytes,
      error: null,
      processed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'processing')
  if (error) throw error
}

export async function failTile(db: SupabaseClient, id: string, message: string) {
  await db
    .from('lidar_tiles')
    .update({ status: 'failed', error: message.slice(0, 500), updated_at: new Date().toISOString() })
    .eq('id', id)
}

/** USGS rockyweb throttles per connection (~300 KB/s); 8 parallel ranges ≈ 4× faster. */
export async function downloadWithRanges(url: string, parts = 8): Promise<Uint8Array> {
  const head = await fetch(url, { method: 'HEAD' })
  const size = Number(head.headers.get('content-length'))
  if (!head.ok || !size) throw new Error(`HEAD ${head.status}`)
  const out = new Uint8Array(size)
  const chunk = Math.ceil(size / parts)
  await Promise.all(
    Array.from({ length: parts }, async (_, i) => {
      const start = i * chunk
      const end = Math.min(size, start + chunk) - 1
      for (let attempt = 1; ; attempt++) {
        try {
          const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } })
          if (r.status !== 206) throw new Error(`range HTTP ${r.status}`)
          const buf = new Uint8Array(await r.arrayBuffer())
          if (buf.length !== end - start + 1) throw new Error('short range')
          out.set(buf, start)
          return
        } catch (e) {
          if (attempt >= 4) throw e
          await new Promise((res) => setTimeout(res, 2000 * attempt))
        }
      }
    })
  )
  return out
}

// ---------------------------------------------------------------------------
// Planner — decides which tiles to queue. The ONE implementation: the `plan` command of
// scripts/lidar-ingest.ts and the hourly cron (`action: 'plan'` on /api/cron/lidar-ingest)
// both call planLidarTiles. Tile rows are shared infrastructure (no org_id): a tile is
// keyed by its dataset/tile id, so re-planning never duplicates one.
// ---------------------------------------------------------------------------

export type PlanPoint = { lat: number; lng: number }
export type VpcTile = { name: string; bbox: [number, number, number, number]; href: string }

/** Tables whose rows say "we have work near here", with how much a row counts toward a tile's priority. */
export const PLAN_POINT_SOURCES: { table: 'opportunities' | 'roof_measurements' | 'leads'; weight: number }[] = [
  { table: 'opportunities', weight: 20 },
  { table: 'roof_measurements', weight: 20 },
  { table: 'leads', weight: 1 },
]

export const DEFAULT_MAX_NEW_TILES = 200

// The county tile indexes (VPC). USGS answers 429 or stalls when asked for several at once, so they are
// downloaded one at a time, and a copy of each is kept in our own bucket so a normal hour asks USGS nothing.
const INDEX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const INDEX_REQUEST_TIMEOUT_MS = 75_000
/** All index downloading in one run; the cron route's limit is 300 s. */
const INDEX_BUDGET_MS = 200_000
/** Wait before the 2nd, 3rd and 4th try of the indexes that failed. */
const INDEX_RETRY_WAITS_MS = [5_000, 15_000, 30_000]
const INDEX_SPACING_MS = 2_000

class IndexError extends Error {
  constructor(message: string, readonly retry: boolean, readonly retryAfterMs = 0) {
    super(message)
  }
}

/** `Retry-After` is either seconds or an HTTP date. */
function retryAfterMs(header: string | null | undefined): number {
  if (!header) return 0
  const ms = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return ms > 0 ? ms : 0
}

export async function loadVpc(ds: LidarDataset, fetchImpl: typeof fetch = fetch, timeoutMs = INDEX_REQUEST_TIMEOUT_MS): Promise<VpcTile[]> {
  const res = await fetchImpl(`${ds.baseUrl}/${ds.workunit}.vpc`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) {
    throw new IndexError(`index HTTP ${res.status}`, res.status === 429 || res.status >= 500, retryAfterMs(res.headers?.get('retry-after')))
  }
  const vpc = await res.json()
  return vpc.features.map((f: any) => {
    const b = f.bbox as number[] // [minLng, minLat, minZ, maxLng, maxLat, maxZ]
    const wkt = String(f.properties?.['proj:wkt2'] ?? '')
    if (!wkt.includes('North Carolina (ftUS)')) throw new IndexError('unexpected CRS, not NC State Plane ftUS', false)
    const href = String(Object.values(f.assets as Record<string, { href: string }>)[0].href).replace(/^\.\//, '')
    return { name: String(f.id), bbox: [b[0], b[1], b[3], b[4]], href: `${ds.baseUrl}/${href}` }
  })
}

export type IndexCache = {
  read(ds: LidarDataset): Promise<{ tiles: VpcTile[]; fetchedAt: number } | null>
  write(ds: LidarDataset, tiles: VpcTile[]): Promise<void>
}

const indexPath = (ds: LidarDataset) => `_index/${ds.workunit}.json.gz`

/** Our copy of the county indexes, in the private lidar bucket. */
export function storageIndexCache(db: SupabaseClient): IndexCache {
  return {
    async read(ds) {
      const { data, error } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).download(indexPath(ds))
      if (error || !data) return null
      return JSON.parse(gunzipSync(Buffer.from(await data.arrayBuffer())).toString('utf8'))
    },
    async write(ds, tiles) {
      const body = gzipSync(JSON.stringify({ tiles, fetchedAt: Date.now() }))
      const { error } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).upload(indexPath(ds), body, { contentType: 'application/gzip', upsert: true })
      if (error) throw error
    },
  }
}

type IndexLoad = { tiles: Map<string, VpcTile[]>; failed: Map<string, string>; warnings: string[] }

/** Cached copy first. What is missing (or old) is downloaded one at a time, smallest county box first. */
async function loadIndexes(
  datasets: LidarDataset[],
  opts: {
    cache: IndexCache
    fetchTiles: (ds: LidarDataset, timeoutMs: number) => Promise<VpcTile[]>
    sleep: (ms: number) => Promise<void>
    now: () => number
  }
): Promise<IndexLoad> {
  const { cache, fetchTiles, sleep, now } = opts
  const out: IndexLoad = { tiles: new Map(), failed: new Map(), warnings: [] }
  const area = (d: LidarDataset) => (d.bbox[2] - d.bbox[0]) * (d.bbox[3] - d.bbox[1])
  const missing: LidarDataset[] = []
  const old: LidarDataset[] = []
  for (const ds of [...datasets].sort((a, b) => area(a) - area(b))) {
    const got = await cache.read(ds).catch(() => null)
    if (!got?.tiles) missing.push(ds)
    else {
      out.tiles.set(ds.workunit, got.tiles)
      if (now() - got.fetchedAt > INDEX_MAX_AGE_MS) old.push(ds)
    }
  }

  const deadline = now() + INDEX_BUDGET_MS
  let holdUntil = 0
  let asked = false
  // Rounds, not one county at a time to exhaustion: a county that always hangs must not starve the others.
  // Old copies get one try, after the missing ones; the old copy stays in use if it fails.
  let queue = [...missing, ...old]
  for (let round = 0; queue.length && round <= INDEX_RETRY_WAITS_MS.length; round++) {
    if (round) holdUntil = Math.max(holdUntil, now() + INDEX_RETRY_WAITS_MS[round - 1])
    const again: LidarDataset[] = []
    for (const ds of queue) {
      const wait = Math.max(holdUntil - now(), asked ? INDEX_SPACING_MS : 0)
      if (deadline - now() - wait < 5_000) {
        if (!out.failed.has(ds.workunit)) out.failed.set(ds.workunit, 'index not tried, out of time this run')
        continue
      }
      if (wait > 0) await sleep(wait)
      asked = true
      try {
        const tiles = await fetchTiles(ds, Math.min(INDEX_REQUEST_TIMEOUT_MS, deadline - now()))
        out.tiles.set(ds.workunit, tiles)
        out.failed.delete(ds.workunit)
        await cache.write(ds, tiles).catch((e: any) => out.warnings.push(`${ds.county} index copy not saved: ${e?.message ?? e}`))
      } catch (e: any) {
        out.failed.set(ds.workunit, String(e?.message ?? e))
        // Retry-After is the server speaking, so it holds back every county.
        if (e?.retryAfterMs) holdUntil = Math.max(holdUntil, now() + e.retryAfterMs)
        if (e?.retry !== false && !out.tiles.has(ds.workunit)) again.push(ds)
      }
    }
    queue = again
  }
  for (const ds of old) {
    const why = out.failed.get(ds.workunit)
    if (why) out.warnings.push(`${ds.county}: using the old index copy (${why})`)
    out.failed.delete(ds.workunit)
  }
  return out
}

export function tileContains(bbox: [number, number, number, number], p: PlanPoint): boolean {
  return bbox[0] <= p.lng && p.lng <= bbox[2] && bbox[1] <= p.lat && p.lat <= bbox[3]
}

/** Pure: the `lidar_tiles` rows one dataset should have, given the points that need coverage. */
export function planRowsForDataset(
  ds: LidarDataset,
  tiles: VpcTile[],
  points: { pts: PlanPoint[]; weight: number }[],
  opts: { allTiles?: boolean } = {}
) {
  const score = new Map<string, number>()
  for (const { pts, weight } of points) {
    for (const p of pts) {
      const t = tiles.find((t) => tileContains(t.bbox, p))
      if (t) score.set(t.name, (score.get(t.name) || 0) + weight)
    }
  }
  return tiles
    .filter((t) => opts.allTiles || score.has(t.name))
    .map((t) => ({
      id: lidarTileId(ds.workunit, t.name), dataset: ds.workunit, tile_name: t.name, source_url: t.href,
      min_lng: t.bbox[0], min_lat: t.bbox[1], max_lng: t.bbox[2], max_lat: t.bbox[3],
      collected_end: ds.collectedEnd, priority: score.get(t.name) || 0,
    }))
}

/** Paged read of the lat/lng of every row, from every company. */
export async function readPlanPoints(db: SupabaseClient, table: string): Promise<PlanPoint[]> {
  const out: PlanPoint[] = []
  for (let from = 0; ; from += 1000) {
    // org-scope-ok: lidar tiles are shared infrastructure keyed by tile id; the planner reads positions only, from every company, and returns no row data
    const { data, error } = await db.from(table).select('lat, lng').not('lat', 'is', null).not('lng', 'is', null).order('id').range(from, from + 999)
    if (error) throw error
    out.push(...(data as any[]).map((r) => ({ lat: Number(r.lat), lng: Number(r.lng) })))
    if (!data || data.length < 1000) break
  }
  return out
}

export type PlanResult = {
  /** Tile rows that did not exist before and were inserted. */
  queued: number
  /** Tiles that would be wanted but were left for a later run because of maxNewTiles. */
  deferred: number
  perCounty: { county: string; tiles: number; wanted: number; queued: number }[]
  /** A wanted address could not be planned (the run must end red). County and table names only: logs are public. */
  errors: string[]
  /** Worth reading, nothing was lost. */
  warnings: string[]
}

export type PlanOptions = {
  counties?: string[]
  allTiles?: boolean
  /** Most NEW tile rows one call inserts, highest priority first. */
  maxNewTiles?: number
  /** Test seams. */
  loadTiles?: (ds: LidarDataset, timeoutMs: number) => Promise<VpcTile[]>
  readPoints?: (table: string) => Promise<PlanPoint[]>
  indexCache?: IndexCache
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/**
 * Queue the tiles that hold our opportunities / measurements / leads. Idempotent: rows go in with
 * ignoreDuplicates, so a tile that is already pending/processing/ready/failed is never reset, and the
 * tile index (VPC) is only needed for points that no existing tile row already covers.
 * EVERY row is read, not a recent window: an address whose planning failed stays wanted until it is covered.
 * Only tiles of the registered datasets (lib/lidar/sources.ts) can ever be queued.
 */
export async function planLidarTiles(db: SupabaseClient, opts: PlanOptions = {}): Promise<PlanResult> {
  const wanted = opts.counties?.map((s) => s.trim().toLowerCase())
  let datasets = NC_LIDAR_DATASETS.filter((d) => !wanted || wanted.includes(d.county.toLowerCase()))
  const read = opts.readPoints ?? ((t: string) => readPlanPoints(db, t))
  const result: PlanResult = { queued: 0, deferred: 0, perCounty: [], errors: [], warnings: [] }

  const sources: { pts: PlanPoint[]; weight: number }[] = []
  for (const s of PLAN_POINT_SOURCES) {
    try {
      sources.push({ pts: await read(s.table), weight: s.weight })
    } catch (e: any) {
      result.errors.push(`${s.table}: ${e?.message ?? e}`)
    }
  }

  // Points an existing tile row already covers need no tile index at all (the common hourly case).
  let uncovered = sources
  if (!opts.allTiles) {
    const boxes: [number, number, number, number][] = []
    // Paged: one read stops at 1,000 rows.
    for (let from = 0; ; from += 1000) {
      // org-scope-ok: shared tile registry, no company data
      const { data: known, error } = await db.from('lidar_tiles').select('min_lng, min_lat, max_lng, max_lat').order('id').range(from, from + 999)
      if (error) result.errors.push(`lidar_tiles: ${error.message}`)
      boxes.push(...(known ?? []).map((k: any) => [k.min_lng, k.min_lat, k.max_lng, k.max_lat] as [number, number, number, number]))
      if (!known || known.length < 1000) break
    }
    uncovered = sources.map((s) => ({ ...s, pts: s.pts.filter((p) => !boxes.some((b) => tileContains(b, p))) }))
    // Only datasets whose extent holds an uncovered point are worth a tile-index download: points outside
    // every registered area (SC, other counties) never trigger one.
    datasets = datasets.filter((ds) => uncovered.some((s) => s.pts.some((p) => tileContains(ds.bbox, p))))
    if (datasets.length === 0) return result
  }

  const loaded = await loadIndexes(datasets, {
    cache: opts.indexCache ?? storageIndexCache(db),
    fetchTiles: opts.loadTiles ?? ((ds, timeoutMs) => loadVpc(ds, fetch, timeoutMs)),
    sleep: opts.sleep ?? ((ms) => new Promise((res) => setTimeout(res, ms))),
    now: opts.now ?? Date.now,
  })
  result.warnings.push(...loaded.warnings)
  // First work out what each dataset still needs, then spend the cap on the highest-priority datasets first.
  type Planned = { ds: LidarDataset; entry: PlanResult['perCounty'][number]; added: ReturnType<typeof planRowsForDataset> }
  const planned: Planned[] = []
  for (const ds of datasets) {
    const tiles = loaded.tiles.get(ds.workunit)
    if (!tiles) {
      result.errors.push(`${ds.county}: ${loaded.failed.get(ds.workunit)}`)
      continue
    }
    const rows = planRowsForDataset(ds, tiles, uncovered, { allTiles: opts.allTiles })
    // Which of these already exist — so the cap only spends on new tiles.
    const have = new Set<string>()
    let lookupFailed = false
    for (let j = 0; j < rows.length; j += 200) {
      // org-scope-ok: shared tile registry keyed by tile id, no company data
      const { data, error } = await db.from('lidar_tiles').select('id').in('id', rows.slice(j, j + 200).map((r) => r.id))
      if (error) { result.errors.push(`${ds.county} lookup: ${error.message}`); lookupFailed = true; break }
      for (const r of data ?? []) have.add((r as any).id)
    }
    const entry = { county: ds.county, tiles: tiles.length, wanted: rows.length, queued: 0 }
    result.perCounty.push(entry)
    if (lookupFailed) continue
    planned.push({ ds, entry, added: rows.filter((r) => !have.has(r.id)).sort((x, y) => y.priority - x.priority) })
  }
  planned.sort((x, y) => (y.added[0]?.priority ?? -1) - (x.added[0]?.priority ?? -1))

  let room = opts.maxNewTiles ?? Infinity
  for (const { ds, entry, added } of planned) {
    const take = added.slice(0, Math.max(0, room))
    result.deferred += added.length - take.length
    // Insert per dataset as planned, so a timeout later still keeps what was found. Rows come back only when
    // actually inserted (ignoreDuplicates), so a race with another planner is not counted twice.
    for (let j = 0; j < take.length; j += 500) {
      const { data, error } = await db
        .from('lidar_tiles')
        .upsert(take.slice(j, j + 500), { onConflict: 'id', ignoreDuplicates: true })
        .select('id')
      if (error) { result.errors.push(`${ds.county} insert: ${error.message}`); break }
      const n = (data ?? []).length
      entry.queued += n
      result.queued += n
      room -= n
    }
  }
  return result
}
