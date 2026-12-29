/**
 * Permits on a job, and the permit office's inspections under each (always "permit inspection": a plain "inspection" is a sales visit).
 * Pure rules, client-safe. Server: lib/job-permits-db.ts. Tables: job_permits, job_permit_inspections (migration 202612290200).
 */
import type { FieldChange } from '@/lib/change-log'
import { addDaysToDateOnly } from '@/lib/date-only'
import { isYmd } from '@/lib/job-schedule'
import { ymdLabel } from '@/lib/ymd-label'

/** Offered in the box; any other words may be typed. "Building" is the one whose number the crew sheet and job packet print. */
export const PERMIT_TYPES = ['Building', 'Electrical', 'Plumbing', 'Mechanical', 'Roofing', 'Septic / well', 'Driveway', 'Zoning'] as const // roofing-ok: a kind of city permit any builder may need, only a suggestion in the box
export const PERMIT_INSPECTION_TYPES = ['Footing', 'Foundation', 'Framing', 'Rough-in', 'Insulation', 'Final'] as const

export const PERMIT_STATUSES = ['pending', 'approved', 'denied'] as const
export type PermitStatus = (typeof PERMIT_STATUSES)[number]
export const PERMIT_STATUS_LABELS: Record<PermitStatus, string> = { pending: 'Waiting on approval', approved: 'Approved', denied: 'Denied' }

export const PERMIT_INSPECTION_RESULTS = ['scheduled', 'passed', 'failed'] as const
export type PermitInspectionResult = (typeof PERMIT_INSPECTION_RESULTS)[number]
export const PERMIT_INSPECTION_RESULT_LABELS: Record<PermitInspectionResult, string> = { scheduled: 'Scheduled', passed: 'Passed', failed: 'Failed' }

/** A permit is on Today from this many days before it expires. */
export const PERMIT_EXPIRING_DAYS = 30

export type PermitInspection = {
  id: string
  type: string
  date: string
  result: PermitInspectionResult
  note: string | null
  /** null for somebody who may not see the job's money. */
  fee: number | null
  stageId: string | null
  reinspectionOf: string | null
  /** The re-inspection fee is one of the job's costs, and the amount that line holds (null without money access). */
  inCosts: boolean
  costAmount: number | null
  createdAt: string
}
export type PermitFile = { id: string; name: string; replaced: boolean }
export type JobPermit = {
  /** null = the job's one old permit, still read from the job's own fields: the first change makes it a row. */
  id: string | null
  type: string
  number: string | null
  status: PermitStatus
  pulledBy: string | null
  fee: number | null
  appliedOn: string | null
  issuedOn: string | null
  expiresOn: string | null
  note: string | null
  removed: boolean
  files: PermitFile[]
  /** The fee is already one of the job's costs, and the amount that cost line holds (null without money access). */
  inCosts: boolean
  costAmount: number | null
  inspections: PermitInspection[]
}

/** A stage of the job's schedule: the crew's booked day, else the planned one. */
export type PermitStage = { id: string; key: string; name: string; date: string; dependsOn: string[]; done: boolean }

/** What GET /api/ops/jobs/[id]/permits answers. `ready: false` = the database update is not in yet: the old one-permit card shows. */
export type JobPermitsPayload =
  | { ready: false }
  | { ready: true; permits: JobPermit[]; canEdit: boolean; canSeeMoney: boolean; canAddCost: boolean; todayYmd: string; stages: PermitStage[] }

/** "Building permit"; a type that already says permit is left alone. */
export const permitName = (type: string): string => (/\bpermit$/i.test(type.trim()) ? type.trim() : `${type.trim()} permit`)

/** "Electrical rough-in permit inspection". */
export const permitInspectionName = (permitType: string, type: string): string => `${permitType} ${type.charAt(0).toLowerCase()}${type.slice(1)} permit inspection`

/* ---- what needs somebody -------------------------------------------------------------------------------------------------------- */

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const comesAfter = (a: PermitInspection, b: PermitInspection) => a.date > b.date || (a.date === b.date && a.createdAt > b.createdAt)

