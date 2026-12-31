/**
 * Lidar ingest worker — pulls USGS lidar tiles, keeps building points, stores them in
 * the `lidar-buildings` bucket and marks `lidar_tiles` ready. Runs on any machine with
 * the service key in .env.local (bootstrapped on Nathan's Mac; no paid compute).
 *
 *   npm run lidar:ingest -- plan [--counties Cabarrus,Rowan] [--all-tiles]
 *       Queue tiles (the same planner the hourly cron runs). Default: only tiles holding an opportunity, measurement or lead,
 *       prioritised so tiles with real jobs go first.
 *   npm run lidar:ingest -- run [--limit 50] [--concurrency 3]
 *       Process the queue, highest priority first. Safe to stop and restart.
 *   npm run lidar:ingest -- run --remote https://<app>/api/cron/lidar-ingest
 *       Same, but through the cron endpoint with CRON_SECRET instead of the service key —
 *       how the GitHub Actions workflow runs it (.github/workflows/lidar-ingest.yml).
 *   npm run lidar:ingest -- status
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { buildingPointsFromLaz } from '../lib/lidar/laz-building-points'
import { encodeTilePoints } from '../lib/lidar/tile-store'
import { lidarStoragePath } from '../lib/lidar/sources'
import {
  claimNextTile,
  completeTile,
  createTileUploadTarget,
  downloadWithRanges,
  DEFAULT_MAX_NEW_TILES,
  failTile,
  tileFailureIsRed,
  USGS_MAX_HOLD_MS,
  usgsHeldMs,
  planLidarTiles,
  planStep,
  packIndex,
  saveIndex,
  storageIndexCache,
  type LidarTileRow,
  type PlanOptions,
} from '../lib/lidar/ingest-queue'

for (const filename of ['.env.local', '.env']) {
  const p = resolve(process.cwd(), filename)
  if (!existsSync(p)) continue
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (!m || process.env[m[1]] != null) continue
    process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
  }
}
let dbClient: SupabaseClient | null = null
function serviceDb(): SupabaseClient {
  dbClient ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return dbClient
}

const args = process.argv.slice(2)
const cmd = args[0]
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const has = (name: string) => args.includes(`--${name}`)

async function plan() {
  const opts = { counties: flag('counties')?.split(',').map((s) => s.trim()), allTiles: has('all-tiles') }
  let perCounty: { county: string; tiles: number; wanted: number; queued: number }[] = []
  const res = await planStep({
    ...local(opts),
    plan: async () => {
      const p = await planLidarTiles(serviceDb(), opts)
      perCounty = p.perCounty
      return p
    },
  })
  for (const c of perCounty) console.log(`${c.county}: ${c.tiles} tiles, ${c.wanted} wanted, ${c.queued} newly queued`)
  console.log(`queued ${res.queued}`)
  for (const w of res.warnings) console.log(`note: ${w}`)
  if (res.errors.length) throw new Error(res.errors.join('; '))
}

/** The plan step straight against the DB and bucket, with the service key. */
function local(opts: PlanOptions) {
  return {
    wantedIndexes: async () => (await planLidarTiles(serviceDb(), { ...opts, indexListOnly: true })).wantedIndexes,
    async saveIndex(ds: { workunit: string }, tiles: unknown) {
      let skipped = 0
      const refused = await saveIndex(storageIndexCache(serviceDb()), ds.workunit, tiles, (n) => (skipped = n))
      if (refused) throw Object.assign(new Error(refused), { retry: false })
      return skipped
    },
    plan: () => planLidarTiles(serviceDb(), opts),
  }
}

/** Where tiles come from and go to: straight to the DB (service key) or via the cron endpoint. */
type Queue = Parameters<typeof planStep>[0] & {
  claim(): Promise<{ tile: LidarTileRow; signedUrl: string } | null>
  complete(tile: LidarTileRow, stats: { totalPoints: number; buildingPoints: number; storedBytes: number; storagePath: string }): Promise<void>
  fail(tile: LidarTileRow, message: string): Promise<void>
}

const localQueue: Queue = {
  ...local({ maxNewTiles: DEFAULT_MAX_NEW_TILES }),
  async claim() {
    const tile = await claimNextTile(serviceDb())
    if (!tile) return null
    const { signedUrl } = await createTileUploadTarget(serviceDb(), tile)
    return { tile, signedUrl }
  },
  complete: (tile, stats) => completeTile(serviceDb(), tile.id, stats),
  fail: (tile, message) => failTile(serviceDb(), tile.id, message),
}

