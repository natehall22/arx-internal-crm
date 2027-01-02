import { NextResponse } from 'next/server'

import { verifyCronSecret } from '@/lib/cron-auth'
import { createServiceClient } from '@/lib/supabase/service'
import {
  DEFAULT_MAX_NEW_TILES,
  claimNextTile,
  completeTile,
  createTileUploadTarget,
  failTile,
  planLidarTiles,
  saveIndex,
  storageIndexCache,
  unpackIndex,
} from '@/lib/lidar/ingest-queue'
import { LIDAR_BUILDINGS_BUCKET, lidarStoragePath } from '@/lib/lidar/sources'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * POST /api/cron/lidar-ingest — the lidar tile queue for off-box workers (GitHub Actions).
 *
 * The runner does the heavy part (download a ~110 MB USGS tile, keep building points) and
 * never holds the Supabase service key: it claims a tile here, PUTs the encoded tile to the
 * one-time signed URL this returns, then reports back. Bearer CRON_SECRET, like every cron.
 *
 *   { action: 'indexes' }                                → { wanted } county indexes to fetch, in order (this route never
 *                                                          asks USGS: it refuses Vercel)
 *   { action: 'index', workunit, gz }                    → saves a fetched tile list (base64 gzip JSON) after checks
 *   { action: 'plan' }                                   → { queued, deferred, errors, warnings } (queues tiles for every
 *                                                          deal/lead/measurement no tile covers yet, from saved indexes)
 *   { action: 'claim' }                                  → { tile, upload } | { tile: null }
 *   { action: 'complete', id, totalPoints, buildingPoints, storedBytes }
 *   { action: 'fail', id, error }
 */
export async function POST(request: Request) {
  const authFailure = verifyCronSecret(request, 'lidar-ingest')
  if (authFailure) return authFailure

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const db = createServiceClient()

  if (body.action === 'indexes') {
    const res = await planLidarTiles(db, { indexListOnly: true })
    return NextResponse.json({ wanted: res.wantedIndexes })
  }

  if (body.action === 'index') {
    let skipped = 0
    const refused = await saveIndex(storageIndexCache(db), body.workunit, unpackIndex(body.gz), (n) => (skipped = n))
    if (refused) return NextResponse.json({ error: refused }, { status: 422 })
    return NextResponse.json({ ok: true, skipped })
  }

  if (body.action === 'plan') {
    // Same planner as `npm run lidar:ingest -- plan`; idempotent and bounded, so safe to call every hour.
    const res = await planLidarTiles(db, { maxNewTiles: DEFAULT_MAX_NEW_TILES })
    return NextResponse.json({ queued: res.queued, deferred: res.deferred, errors: res.errors, warnings: res.warnings })
  }

  if (body.action === 'claim') {
    const tile = await claimNextTile(db)
    if (!tile) return NextResponse.json({ tile: null })
    const upload = await createTileUploadTarget(db, tile)
    return NextResponse.json({ tile, upload })
  }

  const id = typeof body.id === 'string' ? body.id : ''
  const { data: row } = await db.from('lidar_tiles').select('id, dataset, tile_name, status').eq('id', id).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Unknown tile' }, { status: 404 })

  if (body.action === 'fail') {
    await failTile(db, row.id, typeof body.error === 'string' ? body.error : 'worker reported failure')
    return NextResponse.json({ ok: true })
  }

  if (body.action === 'complete') {
    if (row.status !== 'processing') return NextResponse.json({ error: `Tile is ${row.status}, not processing` }, { status: 409 })
    const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null)
    const totalPoints = int(body.totalPoints), buildingPoints = int(body.buildingPoints), storedBytes = int(body.storedBytes)
    if (totalPoints == null || buildingPoints == null || storedBytes == null) {
      return NextResponse.json({ error: 'totalPoints, buildingPoints and storedBytes are required' }, { status: 400 })
    }
    // The path is ours, not the caller's — and the upload has to actually be there.
    const storagePath = lidarStoragePath(row.dataset, row.tile_name)
    const folder = storagePath.slice(0, storagePath.lastIndexOf('/'))
    const file = storagePath.slice(storagePath.lastIndexOf('/') + 1)
    const { data: listed } = await db.storage.from(LIDAR_BUILDINGS_BUCKET).list(folder, { search: file, limit: 1 })
    if (!listed?.some((o) => o.name === file)) {
      return NextResponse.json({ error: 'Upload not found in storage' }, { status: 409 })
    }
    await completeTile(db, row.id, { storagePath, totalPoints, buildingPoints, storedBytes })
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
