/**
 * "Today": the work queue each role opens the app to. Pure shaping of rows into queues plus the loaders; every list is
 * capped and every row links straight to where the work is done. One definition per queue — the owner view is the same
 * queues counted org-wide, "exceptions only".
 */
import { listCap } from '@/lib/list-cap'
import { loggedCloseAppointmentIds, outcomeSpot } from '@/lib/data-health'
import { AWAITING_PAYMENT_STATUS, JOBS_TO_SCHEDULE_STATUSES, ORDER_MATERIALS_STATUSES, jobHasNothingToCollect } from '@/lib/job-queue-rules'
import type { SupabaseClient } from '@supabase/supabase-js'

import { getDateRangeForTimeFrame } from '@/lib/date-ranges'
import { isCrewFieldRole } from '@/lib/permissions'
import { formatDateShort, formatDateWeekday, formatMoney, formatCents, formatPhone, formatTime } from '@/lib/format'
import { formatStormEventDateLabel, formatStormMagnitudeLabel, type StormAlertLayer } from '@/lib/storm-opportunity-alerts'
import { maskE164 } from '@/lib/sms/phone'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { customerInScope, dealInScope, filterJobOrCustomerRows, leadInScope, type CategoryScope } from '@/lib/category-scope'
import { loadCheckups } from '@/lib/checkups'
import { developmentBoardHref } from '@/lib/development-board'
import { listBlockedQuotes } from '@/lib/quotes/blocked'
import { addDaysToDateOnly } from '@/lib/install-calendar'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { SERVICE_VISIT_TYPE, SKIP_REASON_LABELS, addDaysYmd, reminderCanBecomeVisit, visitDateForReminder, ymdInZone } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { loadVisits } from '@/lib/service-plans-db'
import { jobCollections } from '@/lib/job-collection-db'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { invoiceDaysOverdue } from '@/lib/payment-terms'
import { WAITING_QUOTE_STATUSES } from '@/lib/proposal-tiles'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { unpaidTotals } from '@/lib/billing-tiles'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { listReminders, reminderHref } from '@/lib/reminders'
import { taskTimeLabel } from '@/lib/reminder-time'
import { leadsWaitingFailedQueue, loadLeadsWaitingQueue } from '@/lib/leads-waiting'
import { runTasksCapped } from '@/lib/capped-tasks'

/** `crew` = a Field Tech (crew member): no sales, ops or owner queues; their own day is built separately. */
export type TodayKind = 'setter' | 'ops' | 'owner' | 'closer' | 'crew'

/**
 * `title`/`detail` are for the signed-in app screen. `ref`/`note` are the email version (morning update): a job or
 * proposal number and plain facts, never a customer name or address — except the storm-hits queue, which is a call
 * list and carries the customer's name and `phone` (owner "Everything" email only; Nathan, 2026-11-06).
 */
export type QueueItem = { id: string; title: string; detail: string; href: string; ref: string; note: string; phone?: string | null; /** A reminder row: the card shows a Done button for it. */ reminderId?: string
  /** A reminder about a customer / property when the viewer may make visits: what the "Make a visit" sheet starts with. */
  visit?: { customerId: string; propertyId: string | null; date: string; today: string; text: string }
  /** An invoice row on a job: what the Needs you list needs to link to the spot (lib/needs-you-strip.ts). */
  jobId?: string; overdue?: boolean
  /** An appointment with no outcome form: the row opens its deal and is not worded "log outcome". */
  open?: boolean
  /** The record's own day and, when a row stands for several records, their spots (lib/needs-target.ts). */
  day?: string; spots?: string[] }
export type Queue = { id: string; title: string; count: number; items: QueueItem[]; empty: string; /** Collapsed under the list ("Upcoming (N)"); not part of `count`. */ upcoming?: QueueItem[]; /** The unpaid card only: how many of `count` are past due (the billing tiles' rule, `unpaidTotals`). Today's "Needs you" strip. */ overdue?: number
  /** What "N overdue invoices" adds up to (only for a viewer who sees invoice money), and the days of the oldest overdue invoice or unsigned quote. */
  overdueCents?: number; oldestDays?: number
  /** The owner's quote list: only quotes out over a week. */ overWeek?: boolean
  /** A category-limited list that was cut before it was scoped: there may be more than `count`. */ short?: boolean }

export function todayKindFor(args: { role: string | null | undefined; isSuperuser: boolean; canJobBoard: boolean; customRoleName?: string | null; customRoleDisplayName?: string | null }): TodayKind {
  // A super admin is the owner whatever their role slug says (Precision's owner holds role 'operations').
  if (args.isSuperuser) return 'owner'
  if (isCrewFieldRole({ role: args.role, customRoleName: args.customRoleName, customRoleDisplayName: args.customRoleDisplayName })) return 'crew'
  if (isSetterLikeRole(args.role)) return 'setter'
  if (args.role === 'operations') return 'ops'
  if (args.canJobBoard && !['rep', 'sales_rep', 'closer', 'sales_manager', 'regional_manager'].includes(args.role ?? '')) return 'ops'
  return 'closer'
}

/** Today → the canvass app on a phone: a setter at a company that knocks doors. */
export function opensCanvass(kind: TodayKind, features: { canvassing?: boolean }): boolean {
  return kind === 'setter' && !!features.canvassing
}

/**
 * Today → My day (app/my-day): a person who leads a crew and has no job board (crew-lead-only, e.g. a field tech lead) lands on
 * their crew's day instead. Only the crew kind: sales people, managers and setters who also lead a crew keep Today, with a "My day" link.
 */
export function opensMyDay(args: { ledCrews: number; canJobBoard: boolean; kind: TodayKind }): boolean {
  return args.ledCrews > 0 && !args.canJobBoard && args.kind === 'crew'
}

const LIST_CAP = 8
const cut = () => listCap(LIST_CAP)

/** A failed query must never look like an empty queue ("All clear"): throw so the page shows an error. */
function ok<T extends { error: unknown }>(r: T): T {
  if (r.error) throw r.error
  return r
}
const NY = 'America/New_York'

type ApptRow = { id: string; address_text: string | null; scheduled_for: string; opportunity_id: string | null; lead_id: string | null; appointment_type?: string | null }
const apptHref = (a: ApptRow) => (a.opportunity_id ? `/opportunities/${a.opportunity_id}` : a.lead_id ? `/leads/${a.lead_id}` : '/appointments')

/** Past appointments still waiting for an outcome: not one already logged, not one with nowhere to log it. */
async function awaitingOutcome(admin: SupabaseClient, orgId: string, rows: ApptRow[], count: number): Promise<{ rows: ApptRow[]; count: number }> {
  const logged = await loggedCloseAppointmentIds(admin, orgId, rows)
  const keep = rows.filter((r) => !logged.has(r.id) && outcomeSpot(r))
  return { rows: keep, count: Math.max(keep.length, count - (rows.length - keep.length)) }
}
/** Read wide, then drop the logged ones, so the list is still full. */
const OUTCOME_READ = 200

export function apptQueue(id: string, title: string, rows: ApptRow[], count: number, empty: string, withDay = false): Queue {
  return {
    id,
    title,
    count,
    empty,
    items: rows.slice(0, cut()).map((a) => ({
      // A past appointment: where its outcome is logged, or (no form for it) the deal it belongs to.
      ...(withDay && outcomeSpot(a)?.log === false ? { open: true } : {}),
      id: a.id,
      title: a.address_text || 'Appointment',
      detail: withDay ? `${formatDateShort(a.scheduled_for)} · ${formatTime(a.scheduled_for)}` : formatTime(a.scheduled_for),
      href: withDay ? outcomeSpot(a)?.href ?? apptHref(a) : apptHref(a),
      ref: 'Appointment',
      note: withDay ? `${formatDateShort(a.scheduled_for)} · ${formatTime(a.scheduled_for)}` : formatTime(a.scheduled_for),
    })),
  }
}

type ProposalRow = { id: string; customer_name: string | null; proposal_number: string | number | null; total: number | null; sent_at?: string | null }

type UnsignedRow = ProposalRow & { opportunity_id: string | null; pdf_generated_at: string | null; created_at: string }

/**
 * When a proposal started waiting. `sent_at` was never written when an OLD proposal was saved as sent from the builder
 * (saving no longer sends, 2026-12-24; 45 of 47 live 'sent' rows had none, 2026-11-05), so fall back to the PDF time, then creation.
 */
export function proposalWaitingSince(p: Pick<UnsignedRow, 'sent_at' | 'pdf_generated_at' | 'created_at'>): string {
  return p.sent_at || p.pdf_generated_at || p.created_at
}

