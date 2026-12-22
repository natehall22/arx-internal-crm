/**
 * Fleet & equipment — the log and problem writers, and the crew phone's start of day (server only, service client). Every write
 * is one function with its permission check and an `ai_audit_log` row (`equipment.*`), like lib/equipment-db.ts. No money anywhere
 * (owner, 2026-12-22): no cost, vendor or receipt; costs live in the company's accounting tool.
 *
 *  - Office log: Service (resets that service's interval, through `markEquipmentServiced`) / Repair (closes the problems it names)
 *    / Inspection. Managers only.
 *  - Problem: from the office (managers, or the person / a crew member who has the piece) or the crew phone. "Can it still be used?"
 *    No → Out of service until a Repair closes it. ONE Task (+ bell) for the fleet person (`fleetTaskPerson`); the log id and the
 *    Task id are derived from the phone's tap id, so a resend never makes a second problem or Task.
 *  - Crew "All good": one Inspection per rig piece per company day (id derived from piece + day), optional miles / hours reading.
 *
 * Before migration 202612220090 the log table is missing: readers answer `ready: false`, writers 503 with a plain message.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  asksReading,
  crewDueSoon,
  meterOf,
  parseLogInput,
  parseMeter,
  parseProblemInput,
  problemTaskBody,
  takesDailyCheck,
  type CrewGear,
  type Fail,
  type LogKind,
} from '@/lib/equipment'
import {
  FLEET_NOT_READY,
  fleetTaskId,
  fleetTaskPerson,
  listEquipment,
  loadClockedIn,
  loadOpenProblems,
  makeFleetTask,
  markEquipmentServiced,
  raiseMeter,
  type EquipmentList,
  type EquipmentRow,
  type StockActor,
} from '@/lib/equipment-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { addDaysYmd, isYmd, ymdInZone } from '@/lib/service-plans'
import { zonedInstant } from '@/lib/timezone'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { isUuid } from '@/lib/uuid'

const NOT_FOUND: Fail = { ok: false, status: 404, error: 'Not found' }

/** The ONE place a problem's picture lives: the files bucket, under the piece, named by the problem's id (= the tap id). */
export function problemPhotoPath(orgId: string, equipmentId: string, problemId: string): string {
  return `${orgId}/equipment/${equipmentId}/${problemId}.jpg`
}

/** One picture per problem, an image, at most this big (it is shrunk on the phone first). */
export const PROBLEM_PHOTO_MAX_BYTES = 15 * 1024 * 1024

/**
 * A signed upload for a problem's picture (the crew photo queue and the office panel call this through their routes). Allowed only
 * for the reporter's own problem: a problem id this tap is about to create (no row yet), or an existing OPEN problem on this piece
 * that this crew / person reported and that has no picture recorded yet. A recorded picture is never overwritten.
 */
export async function registerProblemPhoto(admin: SupabaseClient, orgId: string, equipmentId: string, problemId: unknown, who: { crewSubId: string | null; userId: string | null }): Promise<{ photoId: string; storagePath: string; bucket: string; signedUploadToken: string } | Fail> {
  if (!isUuid(problemId) || !isUuid(equipmentId)) return { ok: false, status: 400, error: 'Missing problem id' }
  const { data } = await orgDb(admin, orgId).from('equipment_logs').select('equipment_id, kind, resolved_at, photo_path, crew_sub_id, created_by').eq('id', problemId as string).maybeSingle()
  const row = data as { equipment_id: string; kind: string; resolved_at: string | null; photo_path: string | null; crew_sub_id: string | null; created_by: string | null } | null
  if (row) {
    const mine = (who.crewSubId && row.crew_sub_id === who.crewSubId) || (who.userId && row.created_by === who.userId)
    if (row.kind !== 'problem' || row.equipment_id !== equipmentId || row.resolved_at || !mine) return { ok: false, status: 403, error: 'You can add a picture only to your own open report.' }
    if (row.photo_path) return { ok: false, status: 409, error: 'This report already has its picture.' }
  }
  const { FILES_BUCKET } = await import('@/lib/files/storage')
  const storagePath = problemPhotoPath(orgId, equipmentId, problemId as string)
  // Upsert only until the picture is recorded (a retried upload before that replaces its own half-sent file).
  const { data: signed, error } = await admin.storage.from(FILES_BUCKET).createSignedUploadUrl(storagePath, { upsert: true })
  if (error || !signed?.token) return { ok: false, status: 500, error: 'Could not start the upload. Try again.' }
  return { photoId: problemId as string, storagePath, bucket: FILES_BUCKET, signedUploadToken: signed.token }
}

