/**
 * Today's crews (2026-12-22, the approved Main / PhoneToday layouts): who is working where, for owners and office. Read only
 * from the schedule that already exists — install crews (`work_orders` with a trade, not service visits), jobs on the schedule
 * with no crew row, and a service company's visits counted per crew. Company time zone. No money, no customer names beyond the
 * job's own address line.
 *
 * ONE reader for a span of company days (`loadCrewWork`): Today's crews / the Operations pulse "Today" view is the span of one day
 * (rows: time, where, crew, status pill — unchanged), and the pulse's "This week" / "This month" views are per-crew rollups of the
 * same items (lib/today-crews-view.ts `crewRangeView`).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type { OrgFeatures } from '@/lib/org-features'
import { SERVICE_VISIT_TYPE, addDaysYmd, ymdInZone } from '@/lib/service-plans'
import { loadVisitStatusRows, loadVisits } from '@/lib/service-plans-db'
import { chunks } from '@/lib/id-chunks'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { calendarDaySpan, installDaysOrDefault } from '@/lib/job-trades'
import { bookedOn, workByDay } from '@/lib/weather-work'
import { TODAYS_CREWS_CAP, crewPill, emptyPulseCounts, sortCrewRows, wallTime, type CrewPill, type CrewWorkItems, type PulseCounts, type TodayCrewRow } from '@/lib/today-crews-view'

export { CREW_PILL_LABEL, PULSE_LABEL, PULSE_ORDER, TODAYS_CREWS_CAP, crewPill, crewRangeView, sortCrewRows, wallTime, type CrewPill, type CrewRangeRow, type CrewWorkItems, type PulseCounts, type TodayCrewRow } from '@/lib/today-crews-view'

/**
 * The scheduled work touching company days [from, to]: crew bookings (a booking that started the day before and runs two days is
 * included; `tradeHoursOn` decides its days), jobs on the schedule in the span, and visits in the span. Throws on a failed read.
 */
