/**
 * "All work" (server, read-only): everything on the calendar between two days, merged for the owner / office —
 *   install  trade work orders (work_orders.trade, by crew)      → type 'job'
 *   stage    planned job stages not yet booked to a crew         → type 'job'
 *   visit    service-plan visits (loadVisitsPage, first 1000)                    → type 'visit'
 *   appointment  sales inspections / closes (scheduled_appointments) → type 'appointment', ONLY when the viewer may see every
 *            appointment (resolveCanReassignAppointment, the permission the Appointments screen already uses).
 *   task     open reminders due in the window (listReminders, so `canReadReminder` decides: a private one only for its maker,
 *            assignee and listed people) → type 'task', ONLY when the company has reminders on. Timed ones sit at their time
 *            under the assignee; unscheduled ones lead their day ("Tasks").
 * Reuses the existing loaders; it writes nothing and carries no money. The viewer's gates are decided by the caller.
 */
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import type { SupabaseClient } from '@supabase/supabase-js'

import { calendarDaySpan } from '@/lib/job-trades'
import { isYmd, stageEnd } from '@/lib/job-schedule'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { loadOrgTimeZone } from '@/lib/org-time-zone'
import { loadLotsByProperty } from '@/lib/lot-jobs-queue'
import { loadAccessNotes } from '@/lib/properties-db'
import { lotHeading, type LotHead } from '@/lib/properties'
import { isMissingProjectToolsSchema } from '@/lib/project-tools/budget-db'
import { addDaysYmd, daysBetweenYmd, SERVICE_STEP, SERVICE_VISIT_TYPE, ymdInZone } from '@/lib/service-plans'
import { UNLIMITED_SCOPE, filterByLeadScope, inScopeJobIds, seesEveryRecord, type CategoryScope } from '@/lib/category-scope'
import { loadVisitsPage } from '@/lib/service-plans-db'
import { workStatuses, type WorkFilterable, type WorkType } from '@/lib/schedule-filters'
import { unitWaits } from '@/lib/service-billing'
import { loadReadyToBill } from '@/lib/service-billing-db'
import { orgDb } from '@/lib/supabase/org-db'
import { loadWorkOrderRollCounts } from '@/lib/work-order-moves-db'
import { listReminders, reminderHref } from '@/lib/reminders'

export type WorkItem = WorkFilterable & {
  key: string
  kind: 'install' | 'visit' | 'stage' | 'appointment' | 'task'
  type: WorkType
  /** First and last day it sits on (bare YYYY-MM-DD, org time zone). */
  date: string
  endDate: string
  title: string
  subtitle: string | null
  /** 'HH:MM' for a timed item, else null. */
  time: string | null
  crewName: string | null
  techName: string | null
  /** A builder's lot: "Lot 204" leads the card, the development and builder under it. */
  lot?: LotHead
  /** Gate / access notes of the property. */
  access?: string
  status: string
  /** Where a tap goes (staff screens). */
  href: string
  rolls: number
}

export type AllWork = {
  items: WorkItem[]
  trades: Array<{ slug: string; label: string; active: boolean }>
  from: string
  to: string
  /** Sources that hit their limit (never a silent cut): the screen says "Showing first N — narrow the dates or filters". */
  capped: Array<'crews' | 'visits' | 'stages' | 'appointments' | 'tasks'>
  /** The most items any one capped source returns. */
  cap: number
}

export const ALL_WORK_MAX_DAYS = 62

/** Rows of one source up to CAP + 1 (the extra row says it was cut), read in pages: one read stops at 1,000. */
function upToCap(read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>) {
  return fetchSupabaseAllPages<unknown>((from, to) => (from > CAP ? Promise.resolve({ data: [], error: null }) : read(from, Math.min(to, CAP)))).then(
    (data) => ({ data, error: null }),
    (error: { code?: string; message: string }) => ({ data: null, error })
  )
}

/** `canBill` = may use Ready to bill (canBillService): only then is a ready_to_bill status ever put in the payload. */
/** `tasks`: the viewer's reminder reader (null = reminders off: no tasks). `seesAll` = canSeeAllReminders. */
type Viewer = { visits: boolean; appointments: boolean; timeZone: string; scope?: CategoryScope; canBill?: boolean; tasks?: { viewerId: string; seesAll: boolean } | null }