/**
 * Record a problem's picture once it is really in storage: an image, at most PROBLEM_PHOTO_MAX_BYTES (else the file is removed).
 * 'no_row' = the report itself has not arrived yet (the phone sends them separately): try again later.
 */
export async function attachProblemPhoto(admin: SupabaseClient, orgId: string, equipmentId: string, problemId: string): Promise<'ok' | 'missing' | 'bad' | 'no_row'> {
  if (!isUuid(problemId) || !isUuid(equipmentId)) return 'bad'
  const { FILES_BUCKET } = await import('@/lib/files/storage')
  const path = problemPhotoPath(orgId, equipmentId, problemId)
  const folder = path.slice(0, path.lastIndexOf('/'))
  const { data: files } = await admin.storage.from(FILES_BUCKET).list(folder, { search: `${problemId}.jpg`, limit: 5 })
  const file = ((files ?? []) as Array<{ name: string; metadata?: { size?: number; mimetype?: string } | null }>).find((f) => f.name === `${problemId}.jpg`)
  if (!file) return 'missing'
  const size = Number(file.metadata?.size ?? 0)
  // The type from the file's own bytes (lib/file-sniff.ts), never the claimed one: photos only, SVG refused.
  const { checkStoredUpload } = await import('@/lib/storage-head')
  const content = size > PROBLEM_PHOTO_MAX_BYTES ? ({ ok: false, reason: 'refused' } as const) : await checkStoredUpload(admin, FILES_BUCKET, path, 'photo')
  if (!content.ok && content.reason === 'unreadable') return 'missing' // try again later; nothing removed
  if (!content.ok) {
    await admin.storage.from(FILES_BUCKET).remove([path])
    return 'bad'
  }
  const { data } = await orgDb(admin, orgId).from('equipment_logs').update({ photo_path: path }).eq('id', problemId).eq('equipment_id', equipmentId).eq('kind', 'problem').is('photo_path', null).select('id')
  if ((data ?? []).length > 0) return 'ok'
  const { data: row } = await orgDb(admin, orgId).from('equipment_logs').select('photo_path').eq('id', problemId).maybeSingle()
  return row ? ((row as { photo_path: string | null }).photo_path === path ? 'ok' : 'bad') : 'no_row'
}

/** A short-lived link to a problem's picture, for someone who may see the piece. Null = no picture (or it never arrived). */
export async function problemPhotoUrl(admin: SupabaseClient, actor: StockActor, equipmentId: string, logId: string, now = new Date()): Promise<string | null> {
  const piece = await visiblePiece(admin, actor, equipmentId, now)
  if ('ok' in piece || !isUuid(logId)) return null
  const { data } = await orgDb(admin, actor.orgId).from('equipment_logs').select('photo_path').eq('id', logId).eq('equipment_id', equipmentId).maybeSingle()
  const path = (data as { photo_path: string | null } | null)?.photo_path
  if (!path) return null
  const { FILES_BUCKET } = await import('@/lib/files/storage')
  const { data: signed } = await admin.storage.from(FILES_BUCKET).createSignedUrl(path, 300)
  return signed?.signedUrl ?? null
}
const MANAGERS_ONLY: Fail = { ok: false, status: 403, error: 'Only owners and the office can change this.' }

async function audit(admin: SupabaseClient, orgId: string, userId: string | null, tool: string, ids: string[], detail: string) {
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  await writeAudit(admin, { orgId, userId, clientId: null, tool, recordIds: ids, result: 'ok', detail }).catch((e) =>
    console.error('[equipment] audit row not written', { tool, error: e instanceof Error ? e.message : e })
  )
}

/** The piece as this person sees it (their list's rules: managers all, others only what they or their crew have). */
async function visiblePiece(admin: SupabaseClient, actor: StockActor, id: string, now: Date): Promise<{ row: EquipmentRow; fleet: boolean; logs: boolean } | Fail> {
  if (!isUuid(id)) return NOT_FOUND
  const list = await listEquipment(admin, actor, now, { places: false })
  if (!list.ready) return NOT_FOUND
  const row = list.rows.find((r) => r.id === id)
  return row ? { row, fleet: list.fleet, logs: list.logs } : NOT_FOUND
}

