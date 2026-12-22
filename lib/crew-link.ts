/**
 * Crew photo links — `/crew/[token]`, sent in each trade's calendar invite.
 *
 * No login. The token IS the authorization, and it is deliberately narrow: it
 * resolves to exactly one trade on one job and only lets the holder add photos
 * to that trade and see the address they were sent to. No customer contact
 * details, no other jobs, no read of existing photos beyond a count per angle.
 *
 * A link stops working when: the trade is removed or unassigned, it moves to a
 * different sub (the token is rotated), the job is cancelled, the work is
 * finished (2026-12-22, Nathan: the trade is completed or the job is complete /
 * collected, after the company's grace hours (default 2, 0 = at once) — `crewAccessClosed`), or
 * CREW_LINK_GRACE_DAYS after the crew's last scheduled day (the second limit).
 * Reopening the trade or the job opens the same link again (no new token).
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { FILES_BUCKET } from '@/lib/files/storage'
import { addDaysToDateOnly } from '@/lib/install-calendar'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { CREW_LINK_GRACE_DAYS, calendarDaySpan } from '@/lib/job-trades'
import type { Trade } from '@/lib/org-trades'
import { getOrgBrand } from '@/lib/org-brand'

/** Enough for a thorough walk-around plus detail shots; stops a leaked link filling storage. */
export const CREW_LINK_MAX_PHOTOS = 80

/**
 * Started-but-never-recorded uploads a job folder may hold before crew uploads
 * are refused. The photo cap only counts recorded photos, so without this a
 * leaked link could mint signed upload URLs forever and never finalize them.
 * A real crew leaves a handful (dropped signal mid-upload); 20 is far past that.
 */
export const CREW_LINK_MAX_UNFINISHED_UPLOADS = 20

/** Storage `list` page size — also a hard ceiling on files in one job's photo folder via a crew link. */
const JOB_PHOTO_FOLDER_SCAN_LIMIT = 1000

const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/

export type CrewLinkContext = {
  workOrderId: string
  orgId: string
  jobId: string
  jobNumber: string
  trade: Trade
  addressText: string | null
  scheduledDate: string
  status: string
}

/** A dead link still carries its org when the trade row was found, so the page can name the company to call. */
export type CrewLinkResult =
  | { ok: true; ctx: CrewLinkContext }
  | { ok: false; reason: 'invalid' | 'expired' | 'finished'; orgId: string | null }

/** What a crew or sub sees once the work is done: no address, no details (page and API alike). */
export const CREW_WORK_FINISHED_MESSAGE = 'This job is finished. Ask the office if you need something.'

/** Job statuses that mean the job's work is finished (lib/job-status.ts JOB_STATUSES). */
export const FINISHED_JOB_STATUSES: readonly string[] = ['complete', 'collected']

export type CrewAccessRow = {
  /** The trade / visit work order's status and when it was completed. */
  status?: string | null
  completedAt?: string | null
  /** The job it belongs to (none for a service visit). */
  jobStatus?: string | null
  jobCompletedAt?: string | null
  jobCancelledAt?: string | null
}

/**
 * Pure — THE rule for no-login and sub access to finished work (2026-12-22, Nathan: "once a job is done the sub shouldn't be able to
 * access their links to that job"). Closed when the work order or its job is cancelled (always at once), or when the work order is
 * completed / the job is complete or collected and `graceHours` (company setting, default 2; 0 = at once) have passed since it was done. A done row
 * with no (or an unreadable) done time is closed. Reopening clears the status, so the same link opens again.
 */
export function crewAccessClosed(row: CrewAccessRow, now: Date, graceHours: number): boolean {
  if (row.status === 'cancelled' || row.jobStatus === 'cancelled' || row.jobCancelledAt) return true
  const pastGrace = (at: string | null | undefined): boolean => {
    if (!(graceHours > 0) || !at) return true
    const t = Date.parse(at)
    return !Number.isFinite(t) || now.getTime() >= t + graceHours * 3_600_000
  }
  if (row.status === 'completed' && pastGrace(row.completedAt)) return true
  if (row.jobStatus && FINISHED_JOB_STATUSES.includes(row.jobStatus) && pastGrace(row.jobCompletedAt)) return true
  return false
}