const CAP = 2000
/** One page of visits (loadVisitsPage's own maximum). */
const VISIT_CAP = 1000

export async function loadAllWork(admin: SupabaseClient, orgId: string, from: string, to: string, viewer: Viewer): Promise<AllWork> {
  if (!isYmd(from) || !isYmd(to) || to < from || daysBetweenYmd(from, to) > ALL_WORK_MAX_DAYS) throw new Error('Pick up to 9 weeks')
  const db = orgDb(admin, orgId)
  const viewerScope = viewer.scope ?? UNLIMITED_SCOPE
  const orgTrades = await loadOrgTrades(admin, orgId)
  const items: WorkItem[] = []
  const capped: AllWork['capped'] = []

  // Tasks load beside the other sources (their own reader; a failure there is an empty list).
  const tasksP = viewer.tasks ? loadTasks(admin, orgId, from, to, viewer.tasks) : Promise.resolve({ items: [] as WorkItem[], capped: false })
  const [wos, visits, stages, appts, subs] = await Promise.all([
    upToCap((a, b) => db
      .from('work_orders')
      .select('id, job_id, trade, status, assigned_sub_id, scheduled_date, scheduled_time_start, install_days, work_order_number')
      .eq('work_order_type', 'install')
      .not('trade', 'is', null)
      .not('job_id', 'is', null)
      .neq('status', 'cancelled')
      .gte('scheduled_date', addDaysYmd(from, -1))
      .lte('scheduled_date', to)
      .order('scheduled_date')
      .order('id')
      .range(a, b)),
    viewer.visits ? loadVisitsPage(admin, orgId, { from, to, accessNotes: true, limit: VISIT_CAP, scope: viewer.scope }) : Promise.resolve({ visits: [] as Awaited<ReturnType<typeof loadVisitsPage>>['visits'], total: 0, hasMore: false }),
    upToCap((a, b) => db.from('job_stages').select('id, job_id, name, trade, work_order_id, start_date, workdays, done_at').gte('start_date', addDaysYmd(from, -60)).lte('start_date', to).order('start_date').order('id').range(a, b)),
    viewer.appointments ? loadAppointments(admin, orgId, from, to, viewer.timeZone, viewer.scope ?? UNLIMITED_SCOPE) : Promise.resolve({ items: [] as WorkItem[], capped: false }),
    db.from('sub_contractors').select('id, company_name'),
  ])
  if (wos.error) throw wos.error
  const subName = new Map(((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name ?? 'Crew']))

  const stageAll = stages.error ? (isMissingProjectToolsSchema(stages.error) ? [] : (console.error('[all-work] stages failed', stages.error), [])) : ((stages.data ?? []) as Array<Record<string, unknown>>)
  if (stageAll.length > CAP) capped.push('stages')
  const stageRows = stageAll.slice(0, CAP)
  const woAll = (wos.data ?? []) as Array<{ id: string; job_id: string; trade: string; status: string; assigned_sub_id: string | null; scheduled_date: string | null; scheduled_time_start: string | null; install_days: unknown; work_order_number: string | null }>
  if (woAll.length > CAP) capped.push('crews')
  const woRows = woAll.slice(0, CAP)
  const bookedStageWo = new Set(stageRows.map((s) => s.work_order_id).filter((x): x is string => typeof x === 'string'))

  // Jobs behind the trade work orders and the stages (number, address, customer).
  const jobIds = Array.from(new Set([...woRows.map((w) => w.job_id), ...stageRows.map((s) => String(s.job_id))]))
  const jobs = new Map<string, { id: string; job_number: string | null; address_text: string | null; cancelled_at: string | null; status: string | null; property_id: string | null; customer: { id: string; name: string | null } | null }>()
  for (let i = 0; i < jobIds.length; i += 200) {
    const { data } = await db.from('production_jobs').select('id, job_number, address_text, cancelled_at, status, property_id, customer:customers(id, name)').in('id', jobIds.slice(i, i + 200))
    for (const j of (data ?? []) as unknown as Array<{ id: string; job_number: string | null; address_text: string | null; cancelled_at: string | null; status: string | null; property_id: string | null; customer: { id: string; name: string | null } | Array<{ id: string; name: string | null }> | null }>)
      jobs.set(j.id, { ...j, customer: Array.isArray(j.customer) ? (j.customer[0] ?? null) : j.customer })
  }
  // Jobs outside a limited person's categories drop out (job override, else the customer's).
  const scopeRows = Array.from(jobs.values()).map((j) => ({ id: j.id, customer_id: j.customer?.id ?? null }))
  const inScope = !seesEveryRecord(viewerScope) ? await inScopeJobIds(admin, orgId, viewerScope, scopeRows).catch((e) => (console.error('[all-work] job scope failed', e), new Set<string>())) : null
  const live = (jobId: string) => {
    const j = jobs.get(jobId)
    if (inScope && !inScope.has(jobId)) return null
    return j && !j.cancelled_at && j.status !== 'cancelled' ? j : null
  }

  // Builder lots and gate notes behind the jobs (a failed read marks none). Notes are read only for jobs still to do.
  const DONE_JOB = ['complete', 'collected']
  const jobList = Array.from(jobs.values())
  const [rolls, jobLots, gates] = await Promise.all([
    loadWorkOrderRollCounts(admin, orgId, woRows.map((w) => w.id)),
    loadLotsByProperty(admin, orgId, jobList.map((j) => j.property_id ?? '')),
    loadAccessNotes(admin, orgId, jobList.filter((j) => !DONE_JOB.includes(j.status ?? '')).map((j) => j.property_id)),
  ])
  const gateOf = (job: { property_id: string | null; status: string | null }, workStatus?: string) => {
    const done = workStatus === 'completed' || DONE_JOB.includes(job.status ?? '')
    const access = !done && job.property_id ? gates.get(job.property_id) : undefined
    return access ? { access } : {}
  }
  const lotOf = (propertyId: string | null | undefined, builder: string | null | undefined) => {
    const lot = lotHeading(propertyId ? jobLots?.get(propertyId) : null, builder)
    return lot ? { lot } : {}
  }

  for (const w of woRows) {
    const j = live(w.job_id)
    if (!j || !w.scheduled_date) continue
    const end = addDaysYmd(w.scheduled_date, calendarDaySpan(w.install_days) - 1)
    if (end < from || w.scheduled_date > to) continue
    items.push({
      key: `wo:${w.id}`, kind: 'install', type: 'job', date: w.scheduled_date, endDate: end,
      title: `${tradeLabel(w.trade, orgTrades)} · ${j.job_number ?? ''}`.trim(), subtitle: j.address_text, time: w.scheduled_time_start ? w.scheduled_time_start.slice(0, 5) : null,
      trade: w.trade, crewId: w.assigned_sub_id, crewName: w.assigned_sub_id ? (subName.get(w.assigned_sub_id) ?? null) : null, techId: null, techName: null,
      customerId: j.customer?.id ?? null, customerName: j.customer?.name ?? null, ...lotOf(j.property_id, j.customer?.name), ...gateOf(j, w.status), status: w.status, href: `/ops/jobs/${w.job_id}#job-trades`, rolls: rolls.get(w.id) ?? 0,
      statuses: workStatuses({ status: w.status, dated: true, rolls: rolls.get(w.id) ?? 0, billed: null }),
      text: [j.job_number, j.customer?.name, j.address_text, tradeLabel(w.trade, orgTrades), w.assigned_sub_id ? subName.get(w.assigned_sub_id) : ''].filter(Boolean).join(' '),
    })
  }

  for (const s of stageRows) {
    // A stage booked to a crew is already on the calendar as that crew's work order (above): never twice.
    if (s.done_at || (typeof s.work_order_id === 'string' && bookedStageWo.has(s.work_order_id) && woRows.some((w) => w.id === s.work_order_id))) continue
    const j = live(String(s.job_id))
    const start = String(s.start_date)
    const end = stageEnd({ start, workdays: Number(s.workdays) || 1 })
    if (!j || end < from || start > to) continue
    const trade = (s.trade as string | null) ?? null
    items.push({
      key: `stage:${s.id}`, kind: 'stage', type: 'job', date: start, endDate: end, title: `${String(s.name)} · ${j.job_number ?? ''}`.trim(), subtitle: j.address_text, time: null,
      trade, crewId: null, crewName: null, techId: null, techName: null, customerId: j.customer?.id ?? null, customerName: j.customer?.name ?? null, ...lotOf(j.property_id, j.customer?.name), ...gateOf(j),
      status: 'planned', href: `/ops/jobs/${j.id}`, rolls: 0, statuses: workStatuses({ status: 'planned', dated: true }),
      text: [String(s.name), j.job_number, j.customer?.name, j.address_text, trade ? tradeLabel(trade, orgTrades) : ''].filter(Boolean).join(' '),
    })
  }

  // Ready to bill, visits: ONLY the Ready to bill screen's own answer (loadReadyToBill → buildBillingUnits + loadPlanFacts + loadBilled,
  // same look-back and category scope): a visit is ready when it sits in one of that screen's visit units or a month unit's visit list.
  // Installs never get it here (done only). Any failure or "not set up" = unknown = no claim.
  let readyVisits: Set<string> | null = null
  if (viewer.canBill && visits.visits.some((v) => v.status === 'completed')) {
    const rtb = await loadReadyToBill(admin, orgId, { scope: viewer.scope }).catch((e) => (console.error('[all-work] ready to bill read failed', e), null))
    // Units that WAIT under the screen's default (by month, this month not included) are not ready yet: those visits read just "done".
    if (rtb && rtb.ready) readyVisits = new Set(rtb.units.filter((u) => !unitWaits(u, 'month', rtb.currentMonth, false)).flatMap((u) => u.visits.map((x) => x.visitId)))
  }
  if (visits.hasMore) capped.push('visits')
  for (const v of visits.visits) {
    if (v.status === 'cancelled') continue
    const what = v.step !== SERVICE_STEP && v.stepLabel ? `${v.stepLabel} — ${v.planName}` : v.planName
    const trade = v.trade || null
    items.push({
      key: `visit:${v.id}`, kind: 'visit', type: 'visit', date: v.scheduledDate, endDate: v.scheduledDate, title: what, subtitle: v.address, time: null,
      trade, crewId: v.subId, crewName: v.subName, techId: v.userId, techName: v.userName, customerId: v.customerId, customerName: v.customerName,
      ...(v.accessNotes && v.status === 'scheduled' ? { access: v.accessNotes } : {}), community: v.community ?? null, ...(lotHeading(v, v.customerName) ? { lot: lotHeading(v, v.customerName)! } : {}), status: v.status, href: `/ops/schedule?view=visits&from=${v.scheduledDate}`, rolls: v.rolls,
      statuses: workStatuses({ status: v.status, dated: true, rolls: v.rolls, billed: v.status === 'completed' && readyVisits ? !readyVisits.has(v.id) : null }),
      text: [what, v.workOrderNumber, v.customerName, v.address, v.subName, v.userName, v.community, v.lot].filter(Boolean).join(' '),
    })
  }

  if (appts.capped) capped.push('appointments')
  items.push(...appts.items)
  const tasks = await tasksP
  if (tasks.capped) capped.push('tasks')
  items.push(...tasks.items)
  // Unscheduled tasks lead their day; then by time (untimed work first, as before) and key.
  const untimedTask = (i: WorkItem) => (i.kind === 'task' && !i.time ? 0 : 1)
  items.sort((a, b) => a.date.localeCompare(b.date) || untimedTask(a) - untimedTask(b) || (a.time ?? '').localeCompare(b.time ?? '') || a.key.localeCompare(b.key))
  return { items, trades: orgTrades.map((t) => ({ slug: t.slug, label: t.label, active: t.active })), from, to, capped, cap: CAP }
}