export type LogRow = { id: string; kind: LogKind | 'problem'; loggedOn: string; meter: number | null; note: string | null; by: string | null; canUse: boolean | null; resolvedAt: string | null; createdAt: string; hasPhoto: boolean }

/** The history of one piece, newest first (at most 100). Same visibility as the list. Nothing here is money. */
export async function listEquipmentLogs(admin: SupabaseClient, actor: StockActor, id: string, now = new Date()): Promise<{ ok: true; ready: boolean; logs: LogRow[] } | Fail> {
  const piece = await visiblePiece(admin, actor, id, now)
  if ('ok' in piece) return piece
  const { data, error } = await orgDb(admin, actor.orgId)
    .from('equipment_logs')
    .select('id, kind, logged_on, meter, note, can_use, resolved_at, created_by, crew_sub_id, created_at, photo_path')
    .eq('equipment_id', id)
    .order('logged_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) {
    if (isMissingTable(error)) return { ok: true, ready: false, logs: [] }
    return { ok: false, status: 500, error: 'Could not load the history' }
  }
  const rows = (data ?? []) as Array<{ id: string; kind: LogKind | 'problem'; logged_on: string; meter: number | string | null; note: string | null; can_use: boolean | null; resolved_at: string | null; created_by: string | null; crew_sub_id: string | null; created_at: string; photo_path?: string | null }>
  const userIds = Array.from(new Set(rows.map((r) => r.created_by).filter((x): x is string => !!x)))
  const crewIds = Array.from(new Set(rows.map((r) => r.crew_sub_id).filter((x): x is string => !!x)))
  const db = orgDb(admin, actor.orgId)
  const [users, crews] = await Promise.all([
    userIds.length ? db.from('users').select('id, full_name').in('id', userIds) : Promise.resolve({ data: [] }),
    crewIds.length ? db.from('sub_contractors').select('id, company_name').in('id', crewIds) : Promise.resolve({ data: [] }),
  ])
  const uName = new Map(((users.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
  const cName = new Map(((crews.data ?? []) as Array<{ id: string; company_name: string | null }>).map((c) => [c.id, c.company_name || 'Crew']))
  return {
    ok: true,
    ready: true,
    logs: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      loggedOn: r.logged_on,
      meter: r.meter === null ? null : Number(r.meter),
      note: r.note,
      by: (r.created_by ? uName.get(r.created_by) ?? null : null) ?? (r.crew_sub_id ? cName.get(r.crew_sub_id) ?? null : null),
      canUse: r.can_use,
      resolvedAt: r.resolved_at,
      createdAt: r.created_at,
      hasPhoto: !!r.photo_path,
    })),
  }
}

/**
 * Office log (managers): Service / Repair / Inspection. The meter reading (miles or hours, by kind) moves the stored reading up;
 * a Service resets that service's interval (date and meter); a Repair closes the open problems it names (only this piece's, only
 * still open). `id` (optional uuid from the screen) makes a double tap save once.
 */