/** A waiting proposal as `listUnsignedProposals` returns it: `sent_at` = when it started waiting (`proposalWaitingSince`). */
export type UnsignedProposal = ProposalRow & { sent_at: string; /** The send the quote itself recorded; null when `sent_at` above is a stand-in. */ recorded_sent_at: string | null; opportunity_id: string | null; customer_email: string | null }

/** Which of these deals are already won or lost: their other quotes wait on nobody. The Quotes list asks the same question. */
export async function closedDealIds(admin: SupabaseClient, orgId: string, opportunityIds: ReadonlyArray<string | null | undefined>): Promise<Set<string>> {
  const oppIds = Array.from(new Set(opportunityIds.filter((v): v is string => Boolean(v))))
  const closed = new Set<string>()
  for (let i = 0; i < oppIds.length; i += 200) {
    const opps = ok(
      await admin.from('opportunities').select('id, status').eq('org_id', orgId).in('id', oppIds.slice(i, i + 200)).in('status', ['won', 'lost'])
    )
    for (const o of (opps.data ?? []) as Array<{ id: string }>) closed.add(o.id)
  }
  return closed
}

/**
 * The one definition of "a proposal waiting for a signature": sent or viewed (`WAITING_QUOTE_STATUSES`), and its deal not already won or lost
 * (a won/lost deal's other proposals keep their old 'sent' label). Oldest first. `olderThan` keeps only those waiting
 * since before that moment. Every one (up to 1,000) — the Today card caps them (`loadUnsignedProposals`); quote
 * follow-up emails (lib/customer-messages-db.ts) read them all with `sentOnly`: who gets an email changes only on the owner's word.
 */
export async function listUnsignedProposals(
  admin: SupabaseClient,
  orgId: string,
  opts: { createdBy?: string; olderThan?: Date; ids?: string[]; opportunityId?: string; /** Only quotes still marked 'sent': emails to customers. */ sentOnly?: boolean } = {}
): Promise<UnsignedProposal[]> {
  let q = admin
    .from('proposals')
    .select('id, customer_name, customer_email, proposal_number, total, sent_at, opportunity_id, pdf_generated_at, created_at')
    .eq('org_id', orgId)
    .in('status', opts.sentOnly ? ['sent'] : [...WAITING_QUOTE_STATUSES])
  if (opts.createdBy) q = q.eq('created_by', opts.createdBy)
  if (opts.ids) q = q.in('id', opts.ids)
  if (opts.opportunityId) q = q.eq('opportunity_id', opts.opportunityId)
  const rows = (ok(await q.order('created_at', { ascending: true }).limit(1000)).data ?? []) as Array<UnsignedRow & { customer_email: string | null }>
  const closed = await closedDealIds(admin, orgId, rows.map((r) => r.opportunity_id))
  const cutoff = opts.olderThan?.getTime()
  return rows
    .filter((r) => !(r.opportunity_id && closed.has(r.opportunity_id)))
    .map((r) => ({
      id: r.id,
      customer_name: r.customer_name,
      customer_email: r.customer_email ?? null,
      proposal_number: r.proposal_number,
      total: r.total,
      opportunity_id: r.opportunity_id,
      sent_at: proposalWaitingSince(r),
      recorded_sent_at: r.sent_at || null,
    }))
    .filter((r) => cutoff == null || new Date(r.sent_at).getTime() < cutoff)
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at))
}

/** The Today card / morning email cut of `listUnsignedProposals`: the first LIST_CAP rows plus the true count. */
export async function loadUnsignedProposals(
  admin: SupabaseClient,
  orgId: string,
  opts: { createdBy?: string; olderThan?: Date } = {}
): Promise<{ rows: ProposalRow[]; count: number }> {
  const open = await listUnsignedProposals(admin, orgId, opts)
  return { rows: open.slice(0, cut()), count: open.length }
}
/** `money` = the viewer has reports:financials; without it the proposal total is not shown. */
/** Quotes whose customer tried to approve while the sale credit was never confirmed (lib/quotes/blocked.ts): first in the list. */
export function withHeldQuotes(queue: Queue, held: Array<{ proposalId: string; customerName: string | null; proposalNumber: string | null }>): Queue {
  if (held.length === 0) return queue
  const items = held.map((h) => ({
    id: `held-${h.proposalId}`,
    title: h.customerName || 'Quote',
    detail: 'Customer tried to approve — confirm who gets credit, then send the quote again',
    href: `/proposals/${h.proposalId}`,
    spots: [`quote:${h.proposalId}`],
    ref: h.proposalNumber ? `Proposal #${h.proposalNumber}` : 'Proposal',
    note: 'approval on hold',
  }))
  return { ...queue, count: queue.count + held.length, items: [...items, ...queue.items].slice(0, cut()) }
}

export function proposalQueue(rows: ProposalRow[], count: number, money = false): Queue {
  const oldest = Math.max(0, ...rows.map((p) => (p.sent_at ? Math.floor((Date.now() - Date.parse(p.sent_at)) / 86_400_000) : 0)))
  return {
    ...(oldest > 0 ? { oldestDays: oldest } : {}),
    id: 'unsigned-proposals',
    title: 'Proposals waiting for a signature',
    count,
    empty: 'Nothing waiting on a customer.',
    items: rows.slice(0, cut()).map((p) => ({
      id: p.id,
      title: p.customer_name || 'Proposal',
      detail: `${p.proposal_number ? `#${p.proposal_number} · ` : ''}${money ? formatMoney(p.total) : ''}`.replace(/ · $/, '') || 'Sent',
      href: `/proposals/${p.id}`,
      ref: p.proposal_number ? `Proposal #${p.proposal_number}` : 'Proposal',
      note: p.sent_at ? `waiting since ${formatDateShort(p.sent_at)}` : 'waiting',
    })),
  }
}

type JobRow = { id: string; job_number: string | null; address_text: string | null; scheduled_date: string | null; sale_amount?: number | null }
export function jobQueue(id: string, title: string, rows: JobRow[], count: number, empty: string): Queue {
  return {
    id,
    title,
    count,
    empty,
    items: rows.slice(0, cut()).map((j) => ({
      id: j.id,
      title: `Job ${j.job_number ?? ''}`.trim(),
      detail: [j.address_text, j.scheduled_date ? `install ${j.scheduled_date}` : null].filter(Boolean).join(' · '),
      href: `/ops/jobs/${j.id}`,
      ref: `Job ${j.job_number ?? ''}`.trim(),
      note: j.scheduled_date ? `install ${formatDateShort(j.scheduled_date)}` : '',
    })),
  }
}

/** Crew work the nightly run carried over once and nobody has marked done or moved since: the office decides. Job number + trade only. Throws on a failed read (the page shows nothing rather than a false all-clear card). */
export async function loadCrewNotDoneQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Queue> {
  const { loadOrgTimeZone } = await import('@/lib/cron-orgs')
  const { loadCrewWorkNotDone } = await import('@/lib/auto-roll-state')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: await loadOrgTimeZone(admin, orgId) }).format(now)
  const rows = await loadCrewWorkNotDone(admin, orgId, today, now.toISOString())
  return {
    id: 'crew-not-done',
    title: 'Crew work not marked done',
    count: rows.length,
    empty: 'Nothing waiting.',
    items: rows.slice(0, cut()).map((r) => ({ id: r.workOrderId, title: r.label, detail: 'Mark it done or move it', href: `/ops/jobs/${r.jobId}`, ref: r.label, note: 'Mark it done or move it' })),
  }
}

type CrewRow = { id: string; job_id: string | null; trade: string | null; scheduled_date: string; assigned_sub_id: string | null }