/** Open reminders due in the window, through THE reader (`listReminders` → `canReadReminder`). The text is what its writer typed. */
async function loadTasks(admin: SupabaseClient, orgId: string, from: string, to: string, v: { viewerId: string; seesAll: boolean }): Promise<{ items: WorkItem[]; capped: boolean }> {
  const rows = await listReminders(admin, orgId, { viewerId: v.viewerId, all: v.seesAll, dueOnOrAfter: from, dueOnOrBefore: to, limit: CAP + 1 }).catch((e) => {
    console.error('[all-work] tasks failed', e)
    return []
  })
  const items = rows.slice(0, CAP).map((r): WorkItem => ({
    key: `task:${r.id}`, kind: 'task', type: 'task', date: r.dueOn, endDate: r.dueOn, title: r.body, subtitle: ['Task', r.isPrivate ? 'Private' : '', r.assigneeName ?? ''].filter(Boolean).join(' · '), time: r.dueTime,
    trade: null, crewId: null, crewName: null, techId: r.assigneeId, techName: r.assigneeName, customerId: r.customerId, customerName: null,
    status: 'scheduled', href: reminderHref(r) ?? '/today', rolls: 0, statuses: workStatuses({ status: 'scheduled', dated: true }),
    text: [r.body, r.assigneeName, 'task'].filter(Boolean).join(' '),
  }))
  return { items, capped: rows.length > CAP }
}