export async function loadCrewWork(admin: SupabaseClient, orgId: string, features: Pick<OrgFeatures, 'servicePlans'>, span: { from: string; to: string }, opts: { /** A long span (week and longer): visits as thin rows (crew, day, status, hours), not the full visit cards. */ thinVisits?: boolean; /** Dated jobs not yet started on count too ("Next:", as the weather strip does). */ allDated?: boolean } = {}): Promise<CrewWorkItems> {
  const db = orgDb(admin, orgId)
  let truncated = false
  const capped = () => { truncated = true }
  type CrewRow = { id: string; job_id: string | null; trade: string | null; status: string; assigned_sub_id: string | null; scheduled_date: string | null; scheduled_time_start: string | null; install_days: unknown }
  type JobRow = { id: string; job_number: string | null; address_text: string | null; status: string; scheduled_date: string | null; install_days?: unknown }
  const [crews, spanJobs, visits] = await Promise.all([
    readPages<CrewRow>((a, b) => db.from('work_orders').select('id, job_id, trade, status, assigned_sub_id, scheduled_date, scheduled_time_start, install_days').not('trade', 'is', null).neq('work_order_type', SERVICE_VISIT_TYPE).neq('status', 'cancelled').gte('scheduled_date', addDaysYmd(span.from, -1)).lte('scheduled_date', span.to).order('id').range(a, b), capped),
    readPages<JobRow>((a, b) => db.from('production_jobs').select('id, job_number, address_text, status, scheduled_date, install_days').gte('scheduled_date', span.from).lte('scheduled_date', span.to).in('status', [...(opts.allDated ? ['sold', 'materials'] : []), 'scheduled', 'in_progress', 'complete', 'collected']).order('id').range(a, b), capped),
    !features.servicePlans ? Promise.resolve([] as CrewWorkItems['visits'])
      : opts.thinVisits ? loadThinVisits(admin, orgId, span)
      : loadVisits(admin, orgId, { from: span.from, to: span.to, accessNotes: false }).then((vs) => vs.filter((v) => v.status !== 'cancelled').map((v) => ({
        id: v.id, day: v.scheduledDate, status: v.status, crewKey: v.subId ?? (v.userId ? `u:${v.userId}` : null), crew: v.subName ?? v.userName ?? 'No crew assigned', hours: v.estimatedHours ?? null,
      }))),
  ])
  // Jobs a crew row points at that are not on the schedule in the span themselves (a crew day of a longer job).
  const spanIds = new Set(spanJobs.map((j) => j.id))
  const missing = Array.from(new Set(crews.map((c) => c.job_id).filter((id): id is string => !!id && !spanIds.has(id))))
  const subIds = Array.from(new Set(crews.map((c) => c.assigned_sub_id).filter((v): v is string => !!v)))
  const [moreJobs, subs, trades] = await Promise.all([
    inChunks<JobRow>(missing, (ids) => db.from('production_jobs').select('id, job_number, address_text, status, scheduled_date').in('id', ids)),
    inChunks<{ id: string; company_name: string | null }>(subIds, (ids) => db.from('sub_contractors').select('id, company_name').in('id', ids)),
    // The company's trade names (a failed read = the default names, never no row).
    crews.length ? loadOrgTrades(admin, orgId).catch(() => undefined) : Promise.resolve(undefined),
  ])
  const jobById = new Map([...spanJobs, ...moreJobs].map((j) => [j.id, j]))
  const subById = new Map(subs.map((x) => [x.id, x.company_name || 'Crew']))
  const place = (j: { job_number: string | null; address_text: string | null } | undefined) => j?.address_text || (j?.job_number ? `Job ${j.job_number}` : 'Job')

  const bookings: CrewWorkItems['bookings'] = []
  for (const c of crews) {
    const job = c.job_id ? jobById.get(c.job_id) : undefined
    if (!job || job.status === 'cancelled' || !c.scheduled_date) continue
    bookings.push({
      id: c.id, jobId: job.id, start: c.scheduled_date, installDays: installDaysOrDefault(c.install_days), time: wallTime(c.scheduled_time_start), where: place(job),
      crewKey: c.assigned_sub_id, crew: c.assigned_sub_id ? subById.get(c.assigned_sub_id) ?? 'Crew' : 'No crew assigned',
      pill: crewPill({ woStatus: c.status, jobStatus: job.status, hasCrew: !!c.assigned_sub_id }), trade: c.trade ? tradeLabel(c.trade, trades) : null,
      ...(job.status === 'on_hold' || c.status === 'on_hold' ? { paused: true } : {}),
    })
  }
  return {
    bookings,
    jobs: spanJobs.filter((j) => !!j.scheduled_date).map((j) => ({ id: j.id, day: j.scheduled_date as string, installDays: installDaysOrDefault(j.install_days), where: place(j), pill: crewPill({ jobStatus: j.status, hasCrew: false }) })),
    visits,
    ...(truncated ? { truncated: true } : {}),
  }
}

const PAGE = 1000
/** Every page of an ordered read (a year of bookings can pass one page). Throws on a read error. */
async function readPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, onCap: () => void, max = 20000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw error
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
  // Stopped at the cap with more rows waiting: the caller says the totals may be incomplete (never a silent short number).
  console.error('crew work: read stopped at its cap', max)
  onCap()
  return out
}

