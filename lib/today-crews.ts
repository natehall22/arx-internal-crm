/**
 * Today's crews (2026-12-22, the approved Main / PhoneToday layouts): who is working where today, for owners and office. Read only
 * from the schedule that already exists — install crews (`work_orders` with a trade, not service visits), jobs on today's schedule
 * with no crew row, and a service company's visits counted per crew. Company time zone. No money, no customer names beyond the
 * job's own address line. Rows: time, where, crew, status pill.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import type { OrgFeatures } from '@/lib/org-features'
import { SERVICE_VISIT_TYPE, ymdInZone } from '@/lib/service-plans'
import { loadVisits } from '@/lib/service-plans-db'
import { orgDb } from '@/lib/supabase/org-db'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { TODAYS_CREWS_CAP, crewPill, emptyPulseCounts, sortCrewRows, wallTime, type CrewPill, type PulseCounts, type TodayCrewRow } from '@/lib/today-crews-view'

export { CREW_PILL_LABEL, PULSE_LABEL, PULSE_ORDER, TODAYS_CREWS_CAP, crewPill, sortCrewRows, wallTime, type CrewPill, type PulseCounts, type TodayCrewRow } from '@/lib/today-crews-view'

export async function loadTodaysCrews(admin: SupabaseClient, orgId: string, features: Pick<OrgFeatures, 'servicePlans'>, now = new Date(), known: { timeZone?: string } = {}): Promise<{ rows: TodayCrewRow[]; total: number; counts: PulseCounts }> {
  const db = orgDb(admin, orgId)
  const today = ymdInZone(now, known.timeZone ?? (await loadOrgTimeZone(admin, orgId)))
  const [crewsRes, jobsRes, visits] = await Promise.all([
    db.from('work_orders').select('id, job_id, trade, status, assigned_sub_id, scheduled_time_start').not('trade', 'is', null).neq('work_order_type', SERVICE_VISIT_TYPE).neq('status', 'cancelled').eq('scheduled_date', today).limit(300),
    db.from('production_jobs').select('id, job_number, address_text, status').eq('scheduled_date', today).in('status', ['scheduled', 'in_progress', 'complete', 'collected']).limit(300),
    features.servicePlans ? loadVisits(admin, orgId, { from: today, to: today, accessNotes: false }) : Promise.resolve([]),
  ])
  if (crewsRes.error) throw crewsRes.error
  if (jobsRes.error) throw jobsRes.error
  const crews = (crewsRes.data ?? []) as Array<{ id: string; job_id: string | null; trade: string | null; status: string; assigned_sub_id: string | null; scheduled_time_start: string | null }>
  const todaysJobs = (jobsRes.data ?? []) as Array<{ id: string; job_number: string | null; address_text: string | null; status: string }>
  // Jobs a crew row points at that are not on today's schedule themselves (a crew day of a longer job).
  const missing = Array.from(new Set(crews.map((c) => c.job_id).filter((id): id is string => !!id && !todaysJobs.some((j) => j.id === id))))
  const subIds = Array.from(new Set(crews.map((c) => c.assigned_sub_id).filter((v): v is string => !!v)))
  const [moreJobs, subs, trades] = await Promise.all([
    missing.length ? db.from('production_jobs').select('id, job_number, address_text, status').in('id', missing) : Promise.resolve({ data: [], error: null }),
    subIds.length ? db.from('sub_contractors').select('id, company_name').in('id', subIds) : Promise.resolve({ data: [], error: null }),
    // The company's trade names (a failed read = the default names, never no row).
    crews.length ? loadOrgTrades(admin, orgId).catch(() => undefined) : Promise.resolve(undefined),
  ])
  if (moreJobs.error) throw moreJobs.error
  if (subs.error) throw subs.error
  const jobById = new Map([...todaysJobs, ...((moreJobs.data ?? []) as typeof todaysJobs)].map((j) => [j.id, j]))
  const subById = new Map(((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((x) => [x.id, x.company_name || 'Crew']))
  const place = (j: { job_number: string | null; address_text: string | null } | undefined) => j?.address_text || (j?.job_number ? `Job ${j.job_number}` : 'Job')

  const rows: TodayCrewRow[] = []
  const covered = new Set<string>()
  for (const c of crews) {
    const job = c.job_id ? jobById.get(c.job_id) : undefined
    if (!job || job.status === 'cancelled') continue
    covered.add(job.id)
    const crewName = c.assigned_sub_id ? subById.get(c.assigned_sub_id) ?? 'Crew' : 'No crew assigned'
    rows.push({ id: c.id, time: wallTime(c.scheduled_time_start), where: place(job), crew: crewName, pill: crewPill({ woStatus: c.status, jobStatus: job.status, hasCrew: !!c.assigned_sub_id }), href: `/ops/jobs/${job.id}`, trade: c.trade ? tradeLabel(c.trade, trades) : null })
  }
  for (const j of todaysJobs) {
    if (covered.has(j.id)) continue
    rows.push({ id: `job-${j.id}`, time: null, where: place(j), crew: 'No crew assigned', pill: crewPill({ jobStatus: j.status, hasCrew: false }), href: `/ops/jobs/${j.id}` })
  }
  // A service company's visits today, one row per crew (or person): how many are left and done.
  const counts = emptyPulseCounts()
  for (const r of rows) counts[r.pill] += 1
  const byCrew = new Map<string, { crew: string; left: number; done: number; total: number }>()
  for (const v of visits.filter((x) => x.status !== 'cancelled')) {
    const key = v.subId ?? (v.userId ? `u:${v.userId}` : 'none')
    // One per visit: done (finished or skipped), no crew yet, or on someone's list for today.
    counts[v.status === 'completed' || v.status === 'skipped' ? 'done' : key === 'none' ? 'needs_crew' : 'scheduled'] += 1
    const g = byCrew.get(key) ?? { crew: v.subName ?? v.userName ?? 'No crew assigned', left: 0, done: 0, total: 0 }
    g.total += 1
    if (v.status === 'scheduled') g.left += 1
    if (v.status === 'completed' || v.status === 'skipped') g.done += 1
    byCrew.set(key, g)
  }
  for (const [key, g] of Array.from(byCrew.entries())) {
    const pill: CrewPill = key === 'none' ? 'needs_crew' : g.left === 0 ? 'done' : g.done > 0 ? 'on_site' : 'scheduled'
    rows.push({ id: `visits-${key}`, time: null, where: `${g.total} visit${g.total === 1 ? '' : 's'} · ${g.left} left`, crew: g.crew, pill, href: '/ops/schedule?view=visits' })
  }
  const sorted = sortCrewRows(rows)
  return { rows: sorted.slice(0, TODAYS_CREWS_CAP), total: sorted.length, counts }
}
