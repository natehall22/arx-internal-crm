/**
 * LiDAR measurement ingestion — shared logic for the iOS companion app.
 *
 * The ARX iOS app uses ARKit + LiDAR to capture precise on-site measurements
 * of individual elevations, windows, and doors. This module validates and merges
 * that payload into the existing job_measure_* tables.
 *
 * iOS integration notes
 * ─────────────────────
 * POST to:
 *   /api/opportunities/:id/measure/lidar   (sales / opportunity context)
 *   /api/ops/jobs/:id/measure/lidar        (production / job context)
 *
 * Authentication: supply the user's Supabase JWT in the Authorization header.
 *   Authorization: Bearer <supabase_access_token>
 *
 * The iOS app should call these endpoints after the rep finishes an ARKit
 * measurement session. The server merges the LiDAR data into untouched wall
 * records or creates new ones; the web form then shows the pre-filled values
 * for ops review.
 *
 * Matching and protection rules (siding scan PR0)
 * ───────────────────────────────────────────────
 * - Fields are additive and optional: a field the phone does not send (gables, openings, source) never clears what is
 *   stored. Gables of 0 and an empty openings list both mean "not sent". Nothing about HOW a wall is measured lives here.
 * - A wall is matched by `client_face_id` (a stable id the phone may send), else by name ONLY when exactly one
 *   row and exactly one incoming wall carry that name. Anything ambiguous becomes a NEW wall with a numbered
 *   label ("Front 2"); a scan never overwrites one wall with another.
 * - A scan that would replace something a person finalized or typed (report reviewed/final, a hand edit since the last
 *   scan, numbers entered before scans were tracked) is NOT written silently: the upload answers `needsConfirm` with the
 *   affected wall names and writes nothing. The rep on the phone then chooses `confirmReplace` (sent with `confirmedWalls` = the list it
 *   was shown; the walls are written first, then the report goes back to draft and a line is added to its notes with who and
 *   when) or `keepOld` (write only the unaffected walls). A request with neither key (old app build) is treated as keepOld.
 *   No office step is involved.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { formatInTimeZone } from 'date-fns-tz'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ExteriorMeasureConflictError } from '@/lib/exterior-measure-api'
import { isMissingColumn } from '@/lib/supabase/errors'

// ─── Payload types (match these in the iOS Swift structs) ─────────────────────

export type LidarOpeningMeasurement = {
  /** Matches job_measure_openings.opening_type */
  opening_type: 'window' | 'door' | 'garage_door' | 'other'
  /** Optional human label, e.g. "Master bedroom window" */
  label?: string
  quantity: number
  /** Width in feet — from ARKit world measurement */
  width_ft: number
  /** Height in feet — from ARKit world measurement */
  height_ft: number
  /** ARKit confidence 0–1 */
  lidar_confidence?: number
}

export type LidarElevationMeasurement = {
  /** A label for the wall — "Front", "Right", "Rear", "Left" or custom. Names may repeat; see the matching rules above. */
  elevation_name: string
  /** Optional stable wall id (UUID) from the phone. Preferred over the name when present. */
  client_face_id?: string
  /**
   * Overall wall width in feet. ARKit can measure this if the rep walks the
   * full length with the camera tracking the baseline.
   */
  wall_width_ft?: number
  /** Wall height floor-to-eave in feet */
  wall_height_ft?: number
  /** Gable triangle width at base */
  gable_width_ft?: number
  /** Gable triangle height */
  gable_height_ft?: number
  /** true = the rep removed this wall's gable on the phone: the 0 gable values then mean "remove", not "unknown". */
  clear_gable?: boolean
  /** Soffit depth (eave overhang) — LiDAR accurate from ground */
  soffit_depth_ft?: number
  /** Soffit run length — typically equals fascia / gutter lf */
  soffit_length_ft?: number
  fascia_lf?: number
  gutter_lf?: number
  starter_strip_lf?: number
  j_channel_lf?: number
  inside_corners?: number
  outside_corners?: number
  openings?: LidarOpeningMeasurement[]
  /** ARKit session confidence for this elevation overall */
  lidar_confidence?: number
  /** Where this wall's numbers came from: 'lidar' (ARKit depth) or 'scan' (camera only). Optional; stored for the web's badge. */
  source?: 'lidar' | 'scan'
  /** ISO 8601 timestamp of the ARKit session */
  captured_at?: string
}

