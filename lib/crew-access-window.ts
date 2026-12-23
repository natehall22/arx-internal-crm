/**
 * THE rule for crew and sub access to finished work (2026-12-22, Nathan: "For security, once a job is done the sub shouldn't be able
 * to access their links to that job"), with the company's grace hours. Kept free of server-only imports (next/headers, auth, cron
 * helpers): lib/files/drawings.ts uses it and a client component imports drawings.ts for its labels. lib/crew-link.ts re-exports it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadCrewDaySettings } from '@/lib/crew-day-db'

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

/** Server: `crewAccessClosed` for a list (the company's grace read at most once). Same order as `rows`. */
export async function crewAccessClosedMany(admin: SupabaseClient, orgId: string, rows: CrewAccessRow[], now = new Date()): Promise<boolean[]> {
  const anyDone = rows.some((r) => r.status === 'completed' || (!!r.jobStatus && FINISHED_JOB_STATUSES.includes(r.jobStatus)))
  const grace = anyDone ? await loadCrewLinkGraceHours(admin, orgId) : 0
  return rows.map((r) => crewAccessClosed(r, now, grace))
}