export async function addEquipmentLog(admin: SupabaseClient, actor: StockActor, id: string, raw: unknown, now = new Date()): Promise<{ ok: true; id: string; closed: number } | Fail> {
  if (!actor.manage) return MANAGERS_ONLY
  const piece = await visiblePiece(admin, actor, id, now)
  if ('ok' in piece) return piece
  if (!piece.logs) return FLEET_NOT_READY
  const kind = piece.row.assetKind
  const parsed = parseLogInput(raw, meterOf(kind))
  if (!parsed.ok) return parsed
  const v = parsed.value
  const timeZone = await loadOrgTimeZone(admin, actor.orgId)
  const today = ymdInZone(now, timeZone)
  const day = v.loggedOn ?? today
  if (day > today) return { ok: false, status: 400, error: 'Pick today or an earlier day' }
  const db = orgDb(admin, actor.orgId)
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).id : undefined
  const logId = isUuid(given) ? (given as string) : crypto.randomUUID()
  const { error } = await db.from('equipment_logs').insert({ id: logId, equipment_id: id, kind: v.kind, logged_on: day, meter: v.meter, note: v.note, created_by: actor.id, created_at: now.toISOString() })
  if (error) {
    if (error.code === '23505') return { ok: true, id: logId, closed: 0 }
    if (isMissingTable(error)) return FLEET_NOT_READY
    console.error('[equipment] log failed', error.message)
    return { ok: false, status: 500, error: 'Could not save the log' }
  }
  // After the log is saved: the side effects warn and carry on (lessons: side effects after a commit warn and continue).
  if (v.kind === 'service') {
    const done = await markEquipmentServiced(admin, actor, id, day, now, { meter: v.meter })
    if (!done.ok) console.error('[equipment] service reset failed', { id, error: done.error })
  } else {
    await raiseMeter(admin, actor.orgId, id, kind, v.meter).catch((e) => console.error('[equipment] meter not saved', e))
  }
  let closed = 0
  if (v.kind === 'repair' && v.resolves.length > 0) {
    const { data } = await db.from('equipment_logs').update({ resolved_at: now.toISOString(), resolved_by_log_id: logId }).eq('equipment_id', id).eq('kind', 'problem').is('resolved_at', null).in('id', v.resolves).select('id, task_id')
    const fixedRows = (data ?? []) as Array<{ id: string; task_id: string | null }>
    closed = fixedRows.length
    // Each problem's Task is done too, through the reminders writers ("Fixed: <repair note>" added to its text). A failure warns.
    for (const f of fixedRows) if (f.task_id) await closeProblemTask(admin, actor, f.task_id, v.note, now).catch((e) => console.error('[equipment] problem task not closed', e))
  }
  await audit(admin, actor.orgId, actor.id, `equipment.log_${v.kind}`, [id, logId], closed ? `${v.kind}, closed ${closed} problem(s)` : v.kind)
  return { ok: true, id: logId, closed }
}

/** Mark a problem's Task done with "Fixed: <note>" on it (updateReminder + setReminderDone: their own audit and calendar sync). */
async function closeProblemTask(admin: SupabaseClient, actor: StockActor, taskId: string, note: string | null, now: Date): Promise<void> {
  const { setReminderDone, updateReminder } = await import('@/lib/reminders')
  const { data } = await orgDb(admin, actor.orgId).from('reminders').select('body, done_at').eq('id', taskId).maybeSingle()
  const row = data as { body: string; done_at: string | null } | null
  if (!row || row.done_at) return
  const body = `${row.body}\nFixed: ${note || 'repaired'}`.slice(0, 500)
  const edited = await updateReminder(admin, actor.orgId, { id: actor.id, name: null, seesAll: true, mayEditAll: true }, taskId, { body }, now)
  if (!edited.ok) console.error('[equipment] problem task note not added', edited.error)
  await setReminderDone(admin, actor.orgId, { id: actor.id, seesAll: true }, taskId, true)
}

type Reporter = { orgId: string; userId: string | null; crewSubId: string | null; name: string | null }

/**
 * Open a problem: the log row (Needs attention, or Out of service when it can't be used) and ONE Task (+ bell) for the fleet person.
 * `tapId` (the phone's outbox id or the screen's) makes the whole thing idempotent: the log id IS the tap id and the Task id is
 * derived from it, so a resend answers OK and changes nothing.
 */