/** The company's grace hours after done (Settings → Crews & subcontractors; `orgs.settings.scheduling.crewLinkGraceHours`). Nothing saved = 2 hours; a FAILED read = 0 (fails closed: shut at once). */
export async function loadCrewLinkGraceHours(admin: SupabaseClient, orgId: string): Promise<number> {
  try {
    return (await loadCrewDaySettings(admin, orgId, { strict: true })).linkGraceHours
  } catch (e) {
    console.error('[crew-link] grace hours read failed', e)
    return 0
  }
}

/** Server: is this work closed to crews and subs right now (the company's grace read once per call)? */
export async function crewAccessClosedNow(admin: SupabaseClient, orgId: string, row: CrewAccessRow, now = new Date()): Promise<boolean> {
  return (await crewAccessClosedMany(admin, orgId, [row], now))[0]
}

/** Pure: is a link for a crew whose first day is `scheduledDate` still usable on `todayYmd`? */
export function isCrewLinkExpired(scheduledDate: string, installDays: unknown, todayYmd: string): boolean {
  const lastDay = addDaysToDateOnly(scheduledDate, calendarDaySpan(installDays) - 1)
  return todayYmd > addDaysToDateOnly(lastDay, CREW_LINK_GRACE_DAYS)
}

export async function resolveCrewLink(admin: SupabaseClient, token: string): Promise<CrewLinkResult> {
  if (!TOKEN_RE.test(token)) return { ok: false, reason: 'invalid', orgId: null }

  const { data: trade } = await admin
    .from('work_orders')
    .select('id, org_id, job_id, trade, status, scheduled_date, install_days, assigned_sub_id, completed_at')
    .eq('crew_link_token', token)
    .not('trade', 'is', null)
    .maybeSingle()
  if (!trade || !trade.job_id || !trade.scheduled_date || !trade.assigned_sub_id || trade.status === 'cancelled') {
    return { ok: false, reason: 'invalid', orgId: trade?.org_id ?? null }
  }

  const { data: job } = await admin
    .from('production_jobs')
    .select('id, job_number, address_text, cancelled_at, status, completed_at')
    .eq('id', trade.job_id)
    .eq('org_id', trade.org_id)
    .maybeSingle()
  if (!job || job.cancelled_at || job.status === 'cancelled') return { ok: false, reason: 'invalid', orgId: trade.org_id }

  // Finished work closes the link at once (or after the company's grace hours), before the date limit.
  if (await crewAccessClosedNow(admin, trade.org_id, { status: trade.status, completedAt: trade.completed_at, jobStatus: job.status, jobCompletedAt: job.completed_at })) {
    return { ok: false, reason: 'finished', orgId: trade.org_id }
  }

  // "Today" on the link's own company clock (`orgs.timezone`), not a fixed zone.
  if (isCrewLinkExpired(trade.scheduled_date, trade.install_days, await orgTodayYmd(admin, trade.org_id))) {
    return { ok: false, reason: 'expired', orgId: trade.org_id }
  }

  return {
    ok: true,
    ctx: {
      workOrderId: trade.id,
      orgId: trade.org_id,
      jobId: job.id,
      jobNumber: job.job_number,
      trade: trade.trade as Trade,
      addressText: job.address_text,
      scheduledDate: trade.scheduled_date,
      status: trade.status,
    },
  }
}