/** This one was looked at again: its own re-inspection, or a later one of the same kind on this permit. */
const answeredLater = (f: PermitInspection, all: readonly PermitInspection[]) => all.some((i) => i.id !== f.id && (i.reinspectionOf === f.id || (sameWords(i.type, f.type) && comesAfter(i, f))))

/** Failed permit inspections with no date to be looked at again: no re-inspection of it, and no later one of the same kind on this permit. */
export function failedWithoutReinspection(inspections: readonly PermitInspection[]): PermitInspection[] {
  return inspections.filter((f) => f.result === 'failed' && !answeredLater(f, inspections))
}

/** Failed and not passed (or failed again) since: a re-inspection that is only booked changes nothing yet. */
export function stillFailed(inspections: readonly PermitInspection[]): PermitInspection[] {
  const answered = inspections.filter((i) => i.result !== 'scheduled')
  return answered.filter((f) => f.result === 'failed' && !answeredLater(f, answered))
}

/** Scheduled ones whose day has passed (the company's day) and nobody has said how they went. */
export function waitingForResult(inspections: readonly PermitInspection[], todayYmd: string): PermitInspection[] {
  return inspections.filter((i) => i.result === 'scheduled' && i.date < todayYmd && !answeredLater(i, inspections))
}

/** The final permit inspection passed: the permit has done its work, so its end date no longer matters. */
const isClosed = (inspections: readonly PermitInspection[]) => inspections.some((i) => i.result === 'passed' && /\bfinal\b/i.test(i.type))

export function permitExpiring(p: Pick<JobPermit, 'status' | 'expiresOn' | 'removed' | 'inspections'>, todayYmd: string): boolean {
  return !p.removed && p.status !== 'denied' && !!p.expiresOn && p.expiresOn <= addDaysToDateOnly(todayYmd, PERMIT_EXPIRING_DAYS) && !isClosed(p.inspections)
}

/** The first unfinished stage that waits (straight, or through others) on this one. Uses the schedule's own links only. */
export function nextStageWaiting(stages: readonly PermitStage[], stageId: string | null): PermitStage | null {
  const from = stages.find((s) => s.id === stageId)
  if (!from) return null
  const seen = new Set([from.key])
  for (let grew = true; grew; ) {
    grew = false
    for (const s of stages) if (!seen.has(s.key) && s.dependsOn.some((k) => seen.has(k))) { seen.add(s.key); grew = true }
  }
  return stages.filter((s) => s.id !== from.id && seen.has(s.key) && !s.done).sort((a, b) => a.date.localeCompare(b.date))[0] ?? null
}

/** A day with its year only when that is not this year. */
export const permitDay = (ymd: string, todayYmd: string): string => (ymd.slice(0, 4) === todayYmd.slice(0, 4) ? ymdLabel(ymd) : `${ymdLabel(ymd)}, ${ymd.slice(0, 4)}`)

/** Around a failed permit inspection: who has to fix it, and the later work already set to start. A warning only; nothing is moved or stopped. */
export function failedNotes(p: Pick<JobPermit, 'pulledBy'>, i: PermitInspection, stages: readonly PermitStage[], todayYmd: string): string[] {
  const next = nextStageWaiting(stages, i.stageId)
  return [...(next ? [`${next.name} ${next.date < todayYmd ? 'was' : 'is'} set for ${ymdLabel(next.date)}.`] : []), ...(p.pulledBy ? [`To fix: ${p.pulledBy}.`] : [])]
}