/** Every crew (trade) on the calendar from today through the next 6 days, soonest first. Cancelled jobs are left out. */
export async function loadCrewWeekQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Queue> {
  const todayYmd = new Intl.DateTimeFormat('en-CA', { timeZone: NY }).format(now)
  const crews = ok(
    await admin
      .from('work_orders')
      .select('id, job_id, trade, scheduled_date, assigned_sub_id')
      .eq('org_id', orgId)
      .not('trade', 'is', null)
      // Install crews only: service-plan visits (lib/service-plans.ts) have their own Visits list.
      .neq('work_order_type', SERVICE_VISIT_TYPE)
      .not('status', 'in', '(completed,cancelled)')
      .gte('scheduled_date', todayYmd)
      .lte('scheduled_date', addDaysToDateOnly(todayYmd, 6))
      .order('scheduled_date')
      .limit(200)
  )
  const rows = (crews.data ?? []) as CrewRow[]
  const jobIds = Array.from(new Set(rows.map((r) => r.job_id).filter((v): v is string => Boolean(v))))
  const subIds = Array.from(new Set(rows.map((r) => r.assigned_sub_id).filter((v): v is string => Boolean(v))))
  const [jobs, subs, orgTrades] = await Promise.all([
    jobIds.length
      ? admin.from('production_jobs').select('id, job_number, address_text, status').eq('org_id', orgId).in('id', jobIds)
      : Promise.resolve({ data: [], error: null }),
    subIds.length
      ? admin.from('sub_contractors').select('id, company_name').eq('org_id', orgId).in('id', subIds)
      : Promise.resolve({ data: [], error: null }),
    rows.length ? loadOrgTrades(admin, orgId) : Promise.resolve([]),
  ])
  ;[jobs, subs].forEach(ok)
  const jobById = new Map(((jobs.data ?? []) as Array<{ id: string; job_number: string | null; address_text: string | null; status: string }>).map((j) => [j.id, j]))
  const subById = new Map(((subs.data ?? []) as Array<{ id: string; company_name: string | null }>).map((s) => [s.id, s.company_name]))
  const live = rows.filter((r) => {
    const job = r.job_id ? jobById.get(r.job_id) : null
    return job && job.status !== 'cancelled'
  })
  return {
    id: 'crews-this-week',
    title: 'Crews this week',
    count: live.length,
    empty: 'No crews on the calendar this week.',
    items: live.slice(0, cut()).map((r) => {
      const job = jobById.get(r.job_id as string)!
      const trade = r.trade ? tradeLabel(r.trade, orgTrades) : 'Crew'
      const sub = (r.assigned_sub_id && subById.get(r.assigned_sub_id)) || 'no crew assigned'
      const facts = `${formatDateWeekday(r.scheduled_date)} · ${trade} · ${sub}`
      return {
        id: r.id,
        title: `Job ${job.job_number ?? ''}`.trim(),
        detail: [facts, job.address_text].filter(Boolean).join(' · '),
        href: `/ops/jobs/${job.id}`,
        ref: `Job ${job.job_number ?? ''}`.trim(),
        note: facts,
      }
    }),
  }
}

export async function loadCloserQueues(admin: SupabaseClient, orgId: string, userId: string, now = new Date(), opts: { money?: boolean } = {}): Promise<Queue[]> {
  const { start, end } = getDateRangeForTimeFrame('today', NY)
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString()
  const apptCols = 'id, address_text, scheduled_for, opportunity_id, lead_id, appointment_type'
  const [todayAppts, pastAppts, unsigned] = await Promise.all([
    admin.from('scheduled_appointments').select(apptCols, { count: 'exact' }).eq('org_id', orgId).eq('closer_user_id', userId).eq('status', 'scheduled').gte('scheduled_for', start.toISOString()).lt('scheduled_for', end.toISOString()).gte('scheduled_for', now.toISOString()).order('scheduled_for').limit(cut()),
    admin.from('scheduled_appointments').select(apptCols, { count: 'exact' }).eq('org_id', orgId).eq('closer_user_id', userId).eq('status', 'scheduled').is('outcome_not_recorded_at', null).lt('scheduled_for', now.toISOString()).gte('scheduled_for', since).order('scheduled_for', { ascending: false }).limit(OUTCOME_READ),
    loadUnsignedProposals(admin, orgId, { createdBy: userId }),
  ])
  ;[todayAppts, pastAppts].forEach(ok)
  const past = await awaitingOutcome(admin, orgId, (pastAppts.data ?? []) as ApptRow[], pastAppts.count ?? 0)
  return [
    apptQueue('today-appointments', "Today's appointments", (todayAppts.data ?? []) as ApptRow[], todayAppts.count ?? 0, 'No more appointments today.'),
    apptQueue('outcomes-to-log', 'Outcomes to log', past.rows, past.count, 'Every past appointment has an outcome.', true),
    withHeldQuotes(proposalQueue(unsigned.rows, unsigned.count, opts.money), await listBlockedQuotes(admin, orgId, { createdBy: userId })),
  ]
}

/**
 * The "Jobs to schedule" queue. For a company with property tools, jobs on a builder's lots are summarized per development
 * ("Oak Ridge: 40 lots to schedule") instead of listed one by one; every other job lists exactly as before. Without property
 * tools (or with no lot jobs) this is the plain list.
 */
async function jobsToScheduleQueue(admin: SupabaseClient, orgId: string, run: (limit: number) => PromiseLike<{ data: unknown; count: number | null; error: unknown }>): Promise<Queue> {
  const empty = 'Every sold job has an install date.'
  const lots = (await (await import('@/lib/org-features-server')).isOrgFeatureOn(orgId, 'projectTools')) ? await (await import('@/lib/lot-jobs-queue')).loadLotJobsToSchedule(admin, orgId) : null
  if (!lots || lots.jobIds.size === 0) {
    const r = ok(await run(cut()))
    return jobQueue('jobs-to-schedule', 'Jobs to schedule', (r.data ?? []) as JobRow[], r.count ?? 0, empty)
  }
  const { lotSummaryText } = await import('@/lib/lot-jobs-queue')
  const r = ok(await run(Math.min(1000, cut() + lots.jobIds.size)))
  const others = ((r.data ?? []) as JobRow[]).filter((j) => !lots.jobIds.has(j.id))
  const q = jobQueue('jobs-to-schedule', 'Jobs to schedule', others, r.count ?? 0, empty)
  const summaries = lots.byDevelopment.slice(0, cut()).map((d) => {
    const text = lotSummaryText(d.name, d.count)
    return { id: `lots-${d.name}`, title: text, detail: '', href: developmentBoardHref(null, d.name), ref: text, note: '' }
  })
  return { ...q, items: [...summaries, ...q.items].slice(0, cut()) }
}

export async function loadOpsQueues(admin: SupabaseClient, orgId: string, opts: { only?: 'jobs-to-schedule' } = {}): Promise<Queue[]> {
  const cols = 'id, job_number, address_text, scheduled_date'
  const base = () => admin.from('production_jobs').select(cols, { count: 'exact' }).eq('org_id', orgId).neq('status', 'cancelled')
  if (opts.only === 'jobs-to-schedule') {
    // A caller that wants one list does not pay for the other two (the dashboard's "no crew / no date" card).
    return [await jobsToScheduleQueue(admin, orgId, (n) => base().in('status', [...JOBS_TO_SCHEDULE_STATUSES]).is('scheduled_date', null).order('sale_date', { ascending: true }).limit(n))]
  }
  // No materials-ordering step (mowing, grading): there is no "Orders to send" queue, here or in the morning email.
  // A company that is not roofing has the step per job (lib/job-materials-need.ts): only jobs that sold something needing an order are listed.
  const materialsPolicy = await (await import('@/lib/job-materials-need')).loadMaterialsPolicy(admin, orgId).catch(() => 'always' as const)
  const materialsStep = materialsPolicy !== 'off'
  const perJob = materialsPolicy === 'per_job'
  const toOrderCols = 'id, job_number, address_text, scheduled_date, project_id, linked_proposal_id, accepted_proposal_id, materials_status'
  const [toScheduleQueue, toOrderRaw, awaiting] = await Promise.all([
    jobsToScheduleQueue(admin, orgId, (n) => base().in('status', [...JOBS_TO_SCHEDULE_STATUSES]).is('scheduled_date', null).order('sale_date', { ascending: true }).limit(n)),
    // Roofing: unchanged (8 rows + the count). Per job: a wider read, narrowed below to the jobs that need materials.
    perJob
      ? admin.from('production_jobs').select(toOrderCols, { count: 'exact' }).eq('org_id', orgId).neq('status', 'cancelled').in('status', [...ORDER_MATERIALS_STATUSES]).eq('materials_status', 'not_ordered').order('scheduled_date', { ascending: true, nullsFirst: false }).limit(1000)
      : base().in('status', [...ORDER_MATERIALS_STATUSES]).eq('materials_status', 'not_ordered').order('scheduled_date', { ascending: true, nullsFirst: false }).limit(cut()),
    base().eq('status', AWAITING_PAYMENT_STATUS).order('sale_date', { ascending: true }).limit(cut()),
  ])
  ;[toOrderRaw, awaiting].forEach(ok)
  let toOrder: { data: unknown[] | null; count: number | null } = toOrderRaw
  if (perJob) {
    const rows = (toOrderRaw.data ?? []) as Array<JobRow & { project_id?: string | null; linked_proposal_id?: string | null; accepted_proposal_id?: string | null; materials_status?: string | null }>
    const need = await (await import('@/lib/job-materials-need')).loadMaterialsNeed(admin, orgId, rows)
    const { jobHasMaterialsStep } = await import('@/lib/job-materials-state')
    const keep = rows.filter((r) => jobHasMaterialsStep(need, r.id))
    toOrder = { data: keep, count: keep.length }
  }
  // Finished jobs not yet collected: the same paid-in-full rule as everywhere (lib/job-collection.ts), so a job whose money is
  // all in never sits here even if its status was not moved on. Works for any job-based company, no service-plans needed.
  const finished = (awaiting.data ?? []) as JobRow[]
  const collections = await jobCollections(admin, orgId, finished.map((j) => j.id))
  // Not owed: paid in full, or nothing to collect at all (no sale amount, not billed by the hour — a builder's lot job). A job the read did not find stays owing.
  const owing = finished.filter((j) => { const c = collections.get(j.id); return !(c && (c.paidInFull || jobHasNothingToCollect(c))) })
  const owingCount = Math.max(0, (awaiting.count ?? 0) - (finished.length - owing.length))
  return [
    toScheduleQueue,
    ...(materialsStep ? [jobQueue('orders-to-send', 'Orders to send', (toOrder.data ?? []) as JobRow[], toOrder.count ?? 0, 'Materials are ordered on every open job.')] : []),
    jobQueue('awaiting-payment', 'Finished, waiting on payment', owing, owingCount, 'Nothing is waiting on payment.'),
  ]
}

