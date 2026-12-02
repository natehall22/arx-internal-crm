import type { createServiceClient } from '@/lib/supabase/service'
import {
  ExteriorMeasureBadRequestError,
  ExteriorMeasureConflictError,
  ExteriorMeasureNotFoundError,
  type MeasureContext,
} from '@/lib/exterior-measure-api'
import { SCAN_VALUE_KEYS, type PendingWall } from '@/lib/lidar-measure-ingest'

type Db = ReturnType<typeof createServiceClient>

export type PendingAction = 'accept' | 'dismiss' | 'add_wall' | 'ignore_wall'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GONE = 'That scan is no longer waiting. Reload to see the latest.'

async function loadReport(supabase: Db, context: MeasureContext) {
  const { data, error } = await supabase
    .from('job_measure_reports')
    .select('*')
    .eq('org_id', context.orgId)
    .eq('opportunity_id', context.opportunityId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new ExteriorMeasureNotFoundError('Measure report not found')
  return data as { id: string; updated_at: string | null; pending_walls?: PendingWall[] | null }
}

async function bumpReport(supabase: Db, context: MeasureContext, reportId: string, userId: string, now: string) {
  const { error } = await supabase
    .from('job_measure_reports')
    .update({ updated_by: userId, updated_at: now })
    .eq('id', reportId)
    .eq('org_id', context.orgId)
  if (error) throw error
}

/** Replaces a wall's openings with `openings`: new set saved first, old set removed after, so a failure can be retried. */
async function swapOpenings(supabase: Db, context: MeasureContext, reportId: string, elevationId: string, openings: Array<Record<string, unknown>>) {
  if (openings.length === 0) return
  const { data: old, error: oldError } = await supabase
    .from('job_measure_openings')
    .select('id')
    .eq('org_id', context.orgId)
    .eq('elevation_id', elevationId)
  if (oldError) throw oldError
  const { error: insertError } = await supabase.from('job_measure_openings').insert(
    openings.map((o) => ({
      id: crypto.randomUUID(),
      org_id: context.orgId,
      report_id: reportId,
      elevation_id: elevationId,
      opportunity_id: context.opportunityId,
      job_id: context.jobId,
      ...o,
    }))
  )
  if (insertError) throw insertError
  const oldIds = (old || []).map((o: { id: string }) => o.id)
  if (oldIds.length > 0) {
    const { error: deleteError } = await supabase.from('job_measure_openings').delete().eq('org_id', context.orgId).in('id', oldIds)
    if (deleteError) throw deleteError
  }
}

/**
 * "New scan available" decision for one existing wall: accept (the scan's numbers replace the wall) or dismiss.
 * Every write is compare-and-set on the scan the person saw (`pending_scan->>received_at`), so a newer scan or a second
 * tap changes nothing. Accept keeps `pending_scan` until the openings are swapped, so a failure part-way can be retried.
 */
export async function resolvePendingScan(args: {
  supabase: Db
  context: MeasureContext
  userId: string
  elevationId: string
  action: 'accept' | 'dismiss'
  receivedAt: string | null
}) {
  const { supabase, context, userId, elevationId, action, receivedAt } = args
  if (!receivedAt) throw new ExteriorMeasureBadRequestError('received_at (the scan you are looking at) is required.')
  const now = new Date().toISOString()
  const report = await loadReport(supabase, context)

  const { data: row, error } = await supabase
    .from('job_measure_elevations')
    .select('id, report_id, pending_scan')
    .eq('id', elevationId)
    .eq('org_id', context.orgId)
    .eq('report_id', report.id)
    .maybeSingle()
  if (error) throw error
  if (!row) throw new ExteriorMeasureNotFoundError('Wall not found')

  const pending = row.pending_scan as { received_at?: string; values?: Record<string, number>; openings?: Array<Record<string, unknown>> } | null
  if (!pending || pending.received_at !== receivedAt) throw new ExteriorMeasureConflictError(GONE)

  const guarded = (patch: Record<string, unknown>) =>
    supabase
      .from('job_measure_elevations')
      .update(patch)
      .eq('id', elevationId)
      .eq('org_id', context.orgId)
      .eq('report_id', report.id)
      .eq('pending_scan->>received_at', receivedAt)
      .select('id')

  if (action === 'accept') {
    // A: apply the numbers (the scan stays pending). Re-running it is harmless.
    const values: Record<string, unknown> = {}
    for (const key of SCAN_VALUE_KEYS) {
      const v = pending.values?.[key]
      if (typeof v === 'number' && Number.isFinite(v)) values[key] = v
    }
    const a = await guarded({ ...values, lidar_ingested_at: now })
    if (a.error) throw a.error
    if (!a.data || a.data.length === 0) throw new ExteriorMeasureConflictError(GONE)
    // B: openings.
    await swapOpenings(supabase, context, report.id, elevationId, Array.isArray(pending.openings) ? pending.openings : [])
  }
  // C: clear the banner (still guarded: a newer scan that arrived meanwhile stays).
  const c = await guarded({ pending_scan: null, updated_at: now })
  if (c.error) throw c.error
  if (!c.data || c.data.length === 0) throw new ExteriorMeasureConflictError(GONE)

  await bumpReport(supabase, context, report.id, userId, now)
  return { elevationId, action }
}

/**
 * "New wall from scan" decision (reviewed/final reports hold walls the report does not have): add it as a wall or ignore it.
 * The wall row takes the held entry's own id, so a retry after a partial failure cannot add it twice.
 */
export async function resolvePendingWall(args: {
  supabase: Db
  context: MeasureContext
  userId: string
  wallId: string
  action: 'add_wall' | 'ignore_wall'
  receivedAt: string | null
}) {
  const { supabase, context, userId, wallId, action, receivedAt } = args
  if (!receivedAt) throw new ExteriorMeasureBadRequestError('received_at (the scan you are looking at) is required.')
  const now = new Date().toISOString()
  const report = await loadReport(supabase, context)
  const entries = Array.isArray(report.pending_walls) ? report.pending_walls : []
  const entry = entries.find((w) => w.id === wallId)
  if (!entry || entry.received_at !== receivedAt) throw new ExteriorMeasureConflictError(GONE)

  if (action === 'add_wall') {
    const { data: existing, error: existingError } = await supabase
      .from('job_measure_elevations')
      .select('id, elevation_name, sort_order')
      .eq('org_id', context.orgId)
      .eq('report_id', report.id)
    if (existingError) throw existingError
    const rows = (existing || []) as Array<{ id: string; elevation_name: string; sort_order: number | null }>
    if (!rows.some((r) => r.id === entry.id)) {
      const taken = new Set(rows.map((r) => r.elevation_name.trim().toLowerCase()))
      const base = entry.name.slice(0, 70)
      let name = base
      for (let n = 2; taken.has(name.trim().toLowerCase()); n += 1) name = `${base} ${n}`
      const values: Record<string, unknown> = {}
      for (const key of SCAN_VALUE_KEYS) if (typeof entry.values?.[key] === 'number') values[key] = entry.values[key]
      const insert = { id: entry.id, org_id: context.orgId, report_id: report.id, opportunity_id: context.opportunityId, job_id: context.jobId, elevation_name: name, sort_order: rows.reduce((m, r) => Math.max(m, r.sort_order ?? 0), -1) + 1, ...values, client_face_id: entry.client_face_id, lidar_ingested_at: now, updated_at: now }
      let result = await supabase.from('job_measure_elevations').insert(insert)
      if (result.error && /client_face_id|lidar_ingested_at/.test(result.error.message ?? '')) {
        const { client_face_id: _a, lidar_ingested_at: _b, ...plain } = insert
        result = await supabase.from('job_measure_elevations').insert(plain)
      }
      if (result.error && result.error.code !== '23505') throw result.error // 23505: a retry; the wall is already there
      await swapOpenings(supabase, context, report.id, entry.id, Array.isArray(entry.openings) ? entry.openings : [])
    }
  }

  // Remove the held entry, guarded on the report version just read.
  let update = supabase
    .from('job_measure_reports')
    .update({ pending_walls: entries.filter((w) => w.id !== wallId), updated_by: userId, updated_at: now })
    .eq('id', report.id)
    .eq('org_id', context.orgId)
  update = report.updated_at ? update.eq('updated_at', report.updated_at) : update.is('updated_at', null)
  const { data: changed, error: updateError } = await update.select('id')
  if (updateError) throw updateError
  if (!changed || changed.length === 0) throw new ExteriorMeasureConflictError(GONE)
  return { wallId, action }
}

/** Validates a pending-decision request body and runs it. Both measure APIs (opportunity and job) call this. */
export async function applyPendingDecision(args: { supabase: Db; context: MeasureContext; userId: string; body: unknown }) {
  const body = (args.body ?? {}) as Record<string, unknown>
  const action = body.action as PendingAction
  const receivedAt = typeof body.received_at === 'string' ? body.received_at : null
  if ((action === 'accept' || action === 'dismiss') && UUID_RE.test(String(body.elevation_id))) {
    return resolvePendingScan({ ...args, elevationId: String(body.elevation_id), action, receivedAt })
  }
  if ((action === 'add_wall' || action === 'ignore_wall') && UUID_RE.test(String(body.wall_id))) {
    return resolvePendingWall({ ...args, wallId: String(body.wall_id), action, receivedAt })
  }
  throw new ExteriorMeasureBadRequestError('action (accept, dismiss, add_wall or ignore_wall) with elevation_id or wall_id is required.')
}