async function openProblem(admin: SupabaseClient, who: Reporter, piece: { id: string; name: string; serviceAssigneeId: string | null }, input: { canUse: boolean; note: string | null }, day: string, tapId: string, now: Date): Promise<{ ok: true; id: string; replay: boolean } | Fail> {
  const db = orgDb(admin, who.orgId)
  const taskId = fleetTaskId(who.orgId, piece.id, 'problem', tapId)
  // The picture is recorded only once it is really stored (attachProblemPhoto), never here.
  const { error } = await db.from('equipment_logs').insert({ id: tapId, equipment_id: piece.id, kind: 'problem', logged_on: day, note: input.note, can_use: input.canUse, created_by: who.userId, crew_sub_id: who.crewSubId, task_id: taskId, created_at: now.toISOString() })
  let replay = false
  if (error) {
    if (isMissingTable(error)) return FLEET_NOT_READY
    if (error.code !== '23505') {
      console.error('[equipment] problem failed', error.message)
      return { ok: false, status: 500, error: 'Could not send the problem' }
    }
    // A resend: the stored problem decides (same piece only). Its Task is still made below if the first try lost it.
    const { data } = await db.from('equipment_logs').select('equipment_id, resolved_at').eq('id', tapId).maybeSingle()
    const stored = data as { equipment_id: string; resolved_at: string | null } | null
    if (!stored || stored.equipment_id !== piece.id) return { ok: false, status: 409, error: 'That report was already sent for something else.' }
    if (stored.resolved_at) return { ok: true, id: tapId, replay: true }
    replay = true
  }
  await ensureProblemTask(admin, who.orgId, piece, { id: tapId, note: input.note, canUse: input.canUse }, now, who.name ?? 'Fleet')
  if (!replay) await audit(admin, who.orgId, who.userId, 'equipment.problem', [piece.id, tapId], input.canUse ? 'Problem reported' : 'Out of service reported')
  return { ok: true, id: tapId, replay }
}

/** The problem's ONE Task (id derived from the problem id, so making it again is a no-op). */
async function ensureProblemTask(admin: SupabaseClient, orgId: string, piece: { id: string; name: string; serviceAssigneeId: string | null }, problem: { id: string; note: string | null; canUse: boolean }, now: Date, bellFrom: string | null): Promise<'made' | 'exists' | 'failed' | 'nobody'> {
  const person = await fleetTaskPerson(admin, orgId, piece.serviceAssigneeId)
  if (!person) return 'nobody'
  const made = await makeFleetTask(admin, orgId, person, { id: fleetTaskId(orgId, piece.id, 'problem', problem.id), dueOn: ymdInZone(now, await loadOrgTimeZone(admin, orgId)), body: problemTaskBody(piece.name, problem.note, problem.canUse) }, now, bellFrom ? { bellFrom } : {})
  if (made === 'failed') console.error('[equipment] problem task not made', { pieceId: piece.id })
  return made
}

/** Morning sweep (cron): every open problem has its Task (a report whose Task step failed gets one now). */
export async function ensureProblemTasks(admin: SupabaseClient, orgId: string, now = new Date()): Promise<{ made: number }> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('equipment_logs').select('id, equipment_id, note, can_use, task_id').eq('kind', 'problem').is('resolved_at', null).limit(500)
  if (error) return { made: 0 }
  const rows = (data ?? []) as Array<{ id: string; equipment_id: string; note: string | null; can_use: boolean | null; task_id: string | null }>
  if (rows.length === 0) return { made: 0 }
  const ids = rows.map((r) => fleetTaskId(orgId, r.equipment_id, 'problem', r.id))
  const { data: have } = await db.from('reminders').select('id').in('id', ids)
  const exists = new Set(((have ?? []) as Array<{ id: string }>).map((r) => r.id))
  const missing = rows.filter((r) => !exists.has(fleetTaskId(orgId, r.equipment_id, 'problem', r.id)))
  if (missing.length === 0) return { made: 0 }
  const { data: pieces } = await db.from('equipment').select('id, name, service_assignee_user_id, active').in('id', Array.from(new Set(missing.map((r) => r.equipment_id))))
  const byId = new Map(((pieces ?? []) as Array<{ id: string; name: string; service_assignee_user_id: string | null; active: boolean }>).filter((p) => p.active).map((p) => [p.id, p]))
  let made = 0
  for (const r of missing) {
    const p = byId.get(r.equipment_id)
    if (!p) continue
    if ((await ensureProblemTask(admin, orgId, { id: p.id, name: p.name, serviceAssigneeId: p.service_assignee_user_id }, { id: r.id, note: r.note, canUse: r.can_use !== false }, now, null)) === 'made') made++
  }
  return { made }
}