/** Storm hits stay listed this many days, so a weekend storm is still on Monday's list. */
const STORM_HIT_DAYS = 3

type StormAlertRow = {
  opportunity_id: string
  event_date: string
  layer: string
  magnitude: number | string | null
  damage: boolean | null
  distance_miles: number | string | null
  match_source: string | null
  routed: boolean | null
  created_at: string
}

/**
 * Open deals and sold customers a storm just hit — a call list. Reads what the storm-alert cron already matched
 * (`storm_opportunity_alerts`); nothing is re-matched here. One line per deal (its biggest hit), newest storm first.
 * Lost deals drop off; sold deals are listed as "customer" (installed or not). Inside-sales routing is untouched; this only lists.
 */
export async function loadStormHitsQueue(admin: SupabaseClient, orgId: string, now = new Date(), cap = cut()): Promise<Queue> {
  const since = new Date(now.getTime() - STORM_HIT_DAYS * 86_400_000).toISOString()
  const alerts = ok(
    await admin
      .from('storm_opportunity_alerts')
      .select('opportunity_id, event_date, layer, magnitude, damage, distance_miles, match_source, routed, created_at')
      .eq('org_id', orgId)
      .gte('created_at', since)
      .order('event_date', { ascending: false })
      .limit(500)
  )
  const rows = (alerts.data ?? []) as StormAlertRow[]
  // Per deal: show its biggest hit (hail beats wind, then size), sort by its latest storm, and remember whether the
  // cron routed it to inside sales (it skips deals a rep is already working, e.g. a close is booked).
  const score = (x: StormAlertRow) => (x.layer === 'hail' ? 1000 : 0) + Number(x.magnitude ?? 0)
  const best = new Map<string, StormAlertRow>()
  const latest = new Map<string, string>()
  const routed = new Set<string>()
  for (const r of rows) {
    const cur = best.get(r.opportunity_id)
    if (!cur || score(r) > score(cur)) best.set(r.opportunity_id, r)
    if ((latest.get(r.opportunity_id) ?? '') < r.event_date) latest.set(r.opportunity_id, r.event_date)
    if (r.routed) routed.add(r.opportunity_id)
  }
  const oppIds = Array.from(best.keys())
  type Opp = { id: string; status: string | null; leads: { homeowner_name: string | null; phone: string | null } | Array<{ homeowner_name: string | null; phone: string | null }> | null }
  const opps: Opp[] = []
  for (let i = 0; i < oppIds.length; i += 200) {
    const res = ok(
      await admin
        .from('opportunities')
        .select('id, status, leads(homeowner_name, phone)')
        .eq('org_id', orgId)
        .in('id', oppIds.slice(i, i + 200))
    )
    opps.push(...((res.data ?? []) as Opp[]))
  }
  const open = opps
    .filter((o) => o.status !== 'lost')
    .map((o) => ({ opp: o, alert: best.get(o.id)! }))
    // Newest storm first; same day → bigger hit first; then id, so the list never reshuffles between emails.
    .sort(
      (a, b) =>
        (latest.get(b.opp.id) ?? '').localeCompare(latest.get(a.opp.id) ?? '') ||
        score(b.alert) - score(a.alert) ||
        a.opp.id.localeCompare(b.opp.id)
    )
  return {
    id: 'storm-hits',
    title: 'Storm hits on open deals and customers',
    count: open.length,
    empty: 'No new storm hits on open deals or customers.',
    items: open.slice(0, cap).map(({ opp, alert }) => {
      const lead = Array.isArray(opp.leads) ? opp.leads[0] : opp.leads
      const name = lead?.homeowner_name?.trim() || 'Customer'
      // Keep any number on a call list; only dialable ones become tap-to-call (see the email renderer).
      const phone = lead?.phone?.trim() || null
      const distance = Number(alert.distance_miles ?? 0)
      const where = alert.match_source === 'swath' && distance <= 0 ? 'inside the storm area' : `${distance.toFixed(1)} mi away`
      const facts = [
        formatStormMagnitudeLabel((alert.layer === 'hail' ? 'hail' : 'wind') as StormAlertLayer, { magnitude: Number(alert.magnitude ?? 0), damage: Boolean(alert.damage) }),
        formatStormEventDateLabel(alert.event_date),
        where,
        opp.status === 'won' ? 'customer' : routed.has(opp.id) ? null : 'a rep is already working this deal',
      ]
        .filter(Boolean)
        .join(' · ')
      return {
        id: opp.id,
        title: name,
        detail: [facts, phone ? formatPhone(phone) : null].filter(Boolean).join(' · '),
        href: `/opportunities/${opp.id}`,
        ref: name,
        note: facts,
        phone,
      }
    }),
  }
}

/** At most this many owner-list reads in flight (the list is one of Today's capped reads, so the two caps multiply only here). */
export const OWNER_LIST_CONCURRENCY = 4

/** Owner: the same queues counted across the whole org; a queue with nothing in it is not shown ("exceptions only"). */
export async function loadOwnerExceptions(admin: SupabaseClient, orgId: string, now = new Date(), opts: { money?: boolean } = { money: true }): Promise<Queue[]> {
  const todayYmd = new Intl.DateTimeFormat('en-CA', { timeZone: NY }).format(now)
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000)
  // Same 14-day window as Needs you (older ones are owner clean-up, see lib/data-health.ts).
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString()
  // All seven reads side by side, at most OWNER_LIST_CONCURRENCY at a time (this list runs inside Today's own capped block); a failed
  // read still fails or degrades exactly as before. Results come back in list order whatever answers first.
  const [noOutcome, stale, overdue, unscheduled, texts, leadsWaiting, sisu] = await runTasksCapped([
    () => admin.from('scheduled_appointments').select('id, address_text, scheduled_for, opportunity_id, lead_id, appointment_type', { count: 'exact' }).eq('org_id', orgId).eq('status', 'scheduled').is('outcome_not_recorded_at', null).lt('scheduled_for', now.toISOString()).gte('scheduled_for', since).order('scheduled_for', { ascending: false }).limit(OUTCOME_READ),
    () => loadUnsignedProposals(admin, orgId, { olderThan: weekAgo }),
    () => admin.from('production_jobs').select('id, job_number, address_text, scheduled_date', { count: 'exact' }).eq('org_id', orgId).eq('status', 'scheduled').lt('scheduled_date', todayYmd).order('scheduled_date').limit(cut()),
    () => admin.from('production_jobs').select('id, job_number, address_text, scheduled_date', { count: 'exact' }).eq('org_id', orgId).in('status', [...JOBS_TO_SCHEDULE_STATUSES]).is('scheduled_date', null).order('sale_date').limit(cut()),
    () => loadSmsInboxQueue(admin, orgId),
    // Inbound leads nobody has contacted (only for companies that turned the reminder on).
    () => loadLeadsWaitingQueue(admin, orgId, now).catch((e): Queue => {
      console.error('today: leads waiting failed', e)
      return leadsWaitingFailedQueue()
    }),
    // Sisu: wins whose sale was later cancelled (KR-97), contest cash waiting for a pay week, prizes to hand out, prize requests (quiet until contests exist).
    () => loadSisuOwnerQueue(admin, orgId).catch((e): Queue | null => {
      console.error('today: sisu review failed', e)
      return null
    }),
  ] as const, OWNER_LIST_CONCURRENCY)
  ;[noOutcome, overdue, unscheduled].forEach(ok)
  const unlogged = await awaitingOutcome(admin, orgId, (noOutcome.data ?? []) as ApptRow[], noOutcome.count ?? 0)
  const queues = [
    apptQueue('no-outcome', 'Appointments with no outcome logged', unlogged.rows, unlogged.count, '', true),
    { ...proposalQueue(stale.rows, stale.count, opts.money), title: 'Proposals waiting over a week, still unsigned', overWeek: true },
    jobQueue('overdue-installs', 'Installs past their date and not started', (overdue.data ?? []) as JobRow[], overdue.count ?? 0, ''),
    jobQueue('unscheduled-jobs', 'Sold jobs with no install date', (unscheduled.data ?? []) as JobRow[], unscheduled.count ?? 0, ''),
    texts,
    leadsWaiting,
    ...(sisu ? [sisu] : []),
  ]
  // A queue that failed to load stays on the list and says so: never "all clear".
  return queues.filter((q) => q.count > 0 || q.empty.includes('couldn’t load'))
}