export type LidarMeasurePayload = {
  /** The walls the phone measured. Each is matched, created or held back as described above. */
  elevations: LidarElevationMeasurement[]
  /** Device model string from UIDevice.current.model, e.g. "iPhone 15 Pro" */
  device_model?: string
  /** ARKit session identifier for debugging */
  arkit_session_id?: string
  /**
   * `false` = ask first (the answer may be `needs_confirm`); `true` = the rep chose Replace (needs `confirmedWalls`).
   * A request with NEITHER this nor `keepOld` comes from an old app build that cannot ask: it is treated as Keep old.
   */
  confirmReplace?: boolean
  /** The `affected` list the rep was shown. Replace only replaces exactly these; a different current set asks again. */
  confirmedWalls?: string[]
  /** The rep chose "Keep old": write the unaffected walls and leave the affected ones alone. */
  keepOld?: boolean
}

export type LidarIngestResult = {
  reportId: string
  /** Every wall row written by this scan (created or updated). */
  elevationIds: string[]
  created: string[]
  updated: string[]
  /** Set (and nothing written) when the scan would replace finalized or hand-edited walls and the rep has not decided. */
  needsConfirm: string[] | null
  /** Names of affected walls left alone because the rep chose Keep old. */
  keptOld: string[]
  /** Names of walls whose finalized or hand-edited numbers were replaced on the rep's confirmation. */
  replaced: string[]
  /** Walls in the payload that carried no measurements at all and were ignored. */
  skipped: number
}

// ─── Pure helpers (exported for tests) ────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const SCAN_VALUE_KEYS = [
  'wall_width_ft', 'wall_height_ft', 'gable_width_ft', 'gable_height_ft', 'soffit_depth_ft', 'soffit_length_ft',
  'fascia_lf', 'gutter_lf', 'starter_strip_lf', 'j_channel_lf', 'inside_corners', 'outside_corners',
] as const
const INT_KEYS = new Set<string>(['inside_corners', 'outside_corners'])
/**
 * A gable of 0 means "this build does not know the gable" (old app builds, or a phone with nothing typed), never "no gable":
 * it must not wipe a gable that is already stored. Gables are cleared on the web only.
 */
const ZERO_MEANS_UNKNOWN_KEYS = new Set<string>(['gable_width_ft', 'gable_height_ft'])
const OPENING_TYPES = ['window', 'door', 'garage_door', 'other']

function clampNum(value: unknown, min = 0, max = 9999): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.max(min, Math.min(max, value))
}

/** The scan's measurements that are present and sane, clamped; counts rounded. Nothing for a missing value. */
export function incomingValues(e: LidarElevationMeasurement): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of SCAN_VALUE_KEYS) {
    const n = clampNum((e as Record<string, unknown>)[k])
    const clearing = e.clear_gable === true && ZERO_MEANS_UNKNOWN_KEYS.has(k)
    if (clearing) { out[k] = 0; continue }
    if (n !== undefined && !(n === 0 && ZERO_MEANS_UNKNOWN_KEYS.has(k))) out[k] = INT_KEYS.has(k) ? Math.round(n) : n
  }
  return out
}

function cleanOpenings(list: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(list)) return []
  return list.map((o: Partial<LidarOpeningMeasurement>) => ({
    opening_type: OPENING_TYPES.includes(String(o?.opening_type)) ? o.opening_type : 'window',
    label: typeof o?.label === 'string' ? o.label.slice(0, 80) : null,
    quantity: Math.max(1, Math.round(Number(o?.quantity) || 1)),
    width_ft: clampNum(o?.width_ft) ?? 0,
    height_ft: clampNum(o?.height_ft) ?? 0,
  }))
}