async function loadAppointments(admin: SupabaseClient, orgId: string, from: string, to: string, timeZone: string, scope: CategoryScope): Promise<{ items: WorkItem[]; capped: boolean }> {
  const { data, error } = await upToCap((a, b) => orgDb(admin, orgId)
    .from('scheduled_appointments')
    .select('id, lead_id, scheduled_for, status, appointment_type, closer_user_id, lead:leads(homeowner_name, address_text)')
    // Padded a day each side; the exact day is decided in the org time zone below.
    .gte('scheduled_for', `${addDaysYmd(from, -1)}T00:00:00Z`)
    .lte('scheduled_for', `${addDaysYmd(to, 2)}T00:00:00Z`)
    .neq('status', 'cancelled')
    .order('scheduled_for')
    .order('id')
    .range(a, b))
  if (error) {
    console.error('[all-work] appointments failed', error)
    return { items: [], capped: false }
  }
  const allRows0 = (data ?? []) as unknown as Array<{ id: string; lead_id: string | null; scheduled_for: string; status: string; appointment_type: string | null; closer_user_id: string | null; lead: { homeowner_name: string | null; address_text: string | null } | Array<{ homeowner_name: string | null; address_text: string | null }> | null }>
  // A limited person sees only appointments of leads inside their categories (a read error hides them all).
  const allRows = await filterByLeadScope(admin, orgId, scope, allRows0, (r) => r.lead_id).catch((e) => (console.error('[all-work] appointment scope failed', e), [] as typeof allRows0))
  const capped = allRows.length > CAP
  const rows = allRows.slice(0, CAP)
  const closers = Array.from(new Set(rows.map((r) => r.closer_user_id).filter((x): x is string => !!x)))
  const names = new Map<string, string>()
  if (closers.length) {
    const { data: us } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', closers)
    for (const u of (us ?? []) as Array<{ id: string; full_name: string | null }>) names.set(u.id, u.full_name ?? 'Staff')
  }
  const out: WorkItem[] = []
  for (const r of rows) {
    const at = new Date(r.scheduled_for)
    const day = ymdInZone(at, timeZone)
    if (day < from || day > to) continue
    const lead = Array.isArray(r.lead) ? (r.lead[0] ?? null) : r.lead
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at)
    const kind = (r.appointment_type ?? 'appointment').replace(/_/g, ' ')
    out.push({
      key: `appt:${r.id}`, kind: 'appointment', type: 'appointment', date: day, endDate: day, title: kind.charAt(0).toUpperCase() + kind.slice(1), subtitle: lead?.address_text ?? null, time,
      trade: null, crewId: null, crewName: null, techId: r.closer_user_id, techName: r.closer_user_id ? (names.get(r.closer_user_id) ?? null) : null,
      customerId: null, customerName: lead?.homeowner_name ?? null, status: r.status, href: '/appointments?view=calendar', rolls: 0, statuses: workStatuses({ status: r.status, dated: true }),
      text: [kind, lead?.homeowner_name, lead?.address_text, r.closer_user_id ? names.get(r.closer_user_id) : ''].filter(Boolean).join(' '),
    })
  }
  return { items: out, capped }
}

/** Does the company have a visit dated from 30 days ago onward (not cancelled)? One row read. Throws when it cannot say. */
export async function companyHasVisits(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const since = addDaysYmd(ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId)), -30)
  const { data, error } = await orgDb(admin, orgId).from('work_orders').select('id').eq('work_order_type', SERVICE_VISIT_TYPE).neq('status', 'cancelled').gte('scheduled_date', since).limit(1)
  if (error) throw error
  return (data ?? []).length > 0
}