/**
 * Sisu for the owner (exceptions only): a placed contest / qualified heat whose sale was later cancelled (KR-97, never
 * clawed back — the owner decides), contest prizes not handed out, and prize-store requests waiting. Empty and quiet
 * when Sisu is off or the contests migration is not applied. Names and contest names only: no amounts.
 */
export async function loadSisuOwnerQueue(admin: SupabaseClient, orgId: string): Promise<Queue> {
  const empty: Queue = { id: 'sisu-review', title: 'Sisu wins and prizes to review', count: 0, items: [], empty: 'Nothing to review.' }
  if (!(await (await import('@/lib/org-features-server')).isOrgFeatureOn(orgId, 'incentives'))) return empty
  const { contestsAvailable, loadOwnerReview } = await import('@/lib/sisu-contests-db')
  if (!(await contestsAvailable(admin, orgId))) return empty
  const [review, requests, cashLines] = await Promise.all([
    loadOwnerReview(admin, orgId),
    admin.from('sisu_prize_redemptions').select('id', { count: 'exact', head: true }).eq('org_id', orgId).in('status', ['requested', 'approved']),
    // Contest / heat cash only an owner may approve (line by line); a pending one also holds the old week lock.
    admin.from('payroll_bonus_lines').select('id', { count: 'exact', head: true }).eq('org_id', orgId).in('bonus_type', Array.from((await import('@/lib/payroll-admin-access')).OWNER_ONLY_BONUS_TYPES)).eq('status', 'pending_approval'),
  ])
  // Cash is approved on the Bonuses screen, which needs payroll: with it off there is nothing the owner could do about these.
  const payrollOn = await (await import('@/lib/org-features-server')).isOrgFeatureOn(orgId, 'payroll')
  const cashWaiting = payrollOn ? review.cashWaiting : []
  const href = '/admin/sisu/contests'
  const items: QueueItem[] = [
    ...review.flags.map((f) => ({ id: `flag-${f.id}`, title: `${f.who}: a counted sale was cancelled`, detail: f.what, href, ref: f.who, note: 'Won before the cancel. Nothing clawed back.' })),
    ...cashWaiting.map((c) => ({ id: `cash-${c.id}`, title: `Contest cash waiting for a pay week: ${c.contest}`, detail: 'Settled. The cash goes on payroll as soon as a week is open (checked every hour).', href, ref: c.contest, note: '' })),
    ...review.prizes.map((p) => ({ id: `prize-${p.id}`, title: `Hand out: ${p.prize}`, detail: `${p.who} · ${p.contest}`, href, ref: p.who, note: 'Contest prize' })),
  ]
  const cashCount = cashLines.error || !payrollOn ? 0 : cashLines.count ?? 0
  if (cashCount) items.unshift({ id: 'sisu-cash-lines', title: `${cashCount} contest / heat cash line${cashCount === 1 ? '' : 's'} waiting for your approval`, detail: 'Only an owner approves these. A pending one holds the week from being locked.', href: '/admin/bonuses', ref: 'Bonuses', note: '' })
  const requestCount = requests.error ? 0 : requests.count ?? 0
  if (requestCount) items.push({ id: 'sisu-requests', title: `${requestCount} prize request${requestCount === 1 ? '' : 's'} waiting`, detail: 'Prize store', href: '/sisu/store/manage', ref: 'Prize store', note: '' })
  return { ...empty, count: cashCount + review.flags.length + cashWaiting.length + review.prizes.length + requestCount, items: items.slice(0, cut()) }
}

/**
 * Texts nobody has answered (lib/sms/inbound.ts): a number we could not match to one customer, or a "wrong number".
 * Email-safe: masked number only, never the message body. Empty (and quiet) until the texting migration is applied.
 */
export async function loadSmsInboxQueue(admin: SupabaseClient, orgId: string, cap = cut()): Promise<Queue> {
  const empty = { id: 'texts-waiting', title: 'Texts waiting for you', count: 0, items: [] as QueueItem[], empty: 'No texts waiting.' }
  // Texting is off for this company (or not in its plan): nothing to answer, nothing to show.
  if (!(await (await import('@/lib/org-features-server')).isOrgFeatureOn(orgId, 'texting'))) return empty
  const { data, count, error } = await admin
    .from('sms_inbound')
    .select('id, from_e164, received_at', { count: 'exact' })
    .eq('org_id', orgId)
    .eq('status', 'needs_staff')
    .order('received_at', { ascending: false })
    .limit(cap)
  if (error) return empty // table not there yet: nothing to show, never break Today
  const items = ((data ?? []) as Array<{ id: string; from_e164: string; received_at: string }>).map((r) => ({
    id: r.id,
    title: 'Text from ' + (maskE164(r.from_e164) ?? 'an unknown number'),
    detail: '',
    href: '/admin/texting',
    ref: maskE164(r.from_e164) ?? '',
    note: 'Not matched to one customer',
  }))
  return { ...empty, count: count ?? items.length, items }
}

/**
 * Customer checkups due now (lib/checkups.ts): open checkups whose due date has come, plus visits booked for today or
 * earlier that still have no result.
 * Email-safe like every other queue here — job number and plain facts, no customer name or address.
 */
export async function loadCheckupsDueQueue(admin: SupabaseClient, orgId: string, now = new Date(), cap = cut()): Promise<Queue> {
  const todayYmd = new Intl.DateTimeFormat('en-CA', { timeZone: NY }).format(now)
  const rows = (await loadCheckups(admin, orgId, { open: true })).filter(
    (c) => (c.status === 'due' && c.due_on <= todayYmd) || (c.status === 'booked' && !!c.booked_for && c.booked_for <= todayYmd)
  )
  return {
    id: 'checkups-due',
    title: 'Customer checkups due',
    count: rows.length,
    empty: 'No customer checkups due.',
    items: rows.slice(0, cap).map((c) => {
      const when = c.status === 'booked' ? (c.booked_for === todayYmd ? 'visit booked today' : `visit was booked ${formatDateShort(c.booked_for)}, no result yet`) : c.due_on < todayYmd ? `overdue since ${formatDateShort(c.due_on)}` : 'due today'
      const note = [c.label, when, c.attempts > 0 ? `tried ${c.attempts}×` : null].filter(Boolean).join(' · ')
      return {
        id: c.id,
        title: c.customerName || c.label,
        detail: note,
        href: '/ops/checkups',
        ref: c.jobNumber ? `Job ${c.jobNumber}` : 'Checkup',
        note,
      }
    }),
  }
}

/**
 * Insurance claims that need a person today (insurance switch on): the claim's next step is due or late, or the depreciation package
 * was sent and the carrier has not answered in N days. Email-safe: job number + stage words and day counts, never a name, address or
 * a person's typed step text (`detail` is the screen version and may name the step).
 */
export async function loadInsuranceClaimsQueue(admin: SupabaseClient, orgId: string, now = new Date(), cap = cut()): Promise<Queue> {
  const { loadClaimQueueRows } = await import('@/lib/insurance-claims/db')
  const { rows, count } = await loadClaimQueueRows(admin, orgId, now, cap)
  return {
    id: 'insurance-claims',
    title: 'Insurance claims needing a next step', // roofing-ok: insurance-gated
    count,
    empty: 'No insurance claims are waiting on you.', // roofing-ok: insurance-gated
    items: rows.map((r) => {
      const note = r.reasons.map((x) => x.text).join(' · ')
      return {
        id: r.jobId,
        title: `Job ${r.jobNumber}`.trim(),
        detail: [r.address, r.manualStep ? `Next: ${r.manualStep}` : null, note].filter(Boolean).join(' · '),
        href: `/ops/jobs/${r.jobId}`,
        ref: `Job ${r.jobNumber}`.trim(),
        note,
      }
    }),
  }
}