/** A wall with no usable number and no opening carries nothing (the app's empty "Front" row). */
export function faceHasData(e: LidarElevationMeasurement): boolean {
  return Object.values(incomingValues(e)).some((n) => n > 0) || cleanOpenings(e.openings).length > 0
}

const SCAN_SOURCES = ['lidar', 'scan']

/** The scan-source / confidence columns for a wall (only what the phone sent; empty for an old build). */
export function scanProvenance(e: LidarElevationMeasurement): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (SCAN_SOURCES.includes(String(e.source))) out.scan_source = e.source
  const c = clampNum(e.lidar_confidence, 0, 1)
  if (c !== undefined) out.scan_confidence = c
  return out
}

const normName = (s: unknown) => String(s ?? '').trim().toLowerCase()

export type ExistingFace = { id: string; elevation_name: string; client_face_id?: string | null }
export type FacePlan =
  | { index: number; action: 'update'; existingId: string; clientFaceId: string | null }
  | { index: number; action: 'create'; name: string; clientFaceId: string | null }

/**
 * Decides, for each incoming wall, which existing row it belongs to or that it is new. Never matches two incoming
 * walls to one row, never matches by an ambiguous name, never renames an existing wall.
 */
export function planFaceMatches(
  existing: ExistingFace[],
  incoming: Array<{ elevation_name: string; client_face_id?: string }>
): FacePlan[] {
  const claimed = new Set<string>()
  const plans: Array<FacePlan | null> = incoming.map(() => null)

  // A phone id used twice in one payload belongs to the first wall only.
  const seenClientIds = new Set<string>()
  const clientIds = incoming.map((e) => {
    const id = typeof e.client_face_id === 'string' && UUID_RE.test(e.client_face_id) ? e.client_face_id.toLowerCase() : null
    if (!id || seenClientIds.has(id)) return null
    seenClientIds.add(id)
    return id
  })

  // 1. Stable id.
  incoming.forEach((_e, i) => {
    const id = clientIds[i]
    if (!id) return
    const row = existing.find((r) => String(r.client_face_id ?? '').toLowerCase() === id && !claimed.has(r.id))
    if (row) {
      claimed.add(row.id)
      plans[i] = { index: i, action: 'update', existingId: row.id, clientFaceId: id }
    }
  })

  // 2. Name, only when it is unambiguous on both sides and the row is not another phone wall.
  const payloadNameCount = new Map<string, number>()
  for (const e of incoming) payloadNameCount.set(normName(e.elevation_name), (payloadNameCount.get(normName(e.elevation_name)) ?? 0) + 1)
  incoming.forEach((e, i) => {
    if (plans[i]) return
    const key = normName(e.elevation_name)
    const sameName = existing.filter((r) => normName(r.elevation_name) === key)
    const row = sameName.length === 1 ? sameName[0] : null
    if (row && payloadNameCount.get(key) === 1 && !claimed.has(row.id) && !row.client_face_id) {
      claimed.add(row.id)
      plans[i] = { index: i, action: 'update', existingId: row.id, clientFaceId: clientIds[i] }
    }
  })

  // 3. Everything else is a new wall with a label no other wall in the report (or this scan) uses.
  const taken = new Set(existing.map((r) => normName(r.elevation_name)))
  incoming.forEach((e, i) => {
    if (plans[i]) return
    const base = (String(e.elevation_name ?? '').trim() || 'Wall').slice(0, 70)
    let name = base
    for (let n = 2; taken.has(normName(name)); n += 1) name = `${base} ${n}`
    taken.add(normName(name))
    plans[i] = { index: i, action: 'create', name, clientFaceId: clientIds[i] }
  })
  return plans as FacePlan[]
}