function remoteQueue(endpoint: string): Queue {
  const secret = process.env.CRON_SECRET
  if (!secret) throw new Error('CRON_SECRET is required for --remote')
  const call = async (body: Record<string, unknown>) => {
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(`${body.action} HTTP ${r.status}: ${json?.error ?? ''}`), { retry: r.status >= 500 })
    return json
  }
  return {
    async wantedIndexes() {
      return (await call({ action: 'indexes' })).wanted
    },
    async saveIndex(ds, tiles) {
      return (await call({ action: 'index', workunit: ds.workunit, gz: packIndex(tiles) })).skipped
    },
    async plan() {
      return call({ action: 'plan' })
    },
    async claim() {
      const res = await call({ action: 'claim' })
      return res.tile ? { tile: res.tile, signedUrl: res.upload.signedUrl } : null
    },
    async complete(tile, stats) {
      await call({ action: 'complete', id: tile.id, totalPoints: stats.totalPoints, buildingPoints: stats.buildingPoints, storedBytes: stats.storedBytes })
    },
    async fail(tile, message) {
      await call({ action: 'fail', id: tile.id, error: message })
    },
  }
}

async function processTile(queue: Queue, tile: LidarTileRow, signedUrl: string) {
  const t0 = Date.now()
  const laz = await downloadWithRanges(tile.source_url)
  const { total, xyz } = await buildingPointsFromLaz(laz)
  const gz = encodeTilePoints(xyz)
  const put = await fetch(signedUrl, { method: 'PUT', headers: { 'Content-Type': 'application/gzip', 'x-upsert': 'true' }, body: new Uint8Array(gz) })
  if (!put.ok) throw new Error(`upload HTTP ${put.status}`)
  await queue.complete(tile, {
    totalPoints: total,
    buildingPoints: xyz.length / 3,
    storedBytes: gz.length,
    storagePath: lidarStoragePath(tile.dataset, tile.tile_name),
  })
  console.log(`✓ ${tile.tile_name}  ${(laz.length / 1e6).toFixed(0)} MB → ${xyz.length / 3} bldg pts, ${(gz.length / 1e6).toFixed(1)} MB  ${Math.round((Date.now() - t0) / 1000)}s`)
}

async function run() {
  const limit = Number(flag('limit') || Infinity)
  const concurrency = Number(flag('concurrency') || 2)
  const remote = flag('remote')
  // Stop taking new tiles after this long so a CI job ends cleanly inside its time limit.
  const deadline = Date.now() + Number(flag('minutes') || Infinity) * 60_000
  const queue = remote ? remoteQueue(remote) : localQueue
  // Queue tiles for new deals first, so this run (or the next) can pick them up. Never blocks ingest,
  // but a wanted address that could not be planned ends the run red.
  if (remote || has('plan-first')) {
    try {
      const p = await planStep(queue)
      console.log(`planned: ${p.queued} new tiles queued, ${p.deferred} deferred`)
      for (const w of p.warnings ?? []) console.log(`note: ${w}`)
      if (p.errors.length) {
        process.exitCode = 1
        console.error(`::error::Laser tiles not planned (retried next run): ${p.errors.join('; ')}`)
      }
    } catch (e: any) {
      process.exitCode = 1
      console.error(`::error::plan failed (continuing): ${e?.message ?? e}`)
    }
  }
  let done = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (done < limit && Date.now() < deadline) {
      // USGS said wait: sit it out before claiming, or every waiting tile burns a try.
      const held = usgsHeldMs()
      if (held > USGS_MAX_HOLD_MS || Date.now() + held >= deadline) return
      if (held) await new Promise((res) => setTimeout(res, held))
      const claimed = await queue.claim()
      if (!claimed) return
      done++
      try {
        await processTile(queue, claimed.tile, claimed.signedUrl)
      } catch (e: any) {
        console.error(`✗ ${claimed.tile.tile_name}: ${e?.message ?? e}`)
        const message = String(e?.message ?? e)
        await queue.fail(claimed.tile, message).catch(() => {})
        if (tileFailureIsRed(claimed.tile.attempts, message)) {
          process.exitCode = 1
          console.error(`::error::Tile ${claimed.tile.tile_name} failed (${message}), try ${claimed.tile.attempts}`)
        }
      }
    }
  }))
  console.log(`processed ${done}`)
}

async function status() {
  const { data } = await serviceDb().from('lidar_tiles').select('dataset, status, stored_bytes')
  const agg = new Map<string, { n: number; mb: number }>()
  for (const r of data ?? []) {
    const k = `${r.dataset} ${r.status}`
    const a = agg.get(k) ?? { n: 0, mb: 0 }
    a.n++; a.mb += (r.stored_bytes ?? 0) / 1e6
    agg.set(k, a)
  }
  for (const [k, a] of Array.from(agg.entries()).sort()) console.log(k.padEnd(40), String(a.n).padStart(5), `${a.mb.toFixed(0)} MB`)
}

;({ plan, run, status } as Record<string, () => Promise<void>>)[cmd]?.()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  ?? console.log('usage: lidar-ingest plan|run|status')