/** What a permit's line on the job says: its problem when it has one, else its own status. Problems sort first (`rank`). */
export function permitBadge(p: JobPermit, todayYmd: string): { label: string; tone: 'danger' | 'warning' | 'success'; rank: number } {
  if (failedWithoutReinspection(p.inspections).length) return { label: 'Inspection failed', tone: 'danger', rank: 0 }
  if (p.status === 'denied') return { label: PERMIT_STATUS_LABELS.denied, tone: 'danger', rank: 1 }
  const ends = permitExpiring(p, todayYmd) ? (p.expiresOn as string) : null
  if (ends && ends < todayYmd) return { label: `Expired ${ymdLabel(ends)}`, tone: 'danger', rank: 2 }
  if (waitingForResult(p.inspections, todayYmd).length) return { label: 'Add result', tone: 'warning', rank: 3 }
  if (ends) return { label: `Expires ${ymdLabel(ends)}`, tone: 'warning', rank: 3 }
  return p.status === 'approved' ? { label: PERMIT_STATUS_LABELS.approved, tone: 'success', rank: 4 } : { label: PERMIT_STATUS_LABELS.pending, tone: 'warning', rank: 4 }
}

export type PermitNeed = { code: 'permit_reinspect' | 'permit_result' | 'permit_expiring'; message: string }