export type ProtectionReason = 'report_reviewed' | 'hand_edited' | 'has_values'

export type ProtectionRow = {
  /** A person renamed the wall after its last scan (numbers untouched): the badge stays, the safety question returns. */
  renamed_at?: string | null
  hand_edited_at?: string | null
  lidar_ingested_at?: string | null
  hasContent: boolean
}

/** Why a scan must not overwrite this wall, or null when it may. */
export function protectionReason(
  reportStatus: string | null | undefined,
  row: ProtectionRow
): ProtectionReason | null {
  if (reportStatus === 'reviewed' || reportStatus === 'final') return 'report_reviewed'
  const ingested = row.lidar_ingested_at ? new Date(row.lidar_ingested_at).getTime() : null
  const edited = row.hand_edited_at ? new Date(row.hand_edited_at).getTime() : null
  if (edited !== null && (ingested === null || edited > ingested)) return 'hand_edited'
  const renamed = row.renamed_at ? new Date(row.renamed_at).getTime() : null
  if (renamed !== null && (ingested === null || renamed > ingested)) return 'hand_edited'
  // Never written by a scan (or scans were not tracked yet) and already holds numbers: a person typed them.
  if (ingested === null && row.hasContent) return 'has_values'
  return null
}

/** True when the wall holds any measurement, opening or note (waste % is a default the blank web rows carry, so it does not count). Used for protection and for the web's hand-edit mark. */
export function rowHasContent(row: Record<string, unknown>, openingCount: number): boolean {
  return (
    openingCount > 0 ||
    SCAN_VALUE_KEYS.some((k) => Number(row[k]) > 0) ||
    (typeof row.notes === 'string' && row.notes.trim() !== '')
  )
}

// ─── Ingestion logic ──────────────────────────────────────────────────────────

const OPTIONAL_COLUMNS = ['client_face_id', 'lidar_ingested_at', 'hand_edited_at', 'renamed_at', 'scan_source', 'scan_confidence'] as const

/**
 * Runs a write; if it fails only because an optional scan-safety column is missing (migration not applied yet), drops
 * that column and retries.
 */
async function withOptionalColumns(
  payload: Record<string, unknown>,
  run: (p: Record<string, unknown>) => PromiseLike<{ error: { code?: string; message?: string } | null; data?: unknown }>
): Promise<{ error: { code?: string; message?: string } | null; data?: unknown }> {
  const current = { ...payload }
  for (let attempt = 0; attempt <= OPTIONAL_COLUMNS.length; attempt += 1) {
    const result = await run(current)
    const missing = OPTIONAL_COLUMNS.find((c) => c in current && isMissingColumn(result.error, c))
    if (!result.error || !missing) return result
    delete current[missing]
  }
  return run(current)
}

async function replaceOpenings(
  supabase: SupabaseClient,
  ctx: { orgId: string; reportId: string; opportunityId: string; jobId: string | null },
  elevationId: string,
  openings: Array<Record<string, unknown>>
) {
  if (openings.length === 0) return
  const { data: old, error: oldError } = await supabase
    .from('job_measure_openings')
    .select('id')
    .eq('org_id', ctx.orgId)
    .eq('elevation_id', elevationId)
  if (oldError) throw oldError
  // New set first, old set removed only after the new one is saved: a failed insert never leaves a wall with no openings.
  const { error: insertError } = await supabase.from('job_measure_openings').insert(
    openings.map((o) => ({
      id: crypto.randomUUID(),
      org_id: ctx.orgId,
      report_id: ctx.reportId,
      elevation_id: elevationId,
      opportunity_id: ctx.opportunityId,
      job_id: ctx.jobId,
      ...o,
    }))
  )
  if (insertError) throw insertError
  const oldIds = (old || []).map((r: { id: string }) => r.id)
  if (oldIds.length > 0) {
    const { error: deleteError } = await supabase.from('job_measure_openings').delete().eq('org_id', ctx.orgId).in('id', oldIds)
    if (deleteError) throw deleteError
  }
}