/** An id list read in `.in()` chunks of ID_CHUNK_SIZE (lib/id-chunks.ts). Throws on a read error. */
async function inChunks<T>(ids: readonly string[], read: (ids: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = []
  for (const part of chunks(ids)) {
    const { data, error } = await read(part)
    if (error) throw error
    out.push(...((data ?? []) as T[]))
  }
  return out
}

/** Visits over a long span as thin rows (the Visits board's own status reader) + crew and person names. */
async function loadThinVisits(admin: SupabaseClient, orgId: string, span: { from: string; to: string }): Promise<CrewWorkItems['visits']> {
  const rows = (await loadVisitStatusRows(admin, orgId, { from: span.from, to: span.to })).filter((v) => v.status !== 'cancelled')
  const db = orgDb(admin, orgId)
  const subIds = Array.from(new Set(rows.map((v) => v.subId).filter((x): x is string => !!x)))
  const userIds = Array.from(new Set(rows.filter((v) => !v.subId && v.userId).map((v) => v.userId as string)))
  const [subs, users] = await Promise.all([
    inChunks<{ id: string; company_name: string | null }>(subIds, (ids) => db.from('sub_contractors').select('id, company_name').in('id', ids)),
    inChunks<{ id: string; full_name: string | null }>(userIds, (ids) => db.from('users').select('id, full_name').in('id', ids)),
  ])
  const subName = new Map(subs.map((x) => [x.id, x.company_name || 'Crew']))
  const userName = new Map(users.map((x) => [x.id, x.full_name || 'Staff']))
  return rows.map((v) => ({
    id: v.id, day: v.scheduledDate, status: v.status, crewKey: v.subId ?? (v.userId ? `u:${v.userId}` : null),
    crew: v.subId ? subName.get(v.subId) ?? 'Crew' : v.userId ? userName.get(v.userId) ?? 'Staff' : 'No crew assigned', hours: v.estimatedHours,
  }))
}

/** THE rule for which jobs are on a day: bookings that start on it, and dated jobs no such booking covers. Pure. */
function dayJobs(items: CrewWorkItems, today: string) {
  // A booking shows on the day it starts (unchanged from the first Today's crews).
  const bookings = items.bookings.filter((b) => b.start === today)
  const covered = new Set(bookings.map((b) => b.jobId))
  return { bookings, jobs: items.jobs.filter((j) => j.day === today && !covered.has(j.id)) }
}

/** The jobs today, by the Today page's own rule (the Projects page's "Today's jobs" box). Company days. Throws on a failed read. */
export async function loadTodaysJobIds(admin: SupabaseClient, orgId: string, timeZone: string, now = new Date()): Promise<string[]> {
  const today = ymdInZone(now, timeZone)
  const { bookings, jobs } = dayJobs(await loadCrewWork(admin, orgId, { servicePlans: false }, { from: today, to: today }), today)
  return Array.from(new Set([...bookings.map((b) => b.jobId), ...jobs.map((j) => j.id)]))
}

/** Only the ids of jobs this person's board lists (already cut to their own by `filterJobsForPerson`): an id is a fact too. */
export function onBoard(ids: string[], jobs: ReadonlyArray<{ id: string }>): string[] {
  const listed = new Set(jobs.map((j) => j.id))
  return ids.filter((id) => listed.has(id))
}

/** One day's rows (time, where, trade · crew, pill) and its status counts: Today's crews and the pulse's Today view. Pure. */
export function crewDayView(items: CrewWorkItems, today: string): { rows: TodayCrewRow[]; total: number; counts: PulseCounts } {
  const rows: TodayCrewRow[] = []
  const day = dayJobs(items, today)
  for (const b of day.bookings) rows.push({ id: b.id, time: b.time, where: b.where, crew: b.crew, pill: b.pill, href: `/ops/jobs/${b.jobId}`, trade: b.trade })
  for (const j of day.jobs) rows.push({ id: `job-${j.id}`, time: null, where: j.where, crew: 'No crew assigned', pill: j.pill, href: `/ops/jobs/${j.id}` })
  const counts = emptyPulseCounts()
  for (const r of rows) counts[r.pill] += 1
  // A service company's visits today, one row per crew (or person): how many are left and done.
  const byCrew = new Map<string, { crew: string; left: number; done: number; total: number }>()
  for (const v of items.visits) {
    if (v.day !== today) continue
    const key = v.crewKey ?? 'none'
    // One per visit: done (finished or skipped), no crew yet, or on someone's list for today.
    counts[v.status === 'completed' || v.status === 'skipped' ? 'done' : key === 'none' ? 'needs_crew' : 'scheduled'] += 1
    const g = byCrew.get(key) ?? { crew: v.crew, left: 0, done: 0, total: 0 }
    g.total += 1
    if (v.status === 'scheduled') g.left += 1
    if (v.status === 'completed' || v.status === 'skipped') g.done += 1
    byCrew.set(key, g)
  }
  for (const [key, g] of Array.from(byCrew.entries())) {
    const pill: CrewPill = key === 'none' ? 'needs_crew' : g.left === 0 ? 'done' : g.done > 0 ? 'on_site' : 'scheduled'
    rows.push({ id: `visits-${key}`, time: null, where: `${g.total} visit${g.total === 1 ? '' : 's'} · ${g.left} left`, crew: g.crew, pill, href: `/ops/schedule?view=visits&day=${today}` })
  }
  const sorted = sortCrewRows(rows)
  return { rows: sorted.slice(0, TODAYS_CREWS_CAP), total: sorted.length, counts }
}

/** How far ahead an empty day looks for the next one with work. */
const NEXT_WORK_DAYS = 14

export type NextWork = { day: string; line: string }

/** "Next: Monday, 2 jobs · 1 visit": the first day after `today` with work on it (a weekday within the week, else the date); paused jobs are not work; null = none soon. Pure. */
export function nextWork(items: CrewWorkItems, today: string): NextWork | null {
  const days = Array.from({ length: NEXT_WORK_DAYS }, (_, i) => addDaysYmd(today, i + 1))
  const covers = (b: CrewWorkItems['bookings'][number], day: string) => b.start <= day && addDaysYmd(b.start, calendarDaySpan(b.installDays) - 1) >= day
  // As the weather strip reads it: crew bookings, plus a dated job no booking covers on its day, plus visits.
  const rows = [
    ...items.bookings.map((b) => ({ id: b.id, job_id: b.jobId, trade: '', status: b.paused ? 'on_hold' : 'pending', scheduled_date: b.start, install_days: b.installDays })),
    ...items.jobs.filter((j) => !items.bookings.some((b) => b.jobId === j.id && covers(b, j.day))).map((j) => ({ id: j.id, job_id: j.id, trade: '', status: 'pending', scheduled_date: j.day, install_days: installDaysOrDefault(j.installDays) })),
  ]
  const work = workByDay(days, rows, items.visits.map((v) => ({ id: v.id, status: v.status, scheduledDate: v.day })))
  for (let i = 0; i < days.length; i++) {
    const day = days[i]
    const { jobs, visits } = bookedOn(work, day)
    if (!jobs && !visits) continue
    const when = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', i < 6 ? { weekday: 'long', timeZone: 'UTC' } : { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
    const count = (n: number, one: string) => (n ? `${n} ${n === 1 ? one : `${one}s`}` : null)
    return { day, line: `Next: ${when}, ${[count(jobs, 'job'), count(visits, 'visit')].filter(Boolean).join(' · ')}` }
  }
  return null
}

export async function loadTodaysCrews(admin: SupabaseClient, orgId: string, features: Pick<OrgFeatures, 'servicePlans'>, now = new Date(), known: { timeZone?: string } = {}): Promise<{ rows: TodayCrewRow[]; total: number; counts: PulseCounts; /** Only on a day with nothing on it. */ next?: NextWork }> {
  const today = ymdInZone(now, known.timeZone ?? (await loadOrgTimeZone(admin, orgId)))
  const view = crewDayView(await loadCrewWork(admin, orgId, features, { from: today, to: today }), today)
  if (view.total > 0) return view
  // The further read happens only on an empty day; if it fails the day still shows, without the line.
  const next = await loadCrewWork(admin, orgId, features, { from: addDaysYmd(today, 1), to: addDaysYmd(today, NEXT_WORK_DAYS) }, { thinVisits: true, allDated: true })
    .then((items) => nextWork(items, today), () => null)
  return next ? { ...view, next } : view
}
