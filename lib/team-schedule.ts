/**
 * Today's scheduled work per person or crew: their appointments plus the work orders that run today (theirs or their crew's).
 * ONE reader for the Team page's "Next" line and the profile panel's "Today" list. Server only, company-scoped, read-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { hmLabel } from '@/lib/checkup-booking'
import { FINISHED_JOB_STATUSES } from '@/lib/crew-access-window'
import { tradeHoursOn } from '@/lib/dispatch'
import { addDaysYmd, SERVICE_VISIT_TYPE } from '@/lib/service-plans'
import { zonedDayBounds } from '@/lib/reporting/report-spec'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

export type ScheduleItem = { time: string; what: string; where: string | null; href: string | null }
/** `sort` = the start as HH:mm in the company's zone; '99' = no time set. `open` = not started, done, skipped or held. */
/** `crew` = theirs through a crew, not assigned to them by name, and what kind of work it is. */
export type TimedItem = ScheduleItem & { sort: string; open: boolean; crew?: 'job' | 'visit' }

/** Work orders still waiting to be started (not in progress, completed, skipped or on hold). */
const WAITING_WORK = new Set(['pending', 'assigned', 'scheduled'])

type Row = Record<string, unknown>
export type TodayRows = { today: string; zone: string; appointments: Row[]; work: Row[] }

const rowsOf = (r: { data: unknown; error: { message: string } | null }): Row[] => {
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as Row[]
}

export async function loadTodayRows(admin: SupabaseClient, orgId: string, zone: string, now: Date, ids: { userIds: string[]; crewIds: string[] }): Promise<TodayRows> {
  const db = orgDb(admin, orgId)
  const today = ymdInZone(now, zone)
  const day = zonedDayBounds('appointments', today, today, zone)
  // Started yesterday too: a crew booking can run two days (`tradeHoursOn` decides which days).
  const workQuery = () => db.from('work_orders').select('id, job_id, title, work_order_number, address, scheduled_date, install_days, scheduled_time_start, status, assigned_user_id, assigned_sub_id, work_order_type').gte('scheduled_date', addDaysYmd(today, -1)).lte('scheduled_date', today).neq('status', 'cancelled').limit(500)
  const [appointments, mine, crews]: Row[][] = await Promise.all([
    ids.userIds.length
      ? db.from('scheduled_appointments').select('id, closer_user_id, scheduled_for, address_text, status').in('closer_user_id', ids.userIds).in('status', ['scheduled', 'completed']).gte('scheduled_for', day.start).lte('scheduled_for', day.end).order('scheduled_for').limit(500).then(rowsOf)
      : Promise.resolve([] as Row[]),
    ids.userIds.length ? workQuery().in('assigned_user_id', ids.userIds).then(rowsOf) : Promise.resolve([] as Row[]),
    ids.crewIds.length ? workQuery().in('assigned_sub_id', ids.crewIds).then(rowsOf) : Promise.resolve([] as Row[]),
  ])
  const onToday = (w: Row) => w.scheduled_date === today || tradeHoursOn(String(w.scheduled_date), w.install_days, today) > 0
  const work = new Map([...mine, ...crews].filter(onToday).map((w) => [String(w.id), w]))
  // Work whose job is finished or cancelled is nobody's next thing, even if the work order was never ticked off.
  const jobIds = Array.from(new Set(Array.from(work.values()).flatMap((w) => (w.job_id ? [String(w.job_id)] : []))))
  const jobs: Row[] = jobIds.length ? await db.from('production_jobs').select('id, status').in('id', jobIds).then(rowsOf) : []
  const over = new Set(jobs.filter((j) => j.status === 'cancelled' || FINISHED_JOB_STATUSES.includes(String(j.status))).map((j) => String(j.id)))
  return { today, zone, appointments, work: Array.from(work.values()).map((w) => (over.has(String(w.job_id)) ? { ...w, job_over: true } : w)) }
}

/**
 * One person's (`userId`) and/or their crews' day, earliest first. `showPlace` = the job's name and address (otherwise just
 * "Appointment" / "Job"); `linkJobs` = may open the job.
 */
export function scheduleOf(rows: TodayRows, who: { userId: string | null; crewIds: string[] }, see: { showPlace: boolean; linkJobs: boolean }): TimedItem[] {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: rows.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const appointments = rows.appointments
    .filter((a) => who.userId !== null && a.closer_user_id === who.userId)
    .map((a) => {
      const sort = clock.format(new Date(String(a.scheduled_for)))
      return { sort, open: a.status === 'scheduled', time: hmLabel(sort), what: 'Appointment', where: see.showPlace ? ((a.address_text as string | null) ?? null) : null, href: null }
    })
  const work = rows.work
    .filter((w) => (who.userId !== null && w.assigned_user_id === who.userId) || who.crewIds.includes(String(w.assigned_sub_id)))
    .map((w) => {
      const start = String(w.scheduled_time_start ?? '')
      return {
        sort: start || '99',
        open: WAITING_WORK.has(String(w.status)) && !w.job_over,
        time: hmLabel(start) || 'Today',
        what: see.showPlace ? String(w.title || w.work_order_number || 'Job') : 'Job',
        where: see.showPlace ? ((w.address as string | null) ?? null) : null,
        href: see.linkJobs && w.job_id ? `/ops/jobs/${w.job_id}` : null,
        ...(who.userId !== null && w.assigned_user_id !== who.userId ? { crew: w.work_order_type === SERVICE_VISIT_TYPE ? ('visit' as const) : ('job' as const) } : {}),
      }
    })
  return [...appointments, ...work].sort((a, b) => a.sort.localeCompare(b.sort))
}

/**
 * The "Next: …" line: the first item still to start. Never one that is done, skipped or under way. Work with no time set counts
 * only while the person is not already on a job or on a break from it (it may be the very work they are doing). Pure.
 */
export function nextItem(items: readonly TimedItem[], now: Date, zone: string, busy: boolean): TimedItem | undefined {
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now)
  return items.find((i) => i.open && (i.sort === '99' ? !busy : i.sort.slice(0, 5) > at))
}

export function nextUp(items: readonly TimedItem[], now: Date, zone: string, busy: boolean): string | null {
  const item = nextItem(items, now, zone, busy)
  return item ? [item.time, item.what, item.where].filter(Boolean).join(' · ') : null
}