/** What a job's permits need, in words. A cancelled job needs nothing; a collected one only an inspection that stands failed or has no result. */
export function permitNeeds(permits: readonly JobPermit[], todayYmd: string, jobStatus: string, stages: readonly PermitStage[] = []): PermitNeed[] {
  if (jobStatus === 'cancelled') return []
  const live = permits.filter((p) => !p.removed)
  const failed = live.flatMap((p) => failedWithoutReinspection(p.inspections).map((i): PermitNeed => ({ code: 'permit_reinspect', message: [`${permitInspectionName(p.type, i.type)} failed ${permitDay(i.date, todayYmd)}.`, ...failedNotes(p, i, stages, todayYmd)].join(' ') })))
  const expiring = jobStatus === 'collected' ? [] : live.filter((p) => permitExpiring(p, todayYmd)).map((p): PermitNeed => ({ code: 'permit_expiring', message: `${permitName(p.type)}${p.number ? ` #${p.number}` : ''} ${(p.expiresOn as string) < todayYmd ? 'expired' : 'expires'} ${permitDay(p.expiresOn as string, todayYmd)}.` }))
  const unsaid = live.flatMap((p) => waitingForResult(p.inspections, todayYmd).map((i): PermitNeed => ({ code: 'permit_result', message: `${permitInspectionName(p.type, i.type)} was ${permitDay(i.date, todayYmd)}. Add the result.` })))
  return [...failed, ...unsaid, ...expiring]
}

/* ---- what may be typed ---------------------------------------------------------------------------------------------------------- */

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k)

function text(v: unknown, max: number, what: string): Parsed<string | null> {
  if (v === null || v === undefined) return { ok: true, value: null }
  if (typeof v !== 'string') return { ok: false, error: `${what} is not valid` }
  const t = v.trim()
  return t.length > max ? { ok: false, error: `${what} can be at most ${max} letters` } : { ok: true, value: t || null }
}

function day(v: unknown, what: string): Parsed<string | null> {
  if (v === null || v === undefined || v === '') return { ok: true, value: null }
  return isYmd(v) ? { ok: true, value: v } : { ok: false, error: `${what} is not a date` }
}

function dollars(v: unknown, what: string): Parsed<number | null> {
  if (v === null || v === undefined || v === '') return { ok: true, value: null }
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\$?[\d,]*\.?\d*\s*$/.test(v) && /\d/.test(v) ? Number(v.replace(/[$,\s]/g, '')) : NaN
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return { ok: false, error: `${what} must be $0 or more` }
  return { ok: true, value: Math.round(n * 100) / 100 }
}

/** A permit's changes from a request: only the keys that were sent, checked. */
export function parsePermitPatch(body: Record<string, unknown>): Parsed<Record<string, string | number | null>> {
  const out: Record<string, string | number | null> = {}
  const put = (key: string, r: Parsed<string | number | null>): string | null => {
    if (!r.ok) return r.error
    out[key] = r.value
    return null
  }
  const checks: Array<[string, () => Parsed<string | number | null>]> = [
    ['permit_type', () => { const r = text(body.permit_type, 60, 'The type'); return r.ok && !r.value ? { ok: false, error: 'Say what kind of permit it is' } : r }],
    ['permit_number', () => text(body.permit_number, 80, 'The number')],
    ['status', () => ((PERMIT_STATUSES as readonly unknown[]).includes(body.status) ? { ok: true, value: body.status as string } : { ok: false, error: 'Pick waiting, approved or denied' })],
    ['pulled_by', () => text(body.pulled_by, 120, 'Who pulled it')],
    ['fee', () => dollars(body.fee, 'The fee')],
    ['applied_on', () => day(body.applied_on, 'Applied')],
    ['issued_on', () => day(body.issued_on, 'Issued')],
    ['expires_on', () => day(body.expires_on, 'Expires')],
    ['note', () => text(body.note, 2000, 'The note')],
  ]
  for (const [key, run] of checks) {
    if (!has(body, key)) continue
    const error = put(key, run())
    if (error) return { ok: false, error }
  }
  return { ok: true, value: out }
}

/** A permit inspection's changes from a request. A new one needs its kind and day. */
export function parsePermitInspection(body: Record<string, unknown>, isNew: boolean): Parsed<Record<string, string | number | null>> {
  const out: Record<string, string | number | null> = {}
  if (isNew || has(body, 'inspection_type')) {
    const r = text(body.inspection_type, 80, 'The permit inspection')
    if (!r.ok) return r
    if (!r.value) return { ok: false, error: 'Say which permit inspection it is' }
    out.inspection_type = r.value
  }
  if (isNew || has(body, 'inspection_date')) {
    const r = day(body.inspection_date, 'The day')
    if (!r.ok) return r
    if (!r.value) return { ok: false, error: 'Pick the day' }
    out.inspection_date = r.value
  }
  if (has(body, 'result')) {
    if (!(PERMIT_INSPECTION_RESULTS as readonly unknown[]).includes(body.result)) return { ok: false, error: 'Pick scheduled, passed or failed' }
    out.result = body.result as string
  }
  if (has(body, 'note')) {
    const r = text(body.note, 2000, 'The note')
    if (!r.ok) return r
    out.note = r.value
  }
  if (has(body, 'reinspection_fee')) {
    const r = dollars(body.reinspection_fee, 'The re-inspection fee')
    if (!r.ok) return r
    out.reinspection_fee = r.value
  }
  return { ok: true, value: out }
}

/* ---- the job's history ---------------------------------------------------------------------------------------------------------- */

type Row = Record<string, unknown>
const statusWord = (v: unknown) => PERMIT_STATUS_LABELS[v as PermitStatus] ?? null
const resultWord = (v: unknown) => PERMIT_INSPECTION_RESULT_LABELS[v as PermitInspectionResult] ?? null
const money = (v: unknown) => (v === null || v === undefined ? null : Number(v))

/** What one save did, as the job's Activity shows it. `before` null = a new permit. Fees use money fields, so they are hidden like money. */
export function permitChanges(before: Row | null, after: Row): FieldChange[] {
  const name = permitName(String(after.permit_type))
  const title = [name, after.permit_number ? `#${String(after.permit_number)}` : null].filter(Boolean).join(' ')
  const out: FieldChange[] = []
  if (!before) out.push({ field: 'permit', label: 'Permit added', old: null, new: `${title}, ${String(statusWord(after.status)).toLowerCase()}` })
  else if (!before.voided_at && after.voided_at) return [{ field: 'permit', label: after.void_reason === 'not_needed' ? 'Permit not needed' : 'Permit removed', old: title, new: 'Removed' }]
  else if (before.voided_at && !after.voided_at) out.push({ field: 'permit', label: 'Permit put back', old: null, new: title })
  const b: Row = before ?? {}
  const add = (key: string, field: string, label: string, show: (v: unknown) => unknown = (v) => v ?? null) => {
    const [o, n] = [show(b[key]), show(after[key])]
    if (o !== n) out.push({ field, label: `${name}: ${label}`, old: o ?? null, new: n ?? null })
  }
  if (before) {
    add('permit_type', 'permit_type', 'kind')
    add('permit_number', 'permit_number', 'number')
    add('status', 'permit_status', 'status', statusWord)
  }
  add('pulled_by', 'permit_pulled_by', 'pulled by')
  add('applied_on', 'permit_applied_on', 'applied')
  add('issued_on', 'permit_issued_on', 'issued')
  add('expires_on', 'permit_expires_on', 'expires')
  add('note', 'permit_note', 'note')
  add('fee', 'permit_fee', 'fee', money)
  const files = (r: Row) => (Array.isArray(r.document_ids) ? r.document_ids.length : 0)
  if (files(b) !== files(after)) out.push({ field: 'permit_files', label: `${name}: files`, old: files(b), new: files(after) })
  return out
}

export function permitInspectionChanges(permitType: string, before: Row | null, after: Row): FieldChange[] {
  const what = `${String(after.inspection_type)} permit inspection`
  const permit = permitName(permitType)
  if (before && !before.removed_at && after.removed_at) return [{ field: 'permit_inspection', label: `${permit}: permit inspection removed`, old: `${what}, ${ymdLabel(String(after.inspection_date))}`, new: 'Removed' }]
  const out: FieldChange[] = []
  if (!before) out.push({ field: 'permit_inspection', label: `${permit}: permit inspection added`, old: null, new: `${String(after.inspection_type)}, ${ymdLabel(String(after.inspection_date))}, ${String(resultWord(after.result)).toLowerCase()}` })
  const b: Row = before ?? {}
  const add = (key: string, field: string, label: string, show: (v: unknown) => unknown = (v) => v ?? null) => {
    const [o, n] = [show(b[key]), show(after[key])]
    if (o !== n) out.push({ field, label: `${what}: ${label}`, old: o ?? null, new: n ?? null })
  }
  if (before) {
    add('inspection_type', 'permit_inspection_type', 'kind')
    add('inspection_date', 'permit_inspection_date', 'day')
    add('result', 'permit_inspection_result', 'result', resultWord)
  }
  add('note', 'permit_inspection_note', 'note')
  add('reinspection_fee', 'permit_reinspection_fee', 're-inspection fee', money)
  return out
}

/** Reads a permit row with its inspections and files into what the screen shows. */
export function toJobPermit(row: Row, inspections: readonly Row[], files: ReadonlyMap<string, PermitFile>, canSeeMoney: boolean, costOf: ReadonlyMap<string, number> = new Map()): JobPermit {
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null)
  const inCosts = (lineId: unknown) => {
    const amount = costOf.get(String(lineId)) ?? null
    return { inCosts: amount !== null, costAmount: canSeeMoney ? amount : null }
  }
  return {
    id: String(row.id),
    type: String(row.permit_type),
    number: s(row.permit_number),
    status: row.status as PermitStatus,
    pulledBy: s(row.pulled_by),
    fee: canSeeMoney ? money(row.fee) : null,
    appliedOn: s(row.applied_on),
    issuedOn: s(row.issued_on),
    expiresOn: s(row.expires_on),
    note: s(row.note),
    removed: !!row.voided_at,
    files: (Array.isArray(row.document_ids) ? row.document_ids : []).flatMap((id) => files.get(String(id)) ?? []),
    ...inCosts(row.cost_line_id),
    inspections: inspections
      .filter((i) => i.permit_id === row.id && !i.removed_at)
      .map((i): PermitInspection => ({ id: String(i.id), type: String(i.inspection_type), date: String(i.inspection_date), result: i.result as PermitInspectionResult, note: s(i.note), fee: canSeeMoney ? money(i.reinspection_fee) : null, stageId: s(i.stage_id), reinspectionOf: s(i.reinspection_of), ...inCosts(i.cost_line_id), createdAt: String(i.created_at ?? '') }))
      .sort((a, b) => (comesAfter(a, b) ? 1 : -1)),
  }
}