export async function ingestLidarPayload(
  supabase: SupabaseClient,
  opts: {
    orgId: string
    opportunityId: string
    jobId: string | null
    userId: string
    /** Shown in the report's notes when finalized or hand-edited walls are replaced. */
    userName?: string | null
    payload: LidarMeasurePayload
  }
): Promise<LidarIngestResult> {
  const { orgId, opportunityId, jobId, userId, payload } = opts
  const now = new Date().toISOString()
  const empty: LidarIngestResult = { reportId: '', elevationIds: [], created: [], updated: [], needsConfirm: null, keptOld: [], replaced: [], skipped: 0 }

  const faces = (payload.elevations || []).filter((e) => e && typeof e.elevation_name === 'string')
  const withData = faces.filter(faceHasData)
  const skipped = faces.length - withData.length
  // Nothing measurable (the app's empty "Front" row): write nothing, not even an empty report.
  if (withData.length === 0) return { ...empty, skipped }

  type ReportRow = { id: string; status: string; notes?: string | null; updated_at?: string | null }
  // Ensure a measure report exists. A lookup error is an error, never "no report" (that made a second report / duplicate walls).
  const findReport = async () => {
    const { data, error } = await supabase
      .from('job_measure_reports')
      .select('*')
      .eq('org_id', orgId)
      .eq('opportunity_id', opportunityId)
      .maybeSingle()
    if (error) throw error
    return data as ReportRow | null
  }
  let report = await findReport()
  if (!report) {
    const { data: created, error } = await supabase
      .from('job_measure_reports')
      .insert({
        org_id: orgId,
        opportunity_id: opportunityId,
        job_id: jobId,
        measure_kind: 'siding',
        status: 'draft',
        report_title: 'Exterior Measure Report',
        waste_percent: 10,
        created_by: userId,
        updated_by: userId,
      })
      .select('*')
      .single()
    if (error) {
      if (error.code !== '23505') throw error
      report = await findReport() // lost a race with another upload: use the report it made
      if (!report) throw error
    } else {
      report = created as ReportRow
    }
  }
  const reportId = report.id
  const reportFinal = report.status === 'reviewed' || report.status === 'final'

  const [{ data: existingRows, error: rowsError }, { data: openingRows, error: openingsError }] = await Promise.all([
    supabase.from('job_measure_elevations').select('*').eq('org_id', orgId).eq('report_id', reportId),
    supabase.from('job_measure_openings').select('id, elevation_id').eq('org_id', orgId).eq('report_id', reportId),
  ])
  if (rowsError) throw rowsError
  if (openingsError) throw openingsError
  type Row = Record<string, unknown> & { id: string; elevation_name: string }
  const existing = (existingRows || []) as Row[]
  const openingCount = new Map<string, number>()
  for (const o of (openingRows || []) as Array<{ elevation_id: string }>) openingCount.set(o.elevation_id, (openingCount.get(o.elevation_id) ?? 0) + 1)

  const plans = planFaceMatches(existing, withData)

  // Which walls would replace something a person finalized or typed?
  const reasonFor = (plan: FacePlan): ProtectionReason | null => {
    if (plan.action === 'create') return reportFinal ? 'report_reviewed' : null
    const row = existing.find((r) => r.id === plan.existingId)!
    return protectionReason(report!.status, {
      hand_edited_at: row.hand_edited_at as string | null | undefined,
      renamed_at: row.renamed_at as string | null | undefined,
      lidar_ingested_at: row.lidar_ingested_at as string | null | undefined,
      hasContent: rowHasContent(row, openingCount.get(row.id) ?? 0),
    })
  }
  const nameOf = (plan: FacePlan) => (plan.action === 'create' ? plan.name : existing.find((r) => r.id === plan.existingId)!.elevation_name)
  const affected = plans.filter((p) => reasonFor(p))
  const affectedNames = affected.map(nameOf)

  // Old app builds send neither key and cannot show a question: they keep what is protected and write the rest.
  const keepOld = payload.keepOld === true || (payload.confirmReplace === undefined && payload.keepOld === undefined)
  const replaceChosen = payload.confirmReplace === true && !keepOld
  const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].map(normName).sort().join('\n') === [...b].map(normName).sort().join('\n')
  if (affected.length > 0 && !keepOld && !(replaceChosen && Array.isArray(payload.confirmedWalls) && sameSet(payload.confirmedWalls, affectedNames))) {
    // The rep decides on the phone (or what they agreed to is no longer what would be replaced). Nothing has been written.
    return { ...empty, reportId, needsConfirm: affectedNames, skipped }
  }

  const ctx = { orgId, reportId, opportunityId, jobId }
  const created: string[] = []
  const updated: string[] = []
  const keptOldNames: string[] = []
  const replacedNames: string[] = []
  const noteParts: Array<{ verb: 'replaced' | 'added'; name: string }> = []
  let nextSort = existing.reduce((m, r) => Math.max(m, Number(r.sort_order) || 0), -1) + 1

  const writeUpdate = async (row: Row, e: LidarElevationMeasurement) => {
    // Compare-and-set on the wall version read above: a web save in between makes this match nothing (never overwritten).
    let update = (p: Record<string, unknown>) => {
      const q = supabase.from('job_measure_elevations').update(p).eq('id', row.id).eq('org_id', orgId).eq('report_id', reportId)
      return (row.updated_at ? q.eq('updated_at', row.updated_at as string) : q.is('updated_at', null)).select('id')
    }
    const { error, data } = await withOptionalColumns({ ...incomingValues(e), ...scanProvenance(e), lidar_ingested_at: now, updated_at: now }, (p) => update(p))
    if (error) throw error
    if (!Array.isArray(data) || data.length === 0) throw new ExteriorMeasureConflictError('The measure changed while this scan was being saved. Scan again.')
    await replaceOpenings(supabase, ctx, row.id, cleanOpenings(e.openings))
    updated.push(row.id)
  }

  // Called once, after the walls: also when the loop stops part-way, so walls already written are never left unnoted.
  const finishReport = async () => {
    if (noteParts.length > 0) {
      // The report goes back to draft and its notes say what was replaced / added, written only AFTER the walls so a
      // failure before any wall is written leaves no false note. Version-checked; on a clash with a web save, re-read and
      // try again (the note is an append, so a retry is safe).
      const tz = await loadOrgTimeZone(supabase, orgId)
      const stamp = formatInTimeZone(new Date(now), tz, 'yyyy-MM-dd HH:mm zzz')
      const what = ['replaced', 'added']
        .map((verb) => {
          const names = noteParts.filter((n) => n.verb === verb).map((n) => n.name)
          return names.length ? `${verb} ${names.join(', ')}` : ''
        })
        .filter(Boolean)
        .join('; ')
      for (let attempt = 0; ; attempt += 1) {
        const cur = attempt === 0 ? report : await findReport()
        if (!cur) throw new ExteriorMeasureConflictError('The measure changed while this scan was being saved. Scan again.')
        const line = `[${stamp}] Scan by ${opts.userName?.trim() || 'a team member'} ${what}${cur.status === 'reviewed' || cur.status === 'final' ? `; report was ${cur.status}, returned to draft` : ''}.`
        // Newest lines win when the notes get long: trim from the front.
        const notes = [cur.notes, line].filter(Boolean).join('\n').slice(-4000)
        let claim = supabase.from('job_measure_reports').update({ status: 'draft', notes, updated_by: userId, updated_at: now }).eq('id', reportId).eq('org_id', orgId)
        claim = cur.updated_at ? claim.eq('updated_at', cur.updated_at) : claim.is('updated_at', null)
        const { data: claimed, error: claimError } = await claim.select('id')
        if (claimError) throw claimError
        if (claimed && claimed.length > 0) return
        if (attempt >= 2) throw new ExteriorMeasureConflictError('The measure changed while this scan was being saved. Scan again.')
      }
    } else if (created.length + updated.length > 0) {
      // The report's updated_at is the version an open web page checks before it saves.
      const { error } = await supabase.from('job_measure_reports').update({ updated_by: userId, updated_at: now }).eq('id', reportId).eq('org_id', orgId)
      if (error) throw error
    }
  }

  try {
    for (const plan of plans) {
      const e = withData[plan.index]
      if (keepOld && reasonFor(plan)) {
        keptOldNames.push(nameOf(plan))
        continue
      }
      const wasAffected = !!reasonFor(plan)
      if (plan.action === 'update') {
        await writeUpdate(existing.find((r) => r.id === plan.existingId)!, e)
        if (wasAffected) { replacedNames.push(nameOf(plan)); noteParts.push({ verb: 'replaced', name: nameOf(plan) }) }
        continue
      }
      const id = crypto.randomUUID()
      const row = {
        id,
        org_id: orgId,
        report_id: reportId,
        opportunity_id: opportunityId,
        job_id: jobId,
        elevation_name: plan.name,
        sort_order: nextSort,
        ...incomingValues(e),
        ...scanProvenance(e),
        client_face_id: plan.clientFaceId,
        lidar_ingested_at: now,
        updated_at: now,
      }
      const { error } = await withOptionalColumns(row, (p) => supabase.from('job_measure_elevations').insert(p))
      if (error) {
        // Same phone wall id uploaded twice at once: the other request made it, so treat this as an update of that row.
        if (error.code === '23505' && plan.clientFaceId) {
          const { data: winner, error: winnerError } = await supabase
            .from('job_measure_elevations')
            .select('*')
            .eq('org_id', orgId)
            .eq('report_id', reportId)
            .eq('client_face_id', plan.clientFaceId)
            .maybeSingle()
          if (winnerError) throw winnerError
          if (winner) {
            await writeUpdate(winner as Row, e)
            if (wasAffected) { replacedNames.push(nameOf(plan)); noteParts.push({ verb: 'replaced', name: nameOf(plan) }) }
            continue
          }
        }
        throw error
      }
      nextSort += 1
      await replaceOpenings(supabase, ctx, id, cleanOpenings(e.openings))
      created.push(id)
      if (wasAffected) { replacedNames.push(plan.name); noteParts.push({ verb: 'added', name: plan.name }) }
    }
  } catch (loopError) {
    // Stopped part-way (a clash, an error): walls already written still get their note + draft status before we rethrow.
    if (created.length + updated.length > 0) {
      try {
        await finishReport()
      } catch {
        const base = loopError instanceof Error ? loopError.message : 'The scan could not be saved.'
        const failed = new ExteriorMeasureConflictError(`${base} Some walls were already updated and the report note could not be written; check the report.`)
        throw failed
      }
    }
    throw loopError
  }
  await finishReport()

  return {
    reportId,
    elevationIds: [...created, ...updated],
    created,
    updated,
    needsConfirm: null,
    keptOld: keptOldNames,
    replaced: replacedNames,
    skipped,
  }
}

/**
 * The upload route's answer when nothing was written: the rep has to decide (409 `needs_confirm`, names only), or the scan
 * held no measurable wall (400). Null when something was saved or deliberately kept.
 */
export function ingestRefusal(r: LidarIngestResult): { status: number; body: Record<string, unknown> } | null {
  if (r.needsConfirm) {
    return {
      status: 409,
      body: {
        code: 'needs_confirm',
        affected: r.needsConfirm,
        error: 'This report was already finalized (or these walls were edited by hand). Replace with the new scan?',
      },
    }
  }
  if (r.created.length + r.updated.length + r.keptOld.length === 0) {
    return { status: 400, body: { error: 'The scan did not contain any measurable walls. Nothing was saved.' } }
  }
  return null
}