export function insuranceClaimsFailedQueue(): Queue {
  return { id: 'insurance-claims', title: 'Insurance claims needing a next step', count: 0, empty: 'Insurance claims couldn’t load today.', items: [] } // roofing-ok: insurance-gated
}

/**
 * Service-plan visits (lib/service-plans-db.ts) for companies with the servicePlans switch on: today's visits, one line
 * per crew, and visits skipped in the last 7 days. Email-safe: crew names, plan names and counts, no customer or address.
 * Ids match the industry profiles' planned Today cards ('todays-visits', 'skipped-visits'). Both queues are always returned,
 * even empty: the "Visits left today" tile reads 0 from an empty 'todays-visits' and "—" only when the load failed (no queue).
 * Card lists drop the empty ones with visibleVisitQueues().
 */
export async function loadServiceVisitQueues(admin: SupabaseClient, orgId: string, now = new Date(), scope?: CategoryScope): Promise<Queue[]> {
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const [todays, recent] = await Promise.all([
    loadVisits(admin, orgId, { from: today, to: today, accessNotes: false, scope }),
    loadVisits(admin, orgId, { from: addDaysYmd(today, -7), to: addDaysYmd(today, -1), accessNotes: false, scope }),
  ])
  const byCrew = new Map<string, { name: string; total: number; done: number; open: number }>()
  for (const v of todays.filter((x) => x.status !== 'cancelled')) {
    const key = v.subId ?? (v.userId ? `u:${v.userId}` : 'none')
    const name = v.subName ?? v.userName ?? 'No crew assigned'
    const c = byCrew.get(key) ?? { name, total: 0, done: 0, open: 0 }
    c.total += 1
    if (v.status === 'completed' || v.status === 'skipped') c.done += 1
    else c.open += 1
    byCrew.set(key, c)
  }
  const crewItems = Array.from(byCrew.entries()).map(([key, c]) => {
    const note = `${c.total} visit${c.total === 1 ? '' : 's'}${c.done ? ` · ${c.done} finished` : ''}`
    return { id: key, title: c.name, detail: note, href: `/ops/schedule?view=visits&day=${today}`, ref: c.name, note }
  })
  const skipped = recent.filter((v) => v.status === 'skipped')
  return [
    {
      id: 'todays-visits',
      title: "Today's visits",
      count: todays.filter((v) => v.status === 'scheduled').length,
      empty: 'No visits left today.',
      items: crewItems.slice(0, cut()),
    },
    {
      id: 'skipped-visits',
      title: 'Visits skipped this week',
      count: skipped.length,
      empty: 'No visits skipped.',
      items: skipped.slice(0, cut()).map((v) => {
        const why = v.skipReason ? SKIP_REASON_LABELS[v.skipReason as keyof typeof SKIP_REASON_LABELS] ?? v.skipReason : 'skipped'
        const note = `${formatDateShort(v.scheduledDate)} · ${why}`
        return { id: v.id, title: v.planName, detail: note, href: `/ops/schedule?view=visits&day=${v.scheduledDate}`, ref: v.workOrderNumber ?? 'Visit', note, day: v.scheduledDate }
      }),
    },
  ]
}

/** The visit queues worth a card: empty ones stay out of card lists (the Today tile still reads the unfiltered list). */
export function visibleVisitQueues(queues: Queue[]): Queue[] {
  return queues.filter((q) => q.count > 0 || q.items.length > 0)
}

/**
 * Visits from the last 14 days that are still "scheduled" — the crew never marked them done or skipped. Behind, by the
 * calendar's own count (visits carry no planned time, so "behind" is never guessed from the clock). Cancelled ones are left out.
 */
export async function loadCarriedOverVisitsQueue(admin: SupabaseClient, orgId: string, now = new Date(), cap = cut(), scope?: CategoryScope): Promise<Queue> {
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const rows = (await loadVisits(admin, orgId, { from: addDaysYmd(today, -14), to: addDaysYmd(today, -1), accessNotes: false, scope })).filter((v) => v.status === 'scheduled')
  return {
    id: 'carried-over-visits',
    title: 'Visits left from earlier days',
    count: rows.length,
    empty: 'Every earlier visit is finished or skipped.',
    items: rows.slice(0, cap).map((v) => {
      const note = `${formatDateShort(v.scheduledDate)} · ${v.subName ?? v.userName ?? 'No crew assigned'}`
      return { id: v.id, title: v.planName, detail: note, href: `/ops/schedule?view=visits&day=${v.scheduledDate}`, ref: v.workOrderNumber ?? 'Visit', note, day: v.scheduledDate }
    }),
  }
}

/** Visits in the next 7 days (today included) with no crew and no person on them: nobody is going. */
export async function loadUnassignedVisitsQueue(admin: SupabaseClient, orgId: string, now = new Date(), cap = cut(), scope?: CategoryScope): Promise<Queue> {
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const rows = (await loadVisits(admin, orgId, { from: today, to: addDaysYmd(today, 6), accessNotes: false, scope })).filter((v) => v.status === 'scheduled' && !v.subId && !v.userId)
  return {
    id: 'unassigned-visits',
    title: 'Visits with no crew',
    count: rows.length,
    empty: 'Every visit this week has a crew.',
    items: rows.slice(0, cap).map((v) => {
      const note = `${formatDateShort(v.scheduledDate)} · no crew`
      return { id: v.id, title: v.planName, detail: [v.address, note].filter(Boolean).join(' · '), href: `/ops/schedule?view=visits&day=${v.scheduledDate}`, ref: v.workOrderNumber ?? 'Visit', note, day: v.scheduledDate }
    }),
  }
}

/**
 * THE unpaid card (lib/service-billing-db.ts loadUnpaidInvoices): every sent invoice still owing — a job's or a service
 * customer's, one paid rule (invoicePaidCents) — oldest due first. Replaced 'Finished, waiting on payment' (a job-status
 * list that also showed paid-up jobs); a finished job never invoiced is on Billing → Ready to bill.
 * Id 'unpaid-invoices' = the one Today card for money owed. `money` adds the amount owed to each line and the title
 * count; without it (the morning email, anyone without invoice access) a row is the invoice number and how late it is.
 * Email-safe: `ref`/`note` carry no customer name; the on-screen title does. Null-safe before migration 202611110060.
 */
export async function loadUnpaidInvoicesQueue(admin: SupabaseClient, orgId: string, now = new Date(), opts: { money?: boolean; cap?: number; loaded?: Awaited<ReturnType<typeof loadUnpaidInvoices>> } = {}): Promise<Queue> {
  const cap = opts.cap ?? cut()
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  // A caller that already read the unpaid list (the Money page's tiles) passes it in: one read, not two.
  const loaded = opts.loaded !== undefined ? opts.loaded : await loadUnpaidInvoices(admin, orgId)
  const rows = loaded?.rows ?? []
  const dayNumber = (ymd: string) => Math.floor(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86_400_000)
  const totals = unpaidTotals(rows, today)
  const oldest = Math.max(0, ...rows.map((r) => invoiceDaysOverdue(r.dueAt, today, r.balanceCents)))
  return {
    id: 'unpaid-invoices',
    // Past the read cap the count is a floor: say so rather than print a wrong exact number.
    title: loaded?.capped ? 'Unpaid invoices (oldest 5,000 checked)' : 'Unpaid invoices',
    count: rows.length,
    overdue: totals.overdueCount,
    ...(opts.money && totals.overdueCount > 0 ? { overdueCents: totals.overdueCents } : {}),
    ...(oldest > 0 ? { oldestDays: oldest } : {}),
    empty: 'No unpaid invoices.',
    items: rows.slice(0, cap).map((r) => {
      const due = r.dueAt ? r.dueAt.slice(0, 10) : null
      const late = due ? dayNumber(today) - dayNumber(due) : 0
      const when = !due ? 'no due date' : late > 0 ? `${late} day${late === 1 ? '' : 's'} overdue` : late === 0 ? 'due today' : `due ${formatDateShort(due)}`
      const note = [opts.money ? `${formatCents(r.balanceCents)} owed` : null, when].filter(Boolean).join(' · ')
      return { id: r.id, title: r.billedTo ? `${r.billedTo} (${r.customerName})` : r.customerName, detail: note, href: `/invoices/${r.id}/print`, ref: r.jobNumber ? `Job ${r.jobNumber} · Invoice ${r.invoiceNumber}` : `Invoice ${r.invoiceNumber}`, note, ...(r.jobId ? { jobId: r.jobId } : {}), ...(late > 0 ? { overdue: true } : {}) }
    }),
  }
}