/** A problem from the office or a signed-in person who has the piece (managers: any piece; others: their own / their crew's). */
export async function reportEquipmentProblem(admin: SupabaseClient, actor: StockActor & { name?: string | null }, id: string, raw: unknown, now = new Date()): Promise<{ ok: true; id: string; photo: boolean } | Fail> {
  const piece = await visiblePiece(admin, actor, id, now)
  if ('ok' in piece) return piece
  if (!piece.logs) return FLEET_NOT_READY
  const parsed = parseProblemInput(raw)
  if (!parsed.ok) return parsed
  const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).id : undefined
  const tapId = isUuid(given) ? (given as string) : crypto.randomUUID()
  const day = ymdInZone(now, await loadOrgTimeZone(admin, actor.orgId))
  const r = await openProblem(admin, { orgId: actor.orgId, userId: actor.id, crewSubId: null, name: actor.name ?? null }, { id, name: piece.row.name, serviceAssigneeId: piece.row.serviceAssigneeId }, parsed.value, day, tapId, now)
  if (!r.ok) return r
  // The screen uploads the picture first; it is recorded only if it really arrived (an image, not too big).
  const wantPhoto = raw && typeof raw === 'object' && (raw as Record<string, unknown>).photo === true
  const photo = wantPhoto ? (await attachProblemPhoto(admin, actor.orgId, id, tapId)) === 'ok' : false
  return { ok: true, id: r.id, photo }
}

/* ---- crew phone ------------------------------------------------------------------------------------------------------- */

export type CrewLink = { orgId: string; subId: string; crewName: string }

/** This crew's pieces (assigned to the crew), with status. Never money, never the office service person. Null before the migration. */
async function crewGear(admin: SupabaseClient, crew: CrewLink, now: Date): Promise<{ rows: EquipmentRow[]; today: string; timeZone: string } | null> {
  // The crew's view = a manager's list narrowed to this crew (the link authorizes this crew only; the actor never writes).
  const list = await listEquipment(admin, { id: '00000000-0000-4000-8000-000000000000', orgId: crew.orgId, manage: true }, now, { places: false })
  if (!list.ready || !list.logs) return null
  const timeZone = await loadOrgTimeZone(admin, crew.orgId)
  return { rows: list.rows.filter((r) => r.crewId === crew.subId), today: list.today, timeZone }
}

export type CrewFleetView = {
  gear: CrewGear[]
  /** When this crew's rig check was done today (ISO), or null. */
  checkedAt: string | null
  /** Problems this crew reported that the office fixed in the last 3 days: "Truck 3: brakes — fixed". */
  fixed: string[]
  /** The machines today's stops need (truck-sheet machine list: id + name). */
  needed: Array<{ itemId: string; name: string }>
}

/** The crew page's fleet facts for today. Null = no fleet (switch off, migration not applied, or nothing assigned and nothing needed). */
export async function loadCrewFleet(admin: SupabaseClient, crew: CrewLink, neededIds: readonly string[], now = new Date()): Promise<CrewFleetView | null> {
  const g = await crewGear(admin, crew, now)
  if (!g) return null
  const db = orgDb(admin, crew.orgId)
  const ids = g.rows.map((r) => r.id)
  const [checks, fixed, readings, names] = await Promise.all([
    ids.length ? db.from('equipment_logs').select('created_at').eq('crew_sub_id', crew.subId).eq('kind', 'inspection').eq('logged_on', g.today).order('created_at', { ascending: true }).limit(1) : Promise.resolve({ data: [] }),
    ids.length
      ? db.from('equipment_logs').select('equipment_id, note, resolved_at').eq('crew_sub_id', crew.subId).eq('kind', 'problem').gte('resolved_at', zonedInstant(addDaysYmd(g.today, -3), '00:00', g.timeZone).toISOString()).in('equipment_id', ids).limit(20)
      : Promise.resolve({ data: [] }),
    // The latest reading per piece (one small read each; a crew has a handful of pieces).
    Promise.all(g.rows.filter((r) => meterOf(r.assetKind)).map((r) => db.from('equipment_logs').select('equipment_id, logged_on').eq('equipment_id', r.id).not('meter', 'is', null).order('logged_on', { ascending: false }).limit(1))).then((all) => ({ data: all.flatMap((x) => (x.data ?? []) as unknown[]) })),
    neededIds.length ? import('@/lib/truck-sheet-db').then((m) => m.loadEquipmentNames(admin, crew.orgId, [...neededIds])) : Promise.resolve(new Map<string, string>()),
  ])
  const lastReading = new Map<string, string>()
  for (const r of (readings.data ?? []) as Array<{ equipment_id: string; logged_on: string }>) if (!lastReading.has(r.equipment_id)) lastReading.set(r.equipment_id, r.logged_on)
  const byId = new Map(g.rows.map((r) => [r.id, r]))
  const gear: CrewGear[] = g.rows.map((r) => ({
    id: r.id,
    name: r.name,
    assetKind: r.assetKind,
    machineItemId: r.machineItemId,
    status: r.status,
    why: r.why,
    dueSoon: crewDueSoon(r, g.today),
    asksReading: takesDailyCheck(r.assetKind) && asksReading(r, lastReading.get(r.id) ?? null, g.today),
    meter: meterOf(r.assetKind),
  }))
  if (gear.length === 0 && neededIds.length === 0) return null
  return {
    gear,
    checkedAt: ((checks.data ?? []) as Array<{ created_at: string }>)[0]?.created_at ?? null,
    fixed: ((fixed.data ?? []) as Array<{ equipment_id: string; note: string | null }>).map((f) => `${byId.get(f.equipment_id)?.name ?? 'Equipment'}${f.note ? `: ${f.note}` : ''} — fixed`),
    needed: neededIds.map((itemId) => ({ itemId, name: names.get(itemId) ?? 'machine' })),
  }
}