/** Server: `crewAccessClosed` for a list (the company's grace read at most once). Same order as `rows`. */
export async function crewAccessClosedMany(admin: SupabaseClient, orgId: string, rows: CrewAccessRow[], now = new Date()): Promise<boolean[]> {
  const anyDone = rows.some((r) => r.status === 'completed' || (!!r.jobStatus && FINISHED_JOB_STATUSES.includes(r.jobStatus)))
  const grace = anyDone ? await loadCrewLinkGraceHours(admin, orgId) : 0
  return rows.map((r) => crewAccessClosed(r, now, grace))
}

/** The one answer an API route gives a dead crew photo link (was copied into three routes). */
export async function crewLinkRefusal(admin: SupabaseClient, link: Extract<CrewLinkResult, { ok: false }>): Promise<{ body: { error: string; permanent: true }; status: number }> {
  if (link.reason === 'finished') return { body: { error: CREW_WORK_FINISHED_MESSAGE, permanent: true }, status: 410 }
  if (link.reason === 'expired') return { body: { error: `This photo link has expired — call ${await crewCallName(admin, link.orgId)}.`, permanent: true }, status: 410 }
  return { body: { error: 'This photo link is no longer active.', permanent: true }, status: 404 }
}

/** Who a crew should call in crew-facing messages ("call <short name>"): the company's short name. Company-level → never a rep. */
export async function crewCallName(admin: SupabaseClient, orgId: string | null | undefined): Promise<string> {
  return (await getOrgBrand(admin, orgId)).shortName
}

/** Tag → count of photos already on this trade. */
export async function crewLinkPhotoCounts(admin: SupabaseClient, ctx: CrewLinkContext): Promise<Record<string, number>> {
  const { data } = await admin
    .from('photos')
    .select('photo_tag')
    .eq('org_id', ctx.orgId)
    .eq('job_id', ctx.jobId)
    .eq('work_order_id', ctx.workOrderId)
    .is('deleted_at', null)
  const counts: Record<string, number> = {}
  for (const row of (data || []) as { photo_tag: string | null }[]) {
    const tag = row.photo_tag || 'other_final'
    counts[tag] = (counts[tag] ?? 0) + 1
  }
  return counts
}

/**
 * Whether this crew link may start another upload. Returns a refusal message, or
 * null when it may. Counts both recorded photos on the trade and files sitting
 * in the job's photo folder with no `photos` row (registered, never finalized).
 */
export async function crewLinkUploadRefusal(admin: SupabaseClient, ctx: CrewLinkContext): Promise<string | null> {
  const counts = await crewLinkPhotoCounts(admin, ctx)
  if (Object.values(counts).reduce((a, b) => a + b, 0) >= CREW_LINK_MAX_PHOTOS) {
    return `Photo limit reached for this job — call ${await crewCallName(admin, ctx.orgId)}.`
  }

  const folder = `${ctx.orgId}/jobs/${ctx.jobId}/photos`
  const [{ data: objects, error: listError }, { count: recordedCount, error: countError }] = await Promise.all([
    admin.storage.from(FILES_BUCKET).list(folder, { limit: JOB_PHOTO_FOLDER_SCAN_LIMIT }),
    // Every row, deleted or not: a soft-deleted photo still holds its file.
    admin.from('photos').select('id', { count: 'exact', head: true }).eq('org_id', ctx.orgId).eq('job_id', ctx.jobId),
  ])
  if (listError || countError) {
    // Fail closed: this is a public endpoint; a crew can retry in a moment.
    console.error('[crewLinkUploadRefusal] could not check uploads', listError || countError)
    return 'Couldn’t start the upload — try again.'
  }
  const fileCount = (objects || []).length
  if (fileCount >= JOB_PHOTO_FOLDER_SCAN_LIMIT) return `Photo limit reached for this job — call ${await crewCallName(admin, ctx.orgId)}.`
  if (fileCount - (recordedCount ?? 0) >= CREW_LINK_MAX_UNFINISHED_UPLOADS) {
    return `Too many unfinished uploads on this job — call ${await crewCallName(admin, ctx.orgId)}.`
  }
  return null
}
