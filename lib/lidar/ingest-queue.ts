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
/** A failed tile waits this long, so its tries are not all burnt during one USGS bad spell. */
const FAILED_RETRY_DELAY_MS = 30 * 60 * 1000
/** A tile that used up its tries gets one more each day: USGS throttling must not lose an address for good. */
const GIVEN_UP_RETRY_MS = 24 * 60 * 60 * 1000
/** `attempts` value meaning USGS does not have the file: never hand it out again (no column for it). */
export const GONE_TILE_ATTEMPTS = 1000
const GONE_MESSAGE = /^USGS HTTP (404|410)\b/

/** Atomically take the highest-priority tile that still needs work. A failed read throws: it is not an empty queue. */
export async function claimNextTile(db: SupabaseClient): Promise<LidarTileRow | null> {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const { data, error } = await db
    .from('lidar_tiles')
    .select('id, dataset, tile_name, source_url, attempts, priority, status, updated_at')
    .or(
      `and(status.eq.pending,attempts.lt.${MAX_TILE_ATTEMPTS}),` +
        `and(status.eq.failed,attempts.lt.${MAX_TILE_ATTEMPTS},updated_at.lt.${ago(FAILED_RETRY_DELAY_MS)}),` +
        `and(status.eq.processing,attempts.lt.${MAX_TILE_ATTEMPTS},updated_at.lt.${ago(STALE_PROCESSING_MS)}),` +
        `and(status.in.(failed,processing),attempts.lt.${GONE_TILE_ATTEMPTS},updated_at.lt.${ago(GIVEN_UP_RETRY_MS)})`
    )
    .order('priority', { ascending: false })
    .limit(10)
  if (error) throw new Error(`claim read: ${error.message}`)
  for (const row of data ?? []) {
    // Conditional update on the status we read: two workers can't both win the same tile.
    const { data: got, error: takeError } = await db
      .from('lidar_tiles')
      .update({ status: 'processing', attempts: row.attempts + 1, updated_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', row.status)
      .eq('updated_at', row.updated_at)
      .select('id, dataset, tile_name, source_url, attempts, priority')
      .maybeSingle()
    if (takeError) throw new Error(`claim write: ${takeError.message}`)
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

/** A tile that will not fix itself soon ends the run red: just found gone (never claimed again), or out of tries. */
export function tileFailureIsRed(attempts: number, message: string): boolean {
  return GONE_MESSAGE.test(message) || attempts >= MAX_TILE_ATTEMPTS
}

export async function failTile(db: SupabaseClient, id: string, message: string) {
  await db
    .from('lidar_tiles')
    .update({
      status: 'failed',
      error: message.slice(0, 500),
      updated_at: new Date().toISOString(),
      ...(GONE_MESSAGE.test(message) ? { attempts: GONE_TILE_ATTEMPTS } : {}),
    })
    .eq('id', id)
}

// ---------------------------------------------------------------------------
// Asking USGS. Its Retry-After is for this whole process, not for the one request that was told.
// ---------------------------------------------------------------------------

class UsgsError extends Error {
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

/** Parallel range requests per tile (the workflow runs 2 tiles at once: 8 requests in all). */
const DOWNLOAD_PARTS = 4
const DOWNLOAD_ATTEMPTS = 4
/** Longer than this and a tile download gives up instead of sitting on the job's time. */
export const USGS_MAX_HOLD_MS = 10 * 60 * 1000
/** No Retry-After wait may end later than this after the worker started: the GitHub job is cut off at 75 minutes. */
const NO_WAITING_AFTER = Date.now() + 60 * 60 * 1000
let usgsHoldUntil = 0
export const usgsHeldMs = () => Math.max(0, usgsHoldUntil - Date.now())
type Sleep = (ms: number) => Promise<void>
const realSleep: Sleep = (ms) => new Promise((res) => setTimeout(res, ms))

async function askUsgs<T>(url: string, init: RequestInit, wanted: number, read: (r: Response) => Promise<T> | T, sleep: Sleep): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const held = usgsHeldMs()
    if (held > USGS_MAX_HOLD_MS || (held && Date.now() + held > NO_WAITING_AFTER)) throw new UsgsError('USGS asked us to wait too long', false)
    if (held) await sleep(held)
    try {
      const r = await fetch(url, init)
      if (r.status !== wanted) {
        const after = retryAfterMs(r.headers.get('retry-after'))
        if (after) usgsHoldUntil = Math.max(usgsHoldUntil, Date.now() + after)
        throw new UsgsError(`USGS HTTP ${r.status}`, r.status !== 404 && r.status !== 410)
      }
      return await read(r)
    } catch (e: any) {
      if (e?.retry === false || attempt >= DOWNLOAD_ATTEMPTS) throw e
      await sleep(2000 * attempt)
    }
  }
}

/** USGS rockyweb throttles per connection (~300 KB/s), so a tile comes down in a few ranges. */
export async function downloadWithRanges(url: string, parts = DOWNLOAD_PARTS, sleep: Sleep = realSleep): Promise<Uint8Array> {
  const size = await askUsgs(url, { method: 'HEAD' }, 200, (r) => Number(r.headers.get('content-length')), sleep)
  if (!size) throw new Error('USGS sent no file size')
  const out = new Uint8Array(size)
  const chunk = Math.ceil(size / parts)
  await Promise.all(
    Array.from({ length: parts }, async (_, i) => {
      const start = i * chunk
      const end = Math.min(size, start + chunk) - 1
      await askUsgs(url, { headers: { Range: `bytes=${start}-${end}` } }, 206, async (r) => {
        const buf = new Uint8Array(await r.arrayBuffer())
        if (buf.length !== end - start + 1) throw new Error('short range')
        out.set(buf, start)
      }, sleep)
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

/** One deal or measurement outranks any number of leads on a tile. */
const DEAL_WEIGHT = 100_000
/** A lead that is not a deal is only wanted this long (the old lead backlog is not worth loading). */
export const LEAD_WINDOW_DAYS = 14

/** Tables whose rows say "we have work near here", with how much a row counts toward a tile's priority. */
export const PLAN_POINT_SOURCES: { table: 'opportunities' | 'roof_measurements' | 'leads'; weight: number; newForDays?: number }[] = [
  { table: 'opportunities', weight: DEAL_WEIGHT },
  { table: 'roof_measurements', weight: DEAL_WEIGHT },
  { table: 'leads', weight: 1, newForDays: LEAD_WINDOW_DAYS },
]

export const DEFAULT_MAX_NEW_TILES = 200

// The county tile indexes (VPC). USGS answers the Vercel route with 429 or stalls, so only the worker (the GitHub
// runner, or the local `plan` command) downloads them: one at a time. A copy of each is kept in our own bucket and
// the planner reads nothing but those copies.
const INDEX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const INDEX_REQUEST_TIMEOUT_MS = 120_000
/** All index downloading in one run, out of the worker's 50 minutes. */
const INDEX_BUDGET_MS = 10 * 60 * 1000
/** Wait before the 2nd, 3rd and 4th try of the indexes that failed. */
const INDEX_RETRY_WAITS_MS = [5_000, 15_000, 30_000]
const INDEX_SPACING_MS = 2_000

export async function loadVpc(ds: LidarDataset, fetchImpl: typeof fetch = fetch, timeoutMs = INDEX_REQUEST_TIMEOUT_MS): Promise<VpcTile[]> {
  const res = await fetchImpl(`${ds.baseUrl}/${ds.workunit}.vpc`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) {
    throw new UsgsError(`index HTTP ${res.status}`, res.status === 429 || res.status >= 500, retryAfterMs(res.headers?.get('retry-after')))
  }
  const vpc = await res.json()
  return vpc.features.map((f: any) => {
    const b = f.bbox as number[] // [minLng, minLat, minZ, maxLng, maxLat, maxZ]
    const wkt = String(f.properties?.['proj:wkt2'] ?? '')
    if (!wkt.includes('North Carolina (ftUS)')) throw new UsgsError('unexpected CRS, not NC State Plane ftUS', false)
    const href = String(Object.values(f.assets as Record<string, { href: string }>)[0].href).replace(/^\.\//, '')
    return { name: String(f.id), bbox: [b[0], b[1], b[3], b[4]], href: `${ds.baseUrl}/${href}` }
  })
}

export type IndexCache = {
  read(ds: LidarDataset): Promise<{ tiles: VpcTile[]; fetchedAt: number } | null>
  write(ds: LidarDataset, tiles: VpcTile[]): Promise<void>
  /** Points that no county index has a tile for, so they are not looked up again every run. */
  readNoTile(): Promise<NoTileList | null>
  writeNoTile(list: NoTileList): Promise<void>
}

export type NoTileList = { points: string[]; since: number; registry: string }

const indexPath = (ds: LidarDataset) => `_index/${ds.workunit}.json.gz`

/** Our copy of the county indexes, in the private lidar bucket. */
export function storageIndexCache(db: SupabaseClient): IndexCache {
  const read = async (path: string) => {
    const { data, error } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).download(path)
    if (error || !data) return null
    return JSON.parse(gunzipSync(Buffer.from(await data.arrayBuffer())).toString('utf8'))
  }
  const write = async (path: string, value: unknown) => {
    const { error } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).upload(path, gzipSync(JSON.stringify(value)), { contentType: 'application/gzip', upsert: true })
    if (error) throw error
  }
  return {
    read: (ds) => read(indexPath(ds)),
    write: (ds, tiles) => write(indexPath(ds), { tiles, fetchedAt: Date.now() }),
    readNoTile: () => read('_index/no-tile.json.gz'),
    writeNoTile: (list) => write('_index/no-tile.json.gz', list),
  }
}

// What the route will save from a worker. Real tiles are about 0.01 degrees across.
const INDEX_MAX_TILES = 20_000
const INDEX_BOX_PAD_DEG = 0.1
const INDEX_MAX_TILE_DEG = 0.2
/** A new copy with fewer than this share of the saved one's tiles is a broken download, not a change. */
const INDEX_MIN_SHARE = 0.8
/** More than this share of tiles with a bad box and the whole list is wrong. */
const INDEX_MAX_BAD_SHARE = 0.2
/** A save that failed on the way (5xx, network) is sent this many times in all. */
const INDEX_SAVE_TRIES = 3
/** Vercel refuses a request body over 4.5 MB; a county's list gzips to far less. */
const INDEX_MAX_BODY_CHARS = 4_000_000

export function packIndex(tiles: VpcTile[]): string {
  const gz = gzipSync(JSON.stringify(tiles)).toString('base64')
  if (gz.length > INDEX_MAX_BODY_CHARS) throw new Error('tile list too large to send')
  return gz
}

export function unpackIndex(gz: unknown): unknown {
  if (typeof gz !== 'string' || gz.length > INDEX_MAX_BODY_CHARS) return null
  try {
    return JSON.parse(gunzipSync(Buffer.from(gz, 'base64'), { maxOutputLength: 20_000_000 }).toString('utf8'))
  } catch {
    return null
  }
}

/** One tile of a handed-in index. 'unsafe' (name, link) condemns the list; 'bad box' only drops the tile. */
function checkedTile(ds: LidarDataset, t: any): VpcTile | 'unsafe' | 'bad box' {
  const { name, bbox, href } = t ?? {}
  // The name becomes part of a storage path.
  if (typeof name !== 'string' || !/^[^/\\\s?#%]{1,200}$/.test(name) || name.includes('..')) return 'unsafe'
  // Compared after URL normalising, so `..` cannot walk out of the county's folder.
  if (typeof href !== 'string' || !URL.canParse(href) || !new URL(href).href.startsWith(`${ds.baseUrl}/`)) return 'unsafe'
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((n) => typeof n === 'number' && Number.isFinite(n))) return 'bad box'
  const [w, s, e, n] = bbox
  const [minLng, minLat, maxLng, maxLat] = ds.bbox
  if (!(w < e && s < n && e - w <= INDEX_MAX_TILE_DEG && n - s <= INDEX_MAX_TILE_DEG)) return 'bad box'
  if (w < minLng - INDEX_BOX_PAD_DEG || s < minLat - INDEX_BOX_PAD_DEG || e > maxLng + INDEX_BOX_PAD_DEG || n > maxLat + INDEX_BOX_PAD_DEG) return 'bad box'
  return { name, bbox: [w, s, e, n], href: new URL(href).href }
}

/** The ONE way a county index is saved. Returns why it was refused, or null; `onSkipped` hears of dropped tiles. */
export async function saveIndex(cache: IndexCache, workunit: unknown, tiles: unknown, onSkipped?: (count: number) => void): Promise<string | null> {
  const ds = NC_LIDAR_DATASETS.find((d) => d.workunit === workunit)
  if (!ds) return 'unknown county'
  if (!Array.isArray(tiles) || !tiles.length) return 'empty tile list'
  if (tiles.length > INDEX_MAX_TILES) return 'too many tiles'
  const checked = tiles.map((t) => checkedTile(ds, t))
  if (checked.includes('unsafe')) return 'a tile has a bad name or address'
  const good = checked.filter((t): t is VpcTile => typeof t !== 'string')
  const skipped = checked.length - good.length
  if (skipped > checked.length * INDEX_MAX_BAD_SHARE) return `${skipped} of ${checked.length} tiles have a bad box`
  const saved = await cache.read(ds).catch(() => null)
  if (saved?.tiles && good.length < saved.tiles.length * INDEX_MIN_SHARE) return 'far fewer tiles than the saved copy'
  await cache.write(ds, good)
  if (skipped) onSkipped?.(skipped)
  return null
}

/**
 * Downloads county indexes one at a time, in the order given, and saves each as it arrives.
 * Returns why each county that was not saved failed.
 */
export async function downloadIndexes(
  workunits: string[],
  opts: {
    /** Resolves to the number of tiles dropped, if any. An error with `retry: false` is a refusal. */
    save: (ds: LidarDataset, tiles: VpcTile[]) => Promise<number | void>
    note?: (text: string) => void
    fetchTiles?: (ds: LidarDataset, timeoutMs: number) => Promise<VpcTile[]>
    sleep?: (ms: number) => Promise<void>
    now?: () => number
  }
): Promise<Map<string, string>> {
  const { save, fetchTiles = (ds, ms) => loadVpc(ds, fetch, ms), sleep = realSleep, now = Date.now } = opts
  const failed = new Map<string, string>()
  const deadline = now() + INDEX_BUDGET_MS
  let holdUntil = 0
  let asked = false
  // Rounds, not one county at a time to exhaustion: a county that always hangs must not starve the others.
  let queue = workunits.flatMap((w) => NC_LIDAR_DATASETS.filter((d) => d.workunit === w))
  for (let round = 0; queue.length && round <= INDEX_RETRY_WAITS_MS.length; round++) {
    if (round) holdUntil = Math.max(holdUntil, now() + INDEX_RETRY_WAITS_MS[round - 1])
    const again: LidarDataset[] = []
    for (const ds of queue) {
      const wait = Math.max(holdUntil - now(), asked ? INDEX_SPACING_MS : 0)
      if (deadline - now() - wait < 5_000) {
        if (!failed.has(ds.county)) failed.set(ds.county, 'index not tried, out of time this run')
        continue
      }
      if (wait > 0) await sleep(wait)
      asked = true
      let tiles: VpcTile[]
      try {
        tiles = await fetchTiles(ds, Math.min(INDEX_REQUEST_TIMEOUT_MS, deadline - now()))
        // Never a real answer for a county: ask again.
        if (!tiles.length) throw new UsgsError('index came back empty', true)
      } catch (e: any) {
        failed.set(ds.county, String(e?.message ?? e))
        // Retry-After is the server speaking, so it holds back every county.
        if (e?.retryAfterMs) holdUntil = Math.max(holdUntil, now() + e.retryAfterMs)
        if (e?.retry !== false) again.push(ds)
        continue
      }
      for (let attempt = 1; ; attempt++) {
        try {
          const skipped = await save(ds, tiles)
          if (skipped) opts.note?.(`${ds.county} index: ${skipped} tiles with a bad box skipped`)
          failed.delete(ds.county)
          break
        } catch (e: any) {
          if (e?.retry !== false && attempt < INDEX_SAVE_TRIES) {
            await sleep(INDEX_SPACING_MS * attempt)
            continue
          }
          failed.set(ds.county, `index not saved: ${e?.message ?? e}`)
          break
        }
      }
    }
    queue = again
  }
  return failed
}

/** A worker's plan step: fetch the indexes the planner lacks, then plan. Errors end the run red. */
export async function planStep(
  queue: {
    wantedIndexes(): Promise<string[]>
    saveIndex(ds: LidarDataset, tiles: VpcTile[]): Promise<number | void>
    plan(): Promise<{ queued: number; deferred: number; errors: string[]; warnings?: string[] }>
  },
  download: Omit<Parameters<typeof downloadIndexes>[1], 'save' | 'note'> = {}
) {
  let failed = new Map<string, string>()
  const unlisted: string[] = []
  const notes: string[] = []
  try {
    failed = await downloadIndexes(await queue.wantedIndexes(), { ...download, save: (ds, tiles) => queue.saveIndex(ds, tiles), note: (text) => notes.push(text) })
  } catch (e: any) {
    unlisted.push(`index list: ${e?.message ?? e}`)
  }
  const planned = await queue.plan()
  // The planner only knows a copy is missing; say what the download ran into.
  const named = new Set<string>()
  const errors = planned.errors.map((error) => {
    const county = error.split(':')[0]
    const why = failed.get(county)
    if (!why) return error
    named.add(county)
    return `${county}: ${why}`
  })
  const rest = Array.from(failed).filter(([county]) => !named.has(county)).map(([county, why]) => `${county} index: ${why}`)
  return { ...planned, errors: [...unlisted, ...errors], warnings: [...(planned.warnings ?? []), ...notes, ...rest] }
}

export function tileContains(bbox: [number, number, number, number], p: PlanPoint): boolean {
  return bbox[0] <= p.lng && p.lng <= bbox[2] && bbox[1] <= p.lat && p.lat <= bbox[3]
}

type Sources = { pts: PlanPoint[]; weight: number }[]

/** A tile's priority: deals and measurements first, leads only break ties. */
function priorityOf(strong: number, weak: number): number {
  return strong + Math.min(weak, DEAL_WEIGHT - 1)
}

/** Pure: the `lidar_tiles` rows one dataset should have, given the points that need coverage. */
export function planRowsForDataset(
  ds: LidarDataset,
  tiles: VpcTile[],
  points: { pts: PlanPoint[]; weight: number }[],
  opts: { allTiles?: boolean } = {}
) {
  const strong = new Map<string, number>()
  const weak = new Map<string, number>()
  for (const { pts, weight } of points) {
    const score = weight >= DEAL_WEIGHT ? strong : weak
    for (const p of pts) {
      const t = tiles.find((t) => tileContains(t.bbox, p))
      if (t) score.set(t.name, (score.get(t.name) || 0) + weight)
    }
  }
  return tiles
    .filter((t) => opts.allTiles || strong.has(t.name) || weak.has(t.name))
    .map((t) => ({
      id: lidarTileId(ds.workunit, t.name), dataset: ds.workunit, tile_name: t.name, source_url: t.href,
      min_lng: t.bbox[0], min_lat: t.bbox[1], max_lng: t.bbox[2], max_lat: t.bbox[3],
      collected_end: ds.collectedEnd, priority: priorityOf(strong.get(t.name) || 0, weak.get(t.name) || 0),
    }))
}

/** Paged read of the lat/lng of rows from every company, optionally only those created since a date. */
export async function readPlanPoints(db: SupabaseClient, table: string, createdSince?: Date): Promise<PlanPoint[]> {
  const out: PlanPoint[] = []
  for (let from = 0; ; from += 1000) {
    // org-scope-ok: lidar tiles are shared infrastructure keyed by tile id; the planner reads positions only, from every company, and returns no row data
    let q = db.from(table).select('lat, lng').not('lat', 'is', null).not('lng', 'is', null)
    if (createdSince) q = q.gte('created_at', createdSince.toISOString())
    const { data, error } = await q.order('id').range(from, from + 999)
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
  /** Counties whose saved index is missing or old, in the order the worker should fetch them. */
  wantedIndexes: string[]
}

export type PlanOptions = {
  counties?: string[]
  allTiles?: boolean
  /** Most NEW tile rows one call inserts, highest priority first. */
  maxNewTiles?: number
  /** Only work out `wantedIndexes`: nothing is written. */
  indexListOnly?: boolean
  /** Test seams. */
  readPoints?: (table: string, createdSince?: Date) => Promise<PlanPoint[]>
  indexCache?: IndexCache
  now?: () => number
}

/**
 * Queue the tiles that hold our opportunities / measurements / leads. Idempotent: rows go in with
 * ignoreDuplicates, so a tile that is already pending/processing/ready/failed is never reset, and the
 * tile index (VPC) is only needed for points that no existing tile row already covers. Reads saved index copies
 * only: it never asks USGS.
 * Every deal and measurement is read, not a recent window: an address whose planning failed stays wanted until
 * it is covered. Leads count for LEAD_WINDOW_DAYS from the day they were made.
 * Only tiles of the registered datasets (lib/lidar/sources.ts) can ever be queued.
 */
export async function planLidarTiles(db: SupabaseClient, opts: PlanOptions = {}): Promise<PlanResult> {
  const wanted = opts.counties?.map((s) => s.trim().toLowerCase())
  let datasets = NC_LIDAR_DATASETS.filter((d) => !wanted || wanted.includes(d.county.toLowerCase()))
  const read = opts.readPoints ?? ((t: string, createdSince?: Date) => readPlanPoints(db, t, createdSince))
  const now = opts.now ?? Date.now
  const cache = opts.indexCache ?? storageIndexCache(db)
  const result: PlanResult = { queued: 0, deferred: 0, perCounty: [], errors: [], warnings: [], wantedIndexes: [] }

  const sources: Sources = []
  for (const s of PLAN_POINT_SOURCES) {
    try {
      const createdSince = s.newForDays ? new Date(now() - s.newForDays * 86_400_000) : undefined
      sources.push({ pts: await read(s.table, createdSince), weight: s.weight })
    } catch (e: any) {
      result.errors.push(`${s.table}: ${e?.message ?? e}`)
    }
  }

  // Points an existing tile row already covers need no tile index at all (the common hourly case).
  let uncovered = sources
  const registry = NC_LIDAR_DATASETS.map((d) => d.workunit).join()
  const pointKey = (p: PlanPoint) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`
  let noTile: NoTileList = { points: [], since: now(), registry }
  if (!opts.allTiles) {
    type Known = { id: string; status: string; priority: number; min_lng: number; min_lat: number; max_lng: number; max_lat: number }
    const known: Known[] = []
    // Paged: one read stops at 1,000 rows.
    for (let from = 0; ; from += 1000) {
      // org-scope-ok: shared tile registry, no company data
      const { data, error } = await db.from('lidar_tiles').select('id, status, priority, min_lng, min_lat, max_lng, max_lat').order('id').range(from, from + 999)
      if (error) result.errors.push(`lidar_tiles: ${error.message}`)
      known.push(...((data ?? []) as Known[]))
      if (!data || data.length < 1000) break
    }
    const box = (k: Known): [number, number, number, number] => [k.min_lng, k.min_lat, k.max_lng, k.max_lat]

    // A tile still waiting moves up when work lands on it (a lead tile that now holds a deal).
    for (const k of opts.indexListOnly ? [] : known) {
      if (k.status === 'ready') continue
      let strong = 0, weak = 0
      for (const s of sources) {
        const n = s.pts.filter((p) => tileContains(box(k), p)).length * s.weight
        if (s.weight >= DEAL_WEIGHT) strong += n
        else weak += n
      }
      const priority = priorityOf(strong, weak)
      if (priority <= k.priority) continue
      // `updated_at` is left alone: it times the retry of a failed tile.
      // org-scope-ok: shared tile registry keyed by tile id, no company data
      const { error } = await db.from('lidar_tiles').update({ priority }).eq('id', k.id)
      if (error) result.errors.push(`lidar_tiles priority: ${error.message}`)
    }

    uncovered = sources.map((s) => ({ ...s, pts: s.pts.filter((p) => !known.some((k) => tileContains(box(k), p))) }))
    // Only datasets whose extent holds an uncovered point are worth a tile-index download: points outside
    // every registered area (SC, other counties) never trigger one.
    const inArea = (p: PlanPoint) => datasets.some((ds) => tileContains(ds.bbox, p))
    if (uncovered.some((s) => s.pts.some(inArea))) {
      const saved = await cache.readNoTile().catch(() => null)
      // Forgotten after 30 days, or when a county is added.
      if (saved && saved.registry === registry && now() - saved.since <= INDEX_MAX_AGE_MS) noTile = saved
      const skip = new Set(noTile.points)
      uncovered = uncovered.map((s) => ({ ...s, pts: s.pts.filter((p) => !skip.has(pointKey(p))) }))
    }
    datasets = datasets.filter((ds) => uncovered.some((s) => s.pts.some((p) => tileContains(ds.bbox, p))))
    if (datasets.length === 0) return result
  }

  // Saved copies, and which of them the worker should fetch: missing before old, counties with a waiting deal
  // first, smallest box first, starting one further along each hour so the same county is not always last.
  const loaded = new Map<string, VpcTile[]>()
  const missing: LidarDataset[] = []
  const old: LidarDataset[] = []
  const area = (d: LidarDataset) => (d.bbox[2] - d.bbox[0]) * (d.bbox[3] - d.bbox[1])
  for (const ds of [...datasets].sort((a, b) => area(a) - area(b))) {
    const got = await cache.read(ds).catch(() => null)
    if (!got?.tiles?.length) missing.push(ds)
    else {
      loaded.set(ds.workunit, got.tiles)
      if (now() - got.fetchedAt > INDEX_MAX_AGE_MS) old.push(ds)
    }
  }
  const hasDeal = (ds: LidarDataset) => uncovered.some((s) => s.weight >= DEAL_WEIGHT && s.pts.some((p) => tileContains(ds.bbox, p)))
  const turn = Math.floor(now() / 3_600_000)
  const rotate = (list: LidarDataset[]) => list.map((_, i) => list[(i + turn) % list.length])
  result.wantedIndexes = [...rotate(missing.filter(hasDeal)), ...rotate(missing.filter((d) => !hasDeal(d))), ...old].map((d) => d.workunit)
  if (opts.indexListOnly) return result

  const points = uncovered.flatMap((s) => s.pts)
  const allLoaded = Array.from(loaded.values()).flat()
  const placed = (p: PlanPoint) => allLoaded.some((t) => tileContains(t.bbox, p))

  // First work out what each dataset still needs, then spend the cap on the highest-priority tiles of all of them.
  type Row = ReturnType<typeof planRowsForDataset>[number]
  const added: { entry: PlanResult['perCounty'][number]; row: Row }[] = []
  for (const ds of datasets) {
    const tiles = loaded.get(ds.workunit)
    if (!tiles) {
      // Red only when some address here has no other county's tile to go to.
      const blocked = points.some((p) => tileContains(ds.bbox, p) && !placed(p))
      ;(blocked ? result.errors : result.warnings).push(`${ds.county}: no saved tile index yet`)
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
    added.push(...rows.filter((r) => !have.has(r.id)).map((row) => ({ entry, row })))
  }
  added.sort((x, y) => y.row.priority - x.row.priority)

  const take = added.slice(0, opts.maxNewTiles ?? added.length)
  result.deferred = added.length - take.length
  // Rows come back only when actually inserted (ignoreDuplicates), so a race with another planner is not counted twice.
  for (let j = 0; j < take.length; j += 500) {
    const batch = take.slice(j, j + 500)
    const { data, error } = await db
      .from('lidar_tiles')
      .upsert(batch.map((a) => a.row), { onConflict: 'id', ignoreDuplicates: true })
      .select('id')
    if (error) { result.errors.push(`lidar_tiles insert: ${error.message}`); break }
    const inserted = new Set((data ?? []).map((r: any) => r.id))
    for (const a of batch) if (inserted.has(a.row.id)) a.entry.queued++
    result.queued += inserted.size
  }

  // Remember the points that every county around them was able to answer "no tile" for.
  if (!opts.allTiles) {
    const nowhere = points.filter((p) => {
      const around = NC_LIDAR_DATASETS.filter((d) => tileContains(d.bbox, p))
      return around.length > 0 && around.every((d) => loaded.has(d.workunit)) && !placed(p)
    })
    if (nowhere.length) {
      await cache
        .writeNoTile({ ...noTile, points: Array.from(new Set([...noTile.points, ...nowhere.map(pointKey)])) })
        .catch((e: any) => result.warnings.push(`no-tile list not saved: ${e?.message ?? e}`))
    }
  }
  return result
}