/**
 * "All good, let's go" (crew lead): one Inspection per rig piece (vehicles / trailers assigned to the crew) for the company day it was
 * tapped. The id is derived from (piece, day), so a resend or a second tap is a no-op. `readings` = { pieceId: miles | hours } for
 * pieces the card asked about (optional; moves the stored reading up).
 */
export async function crewAllGood(admin: SupabaseClient, crew: CrewLink, day: string, readings: unknown, now = new Date()): Promise<{ ok: true; logged: number; alreadyChecked: number } | Fail> {
  if (!isYmd(day)) return { ok: false, status: 400, error: 'Bad day' }
  const g = await crewGear(admin, crew, now)
  if (!g) return FLEET_NOT_READY
  const rig = g.rows.filter((r) => takesDailyCheck(r.assetKind))
  const given = readings && typeof readings === 'object' && !Array.isArray(readings) ? (readings as Record<string, unknown>) : {}
  const db = orgDb(admin, crew.orgId)
  let logged = 0
  let alreadyChecked = 0
  for (const r of rig) {
    const unit = meterOf(r.assetKind)
    const meter = unit ? parseMeter(given[r.id], unit) : null
    const reading = meter === 'bad' || meter === undefined ? null : meter
    // One check per piece, crew and day: a piece swapped to another crew mid-day gets that crew's own check.
    const id = fleetTaskId(crew.orgId, r.id, 'check', `${crew.subId}:${day}`)
    const { error } = await db.from('equipment_logs').insert({ id, equipment_id: r.id, kind: 'inspection', logged_on: day, meter: reading, note: 'Daily check: all good', crew_sub_id: crew.subId, created_at: now.toISOString() })
    if (error && error.code !== '23505') {
      if (isMissingTable(error)) return FLEET_NOT_READY
      console.error('[equipment] crew check failed', error.message)
      return { ok: false, status: 500, error: 'Could not save the check' }
    }
    if (error) alreadyChecked++
    else logged++
    await raiseMeter(admin, crew.orgId, r.id, r.assetKind, reading).catch(() => undefined)
  }
  if (logged > 0) await audit(admin, crew.orgId, null, 'equipment.crew_check', rig.map((r) => r.id), `${crew.crewName}: all good`)
  return { ok: true, logged, alreadyChecked }
}

/** "Something's wrong" from the crew phone (lead or any crew member): only a piece assigned to this crew. Idempotent by tap id. */
export async function crewReportProblem(admin: SupabaseClient, crew: CrewLink, raw: unknown, day: string, now = new Date()): Promise<{ ok: true; id: string } | Fail> {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  if (!isUuid(b.tapId)) return { ok: false, status: 400, error: 'Missing tap id' }
  const parsed = parseProblemInput(b)
  if (!parsed.ok) return parsed
  const g = await crewGear(admin, crew, now)
  if (!g) return FLEET_NOT_READY
  const piece = isUuid(b.equipmentId) ? g.rows.find((r) => r.id === b.equipmentId) : undefined
  if (!piece) return { ok: false, status: 404, error: 'That isn’t assigned to your crew any more. Tell the office.' }
  // serviceAssigneeId comes from the manager-shaped list (server side only; never sent to the phone).
  const r = await openProblem(admin, { orgId: crew.orgId, userId: null, crewSubId: crew.subId, name: crew.crewName }, { id: piece.id, name: piece.name, serviceAssigneeId: piece.serviceAssigneeId }, parsed.value, isYmd(day) ? day : g.today, b.tapId as string, now)
  return r.ok ? { ok: true, id: r.id } : r
}