/**
 * Cash and checks a crew took at the door that the office has not confirmed yet (lib/visit-collections-db.ts). Not money until
 * confirmed. Amounts are on screen only for people who see money (`money`); the title is the customer, like the unpaid card.
 */
export async function loadDoorCollectionsQueue(admin: SupabaseClient, orgId: string, opts: { money?: boolean; cap?: number } = {}): Promise<Queue> {
  const { loadPendingCollections } = await import('@/lib/visit-collections-db')
  const rows = await loadPendingCollections(admin, orgId, 200)
  return {
    id: 'door-collections',
    title: 'Cash and checks to confirm',
    count: rows.length,
    empty: 'Nothing to confirm.',
    items: rows.slice(0, opts.cap ?? cut()).map((r) => {
      const note = [opts.money ? formatCents(r.amountCents) : null, r.method === 'check' ? `check${r.checkNumber ? ` #${r.checkNumber}` : ''}` : 'cash', r.crewName].filter(Boolean).join(' · ')
      return { id: r.id, title: r.customerName, detail: note, href: '/billing?view=door', ref: 'Collected at the door', note }
    }),
  }
}

/** The Today card when the unpaid-invoices read failed: said out loud, never "nothing owed". Same id, so it sits in the same place. */
/** A list that failed to load stays on Today and says so: never "all clear". */
export function loadFailedQueue(id: string, title: string): Queue {
  return { id, title, count: 0, empty: `${title} couldn’t load. Try again.`, items: [] }
}

export function unpaidInvoicesFailedQueue(): Queue {
  return { id: 'unpaid-invoices', title: 'Unpaid invoices', count: 0, empty: 'Unpaid invoices couldn’t load today.', items: [] }
}

/**
 * Signed contracts uploaded on a deal that are not a sale yet: the price or the credit waits for the office (lib/contracts/uploaded-contract.ts).
 * Off the list by itself: recorded or signed another way, voided, the deal lost, or a job made (a cancelled one too: that is undone first).
 */
export async function loadContractsToFinishQueue(admin: SupabaseClient, orgId: string, cap = cut()): Promise<Queue> {
  const db = orgDb(admin, orgId)
  // `project_id` is set on a deal's contract files the moment the sale exists, so this stays a short read.
  const files = (ok(await db.from('files').select('opportunity_id, storage_path, file_name, created_at').eq('tag', 'contract').is('project_id', null).not('opportunity_id', 'is', null).order('created_at', { ascending: false }).limit(1000)).data ?? []) as Array<{ opportunity_id: string; storage_path: string; file_name: string | null; created_at: string }>
  const newest = new Map<string, (typeof files)[number]>()
  for (const f of files) if (!newest.has(f.opportunity_id)) newest.set(f.opportunity_id, f)
  const waiting: Array<{ id: string; name: string | null; address: string | null; file: (typeof files)[number] }> = []
  const ids = Array.from(newest.keys())
  for (let i = 0; i < ids.length; i += 100) {
    const some = ids.slice(i, i + 100)
    const [deals, contracts, projects] = await Promise.all([
      db.from('opportunities').select('id, status, address_text, customers(name), leads(homeowner_name)').in('id', some).neq('status', 'lost'),
      db.from('order_form_contracts').select('opportunity_id, status, agreement_type, pdf_storage_path').in('opportunity_id', some).in('status', ['completed', 'voided']),
      db.from('projects').select('id, opportunity_id').in('opportunity_id', some),
    ])
    const done = new Set<string>()
    for (const c of (ok(contracts).data ?? []) as Array<{ opportunity_id: string; status: string; agreement_type: string; pdf_storage_path: string | null }>) {
      if ((c.status === 'completed' && (SALE_AGREEMENT_TYPES as readonly string[]).includes(c.agreement_type)) || c.pdf_storage_path === newest.get(c.opportunity_id)?.storage_path) done.add(c.opportunity_id)
    }
    const dealOf = new Map(((ok(projects).data ?? []) as Array<{ id: string; opportunity_id: string }>).map((p) => [p.id, p.opportunity_id]))
    if (dealOf.size) {
      const jobs = (ok(await db.from('production_jobs').select('project_id').in('project_id', Array.from(dealOf.keys()))).data ?? []) as Array<{ project_id: string }>
      for (const j of jobs) done.add(dealOf.get(j.project_id)!)
    }
    type Named<K extends string> = { [k in K]: string | null } | null
    for (const d of (ok(deals).data ?? []) as Array<{ id: string; address_text: string | null; customers: Named<'name'>; leads: Named<'homeowner_name'> }>) {
      if (!done.has(d.id)) waiting.push({ id: d.id, name: d.customers?.name || d.leads?.homeowner_name || null, address: d.address_text, file: newest.get(d.id)! })
    }
  }
  waiting.sort((a, b) => a.file.created_at.localeCompare(b.file.created_at))
  return {
    id: 'contracts-to-finish',
    title: 'Signed contracts to finish',
    count: waiting.length,
    empty: '',
    items: waiting.slice(0, cap).map((w) => ({
      id: w.id,
      title: w.name || w.address || 'Deal',
      detail: [w.name ? w.address : null, `uploaded ${formatDateShort(w.file.created_at)}`].filter(Boolean).join(' · '),
      href: `/opportunities/${w.id}#contract-section`,
      ref: 'Signed contract',
      note: 'waiting for the office',
    })),
  }
}

/**
 * Changes an AI app prepared for THIS person that wait for their Approve (lib/ai-connector/changes.ts). Per person, not org-wide:
 * nobody else may approve them. Titles only (no customer details): the review page shows the exact change.
 */
export async function loadAiChangesQueue(admin: SupabaseClient, orgId: string, userId: string, now = new Date()): Promise<Queue> {
  const { data, count } = ok(
    await admin
      .from('ai_changes')
      .select('id, preview, created_at', { count: 'exact' })
      .eq('org_id', orgId)
      .eq('user_id', userId)
      .eq('status', 'pending')
      .gt('expires_at', now.toISOString())
      .order('created_at', { ascending: false })
      .limit(cut())
  )
  const rows = (data ?? []) as Array<{ id: string; preview: { title?: string } | null; created_at: string }>
  return {
    id: 'ai-changes',
    title: 'AI changes waiting for your approval',
    count: count ?? rows.length,
    empty: '',
    // Several waiting: the first row opens the list where they can be approved together (/ai-changes).
    items: rows.map((r, i) => ({ id: r.id, title: r.preview?.title ?? 'A change', detail: `Prepared ${formatTime(r.created_at)}. Open it to approve or decline.`, href: i === 0 && rows.length > 1 ? '/ai-changes' : `/ai-changes/${r.id}`, ref: 'AI change', note: 'Waiting for your approval' })),
  }
}

/**
 * Reminders (lib/reminders.ts is the one reader). `mine` = open reminders assigned to this person (overdue first, then by day);
 * `others` (owner / office only) = everyone else's open reminders. Text = what the writer typed plus the day and the person —
 * never a customer's name, phone or address. Each row opens the record it is about, through that record's own access rules.
 */
export async function loadRemindersQueue(
  admin: SupabaseClient,
  orgId: string,
  viewer: { id: string },
  scope: 'mine' | 'others',
  now = new Date(),
  opts: { canMakeVisit?: boolean } = {}
): Promise<Queue> {
  const today = await orgTodayYmd(admin, orgId, now)
  const rows = await listReminders(admin, orgId, { viewerId: viewer.id, all: scope === 'others', limit: 200 })
  const picked = rows.filter((r) => (scope === 'mine' ? r.assigneeId === viewer.id : r.assigneeId !== viewer.id))
  // "Make a visit" (service plans on + the viewer may edit visits): a property-only reminder gets its customer from the property.
  const customerOf = new Map<string, string>()
  const visitable = picked.filter((r) => reminderCanBecomeVisit(r, !!opts.canMakeVisit))
  const needCustomer = Array.from(new Set(visitable.filter((r) => !r.customerId && r.propertyId).map((r) => r.propertyId as string)))
  if (needCustomer.length > 0) {
    const { data } = await orgDb(admin, orgId).from('properties').select('id, customer_id').in('id', needCustomer)
    for (const p of (data ?? []) as Array<{ id: string; customer_id: string | null }>) if (p.customer_id) customerOf.set(p.id, p.customer_id)
  }
  const visitFor = (r: (typeof picked)[number]): QueueItem['visit'] => {
    if (!reminderCanBecomeVisit(r, !!opts.canMakeVisit)) return undefined
    const customerId = r.customerId ?? (r.propertyId ? customerOf.get(r.propertyId) : undefined)
    return customerId ? { customerId, propertyId: r.propertyId, date: visitDateForReminder(r.dueOn, today), today, text: r.body } : undefined
  }
  const asItem = (r: (typeof picked)[number]): QueueItem => ({
    id: r.id,
    reminderId: r.id,
    title: r.body,
    // A timed task adds its time after the day; an unscheduled one reads exactly as before.
    detail: `${r.isPrivate ? 'Private · ' : ''}${r.dueOn < today ? 'Overdue · ' : r.dueOn === today ? 'Today · ' : ''}${formatDateWeekday(r.dueOn)}${r.dueTime ? ` · ${taskTimeLabel(r.dueTime, r.durationMinutes)}` : ''}${scope === 'others' ? ` · ${r.assigneeName ?? 'Someone'}` : r.createdById && r.createdById !== viewer.id ? ` · from ${r.createdByName ?? 'someone'}` : ''}`,
    href: reminderHref(r) ?? '/today',
    ref: 'Reminder',
    note: r.dueOn < today ? 'Overdue' : r.dueOn === today ? 'Due today' : 'Coming up',
    ...(visitFor(r) ? { visit: visitFor(r) } : {}),
  })
  // What needs attention now (due today + overdue) is the list and the count; later days sit collapsed under it.
  const due = picked.filter((r) => r.dueOn <= today)
  const later = picked.filter((r) => r.dueOn > today)
  const upcoming = later.map(asItem)
  const base = { count: due.length, items: due.slice(0, cut()).map(asItem), empty: 'Nothing due.', ...(later.length > 0 ? { upcoming } : {}) }
  return scope === 'mine' ? { id: 'my-reminders', title: 'My reminders', ...base } : { id: 'all-reminders', title: 'Everyone’s reminders', ...base }
}

const HREF_ID = '([0-9a-fA-F-]{36})'
type RecordRef = { kind: 'job' | 'deal' | 'lead' | 'customer' | 'proposal' | 'invoice'; id: string; customerId?: string }

/** The record a Today row opens (from its link), or null when the row is not about one record (a crew total, a settings link…). */
function recordOfHref(href: string): RecordRef | null {
  let m = href.match(new RegExp(`^/ops/jobs/${HREF_ID}`))
  if (m) return { kind: 'job', id: m[1] }
  m = href.match(new RegExp(`^/c/${HREF_ID}/d/${HREF_ID}`))
  if (m) return { kind: 'deal', id: m[2], customerId: m[1] }
  m = href.match(new RegExp(`^/c/lead/${HREF_ID}`))
  if (m) return { kind: 'lead', id: m[1] }
  m = href.match(new RegExp(`^/(?:c|customers)/${HREF_ID}`))
  if (m) return { kind: 'customer', id: m[1] }
  m = href.match(new RegExp(`^/opportunities/${HREF_ID}`))
  if (m) return { kind: 'deal', id: m[1] }
  m = href.match(new RegExp(`^/leads/${HREF_ID}`))
  if (m) return { kind: 'lead', id: m[1] }
  m = href.match(new RegExp(`^/proposals/${HREF_ID}`))
  if (m) return { kind: 'proposal', id: m[1] }
  m = href.match(new RegExp(`^/invoices/${HREF_ID}/print`))
  if (m) return { kind: 'invoice', id: m[1] }
  return null
}

/**
 * Today for a person limited to some work categories: a row about a customer, job, deal, lead, proposal or invoice outside their
 * categories is dropped (job override, else the customer; a deal follows its customer, else its lead). A row that is not about one
 * record stays; the visit queues are scoped where they load (loadVisits). The count is the VISIBLE count (a hidden total would leak). A record that cannot be read is dropped (fail closed). Unlimited: the same queues, no query.
 */
export async function scopeQueues(admin: SupabaseClient, orgId: string, scope: CategoryScope, queues: Queue[]): Promise<Queue[]> {
  if (!scope.limited) return queues
  const db = orgDb(admin, orgId)
  const rows = queues.flatMap((q) => [...q.items, ...(q.upcoming ?? [])])
  const refs = new Map<string, RecordRef>()
  for (const r of rows) {
    const ref = recordOfHref(r.href)
    if (ref) refs.set(`${ref.kind}:${ref.id}`, ref)
  }
  const allowed = new Set<string>()
  const list = Array.from(refs.values())
  const byKind = (k: RecordRef['kind']) => list.filter((r) => r.kind === k)
  try {
    const customers = byKind('customer')
    for (const r of customers) if (await customerInScope(admin, orgId, scope, r.id)) allowed.add(`customer:${r.id}`)
    for (const r of byKind('lead')) if (await leadInScope(admin, orgId, scope, r.id)) allowed.add(`lead:${r.id}`)
    const deals = byKind('deal')
    if (deals.length) {
      const { data, error } = await db.from('opportunities').select('id, customer_id, lead_id').in('id', deals.map((d) => d.id))
      if (error) throw error
      for (const d of (data ?? []) as Array<{ id: string; customer_id: string | null; lead_id: string | null }>) if (await dealInScope(admin, orgId, scope, d)) allowed.add(`deal:${d.id}`)
    }
    const proposals = byKind('proposal')
    if (proposals.length) {
      const { data, error } = await db.from('proposals').select('id, opportunity_id').in('id', proposals.map((p) => p.id))
      if (error) throw error
      const opps = Array.from(new Set(((data ?? []) as Array<{ opportunity_id: string | null }>).map((p) => p.opportunity_id).filter((x): x is string => !!x)))
      const ok = new Set<string>()
      if (opps.length) {
        const res = await db.from('opportunities').select('id, customer_id, lead_id').in('id', opps)
        if (res.error) throw res.error
        for (const d of (res.data ?? []) as Array<{ id: string; customer_id: string | null; lead_id: string | null }>) if (await dealInScope(admin, orgId, scope, d)) ok.add(d.id)
      }
      for (const p of (data ?? []) as Array<{ id: string; opportunity_id: string | null }>) if (p.opportunity_id && ok.has(p.opportunity_id)) allowed.add(`proposal:${p.id}`)
    }
    const jobs = byKind('job')
    if (jobs.length) {
      const { data, error } = await db.from('production_jobs').select('id, customer_id').in('id', jobs.map((j) => j.id))
      if (error) throw error
      const keep = await filterJobOrCustomerRows(admin, orgId, scope, ((data ?? []) as Array<{ id: string; customer_id: string | null }>), (j) => ({ jobId: j.id, customerId: j.customer_id }))
      keep.forEach((j) => allowed.add(`job:${j.id}`))
    }
    const invoices = byKind('invoice')
    if (invoices.length) {
      const { data, error } = await db.from('job_invoices').select('id, job_id, customer_id').in('id', invoices.map((i) => i.id))
      if (error) throw error
      const invRows = (data ?? []) as Array<{ id: string; job_id: string | null; customer_id: string | null }>
      // A job invoice's customer is its JOB's (production_jobs), never the invoice's own column.
      const jobIds = Array.from(new Set(invRows.map((i) => i.job_id).filter((x): x is string => !!x)))
      const jobCustomer = new Map<string, string | null>()
      if (jobIds.length) {
        const res = await db.from('production_jobs').select('id, customer_id').in('id', jobIds)
        if (res.error) throw res.error
        for (const j of (res.data ?? []) as Array<{ id: string; customer_id: string | null }>) jobCustomer.set(j.id, j.customer_id)
      }
      const keep = await filterJobOrCustomerRows(admin, orgId, scope, invRows, (i) => ({ jobId: i.job_id, customerId: i.job_id ? jobCustomer.get(i.job_id) ?? null : i.customer_id }))
      keep.forEach((i) => allowed.add(`invoice:${i.id}`))
    }
  } catch (e) {
    console.error('today scope failed', e)
    // Fail closed: keep only rows that are not about one record.
  }
  const keepRow = (r: QueueItem) => {
    const ref = recordOfHref(r.href)
    return !ref || allowed.has(`${ref.kind}:${ref.id}`)
  }
  return queues.map((q) => {
      const items = q.items.filter(keepRow)
      const upcoming = q.upcoming?.filter(keepRow)
      // A limited person's totals would count records they cannot see: only the visible count is left.
      const { overdueCents: _cents, oldestDays: _days, ...rest } = q
      return { ...rest, items, ...(upcoming ? { upcoming } : {}), count: items.length, ...(q.count > q.items.length ? { short: true } : {}), ...(q.overdue !== undefined ? { overdue: items.filter((i) => i.overdue).length } : {}) }
  })
}