/** The crew photo route's check: is this piece assigned to the link's crew right now. */
export async function crewHasPiece(admin: SupabaseClient, crew: CrewLink, equipmentId: string, now = new Date()): Promise<boolean> {
  if (!isUuid(equipmentId)) return false
  const g = await crewGear(admin, crew, now)
  return !!g?.rows.some((r) => r.id === equipmentId)
}

/* ---- office: which crews checked their rig today ---------------------------------------------------------------------- */

export const CHECK_GRACE_MINUTES = 30

export type CrewCheckRow = { crewId: string; crewName: string; checkedAt: string | null; late: boolean }

/**
 * Every crew with a rig (vehicles / trailers) and whether it did "All good" today. `late` = no check yet and the crew has been clocked
 * in on a job for CHECK_GRACE_MINUTES or more (Today's "Needs you" line; never a push). Empty before the migration.
 */
export async function loadCrewChecks(admin: SupabaseClient, orgId: string, now = new Date(), given?: EquipmentList): Promise<CrewCheckRow[]> {
  const list = given ?? (await listEquipment(admin, { id: '00000000-0000-4000-8000-000000000000', orgId, manage: true }, now, { places: false }))
  if (!list.ready || !list.logs) return []
  const crews = new Map<string, string>()
  for (const r of list.rows) if (r.crewId && takesDailyCheck(r.assetKind)) crews.set(r.crewId, r.crewName ?? 'Crew')
  if (crews.size === 0) return []
  const db = orgDb(admin, orgId)
  const { data } = await db.from('equipment_logs').select('crew_sub_id, created_at').eq('kind', 'inspection').eq('logged_on', list.today).in('crew_sub_id', Array.from(crews.keys())).order('created_at', { ascending: true })
  const checked = new Map<string, string>()
  for (const c of (data ?? []) as Array<{ crew_sub_id: string; created_at: string }>) if (!checked.has(c.crew_sub_id)) checked.set(c.crew_sub_id, c.created_at)
  const timeZone = await loadOrgTimeZone(admin, orgId)
  const clock = await loadClockedIn(admin, orgId, list.today, timeZone, Array.from(crews.keys()), { withStarts: true })
  return Array.from(crews.entries())
    .map(([crewId, crewName]) => {
      const since = clock.crewStarts?.get(crewId) ?? null
      const late = !checked.has(crewId) && !!since && now.getTime() - Date.parse(since) >= CHECK_GRACE_MINUTES * 60_000
      return { crewId, crewName, checkedAt: checked.get(crewId) ?? null, late }
    })
    .sort((a, b) => a.crewName.localeCompare(b.crewName))
}

/**
 * Today's "Needs you" fleet lines from ONE list read: pieces that are Out of service / Need attention / Service due (status
 * function), how many are out of service, and crews late on their rig check. Before the fleet migration: service due by date only.
 */
export async function loadFleetNeedsYou(admin: SupabaseClient, orgId: string, now = new Date()): Promise<{ count: number; down: number; lateCrews: string[] } | null> {
  const list = await listEquipment(admin, { id: '00000000-0000-4000-8000-000000000000', orgId, manage: true }, now, { places: false }).catch(() => null)
  if (!list || !list.ready) return null
  if (!list.fleet) return { count: list.rows.filter((r) => r.serviceDue).length, down: 0, lateCrews: [] }
  const needs = list.rows.filter((r) => r.status === 'out_of_service' || r.status === 'needs_attention' || r.status === 'service_due')
  const checks = list.logs ? await loadCrewChecks(admin, orgId, now, list).catch(() => []) : []
  return { count: needs.length, down: needs.filter((r) => r.status === 'out_of_service').length, lateCrews: checks.filter((c) => c.late).map((c) => c.crewName) }
}

export { loadOpenProblems }
