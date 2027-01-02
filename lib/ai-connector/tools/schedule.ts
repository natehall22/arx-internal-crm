/**
 * Scheduling through the AI connector (owner decision 2026-12-18, Nathan). Each change tool only PREPARES; the person taps Approve
 * in the CRM and the SAME writer the screen uses saves it — never a second scheduling path:
 *   book_one_off_visit → createOneOffVisit (POST /api/ops/visits, the "one-off visit" sheet) with the screen's gate
 *   schedule_job_crew  → assignInstallTradeAsStaff (POST /api/ops/install-schedule/assign: /ops/schedule, the job page's crews card)
 *   assign_visit_crew  → applyVisitAction 'assign' (POST /api/ops/visits/[id], the Visits board crew picker)
 *   set_visit_time     → applyVisitAction 'time' (POST /api/ops/visits/[id], the Visits board "Arrival time" sheet)
 * plus the read tool list_crews (active crews + the company's work types, so the AI has ids to pass).
 * Whatever the screen's writer sets off (crew calendar invites, crew photo links, the company's automatic customer messages) is
 * said plainly in the preview and happens only after Approve, exactly as from the screen. Days are the company's calendar days
 * (its time zone); a past day is refused.
 */
import { z } from 'zod'

import { writeTool } from '@/lib/ai-connector/changes'
import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { cleanText } from '@/lib/ai-connector/tools/writes'
import { ID, ToolError, type ChangePreview, type McpTool, type ToolContext } from '@/lib/ai-connector/tools/types'
import { recordScopeOf, customerHiddenFrom, recordHiddenFrom, workOrderInScope } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { visitMessageOutlook, type VisitMessageOutlook } from '@/lib/customer-messages-db'
import { assignInstallTradeAsStaff, staffAssignRefusal } from '@/lib/install-schedule-assign'
import { justMoved, moveCountsAsRoll } from '@/lib/work-order-moves-db'
import { loadTradeWithJob } from '@/lib/job-trade-calendar'
import { formatWallClock12h, HALF_DAY_START_VALUES, parseInstallDays } from '@/lib/job-trades'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadSubCrews } from '@/lib/org-crew-list'
import { activeTrades, loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { addDaysYmd, isYmd, SERVICE_VISIT_TYPE, visitHorizon, ymdInZone } from '@/lib/service-plans'
import { applyVisitAction, createOneOffVisit, loadVisitsPage } from '@/lib/service-plans-db'
import { resolveServicePlanAccess } from '@/lib/service-plans-access'
import { orgDb } from '@/lib/supabase/org-db'
import { lastWorkDay, papersNote } from '@/lib/trade-papers'
import { crewPapers } from '@/lib/trade-papers-db'
import { papersStop } from '@/lib/trade-papers-stop'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { emergencyReady } from '@/lib/visit-window-db'
import { cleanVisitTime, visitTimeHistoryText, EMERGENCY_NOT_READY } from '@/lib/visit-window'
import { isFieldRole } from '@/lib/threads/visibility'

const REFUSED = 'You do not have permission to make this change in the app, so the AI cannot either.'
const NO_CUSTOMER_MESSAGE = 'No message is sent to the customer.'
const link = (label: string, path: string) => ({ label, path })
const ymd = z.string().refine(isYmd, 'Use YYYY-MM-DD')
const HM = /^([01]\d|2[0-3]):[0-5]\d$/
const optName = z
  .string()
  .max(320)
  .transform(cleanText)
  .pipe(z.string().min(1).max(80))
  .optional()

/** The company's calendar day now (its own time zone, DST-safe: Intl does the zone math). */
export async function companyToday(ctx: ToolContext): Promise<string> {
  return ymdInZone(new Date(ctx.now ?? Date.now()), await loadOrgTimeZone(ctx.admin, ctx.orgId))
}

/** "Mon, Mar 15, 2027" for a calendar day. Pure: a YYYY-MM-DD is a calendar day, never an instant, so no zone can shift it. */
export function dayWords(day: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${day}T00:00:00Z`))
}

const LENGTH_WORDS: Record<string, string> = { '0.5': 'Half a day', '1': '1 day', '1.5': '1½ days', '2': '2 days' }
const lengthWords = (n: number) => LENGTH_WORDS[String(n)] ?? `${n} days`

async function refuseFieldRole(ctx: ToolContext) {
  if (isFieldRole(await resolveThreadViewer(ctx.admin, ctx.profile))) throw new ToolError('denied', REFUSED, 'field_role')
}

type Crew = { id: string; name: string; schedulingEmail: string | null }

/** A crew of THIS company that is still active. Another company's crew, a removed one and no such id get the same answer. */
async function activeCrew(ctx: ToolContext, crewId: string): Promise<Crew> {
  const { data } = await orgDb(ctx.admin, ctx.orgId).from('sub_contractors').select('id, company_name, active, scheduling_email').eq('id', crewId).maybeSingle()
  const row = data as { id: string; company_name: string | null; active: boolean | null; scheduling_email: string | null } | null
  if (!row || row.active !== true) throw new ToolError('bad_input', 'Pick one of the company\'s active crews (list_crews).', 'crew_not_active')
  return { id: row.id, name: row.company_name || 'Crew', schedulingEmail: row.scheduling_email || null }
}

async function crewName(ctx: ToolContext, crewId: string | null): Promise<string | null> {
  if (!crewId) return null
  const { data } = await orgDb(ctx.admin, ctx.orgId).from('sub_contractors').select('company_name').eq('id', crewId).maybeSingle()
  return (data as { company_name?: string | null } | null)?.company_name || 'Another crew'
}

const CHANNEL_WORDS: Record<string, string> = { email: 'email', sms: 'text' }
const byChannels = (channels: readonly string[]) => channels.map((c) => CHANNEL_WORDS[c] ?? c).join(' and ')

/**
 * What the company's automatic customer messages will do for this customer's visit, worded from the SENDER's own checks
 * (`visitMessageOutlook`: switches, the channel, company details, opt-out, address, suppression / text consent). The approval
 * itself sends nothing; the CRM's message run (or the crew's tap) sends them exactly as for a visit made on screen. Pure wording.
 */
export function visitMessageWarnings(o: VisitMessageOutlook, opts: { visitIsToday?: boolean } = {}): string[] {
  const out: string[] = []
  for (const k of o.kinds) {
    const how = byChannels(k.channels)
    if (k.kind === 'visit_reminder') {
      out.push(`The company's visit reminder is on for this customer: it goes by ${how} ${o.reminderDays} day${o.reminderDays === 1 ? '' : 's'} before the visit${opts.visitIsToday ? ' (a visit for today gets one only if it goes out before 11 AM)' : ''}.`)
    } else if (k.kind === 'visit_on_the_way') out.push(`The customer gets the "on the way" message by ${how} when the crew taps On my way.`)
    else out.push(`The customer gets the "done" message by ${how} when the crew marks the visit done.`)
  }
  if (!out.length) out.push(NO_CUSTOMER_MESSAGE)
  return out
}

/* ---- list_crews (read) ----------------------------------------------------------------------------------------------- */

export const listCrews: McpTool = {
  name: 'list_crews',
  title: 'List crews and work types',
  description: 'The company\'s active crews (id + name) and its work types (slug + label), for scheduling a visit or a job\'s crew.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  schema: z.object({}).strict(),
  readOnly: true,
  async run(ctx) {
    await refuseFieldRole(ctx).catch(() => {
      throw new ToolError('denied')
    })
    const [ops, plans] = await Promise.all([resolveOpsAccess(ctx.admin, ctx.userId, ctx.profile), resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)])
    // The people who schedule: on the job board, or on the Visits board.
    if (!ops.canJobBoard && !(plans.feature && plans.view)) throw new ToolError('denied')
    const [crews, trades] = await Promise.all([loadSubCrews(ctx.admin, ctx.orgId), loadOrgTrades(ctx.admin, ctx.orgId)])
    return {
      data: {
        crews: crews.map((c) => ({ id: c.id, name: wrapUntrusted(c.name, 120), kind: c.crew_type })),
        work_types: activeTrades(trades).map((t) => ({ slug: t.slug, label: wrapUntrusted(t.label, 60) })),
      },
      recordIds: crews.map((c) => c.id),
    }
  },
}

/* ---- book_one_off_visit → createOneOffVisit ---------------------------------------------------------------------------- */

const oneOffSchema = z
  .object({
    customer_id: z.string().regex(ID),
    property_id: z.string().regex(ID).optional(),
    work_type: z.string().regex(/^[a-z0-9_]{1,40}$/),
    date: ymd,
    crew_id: z.string().regex(ID).optional(),
    name: optName,
    arrive_start: z.string().regex(HM).optional(),
    arrive_end: z.string().regex(HM).optional(),
    emergency: z.boolean().optional(),
  })
  .strict()
type OneOffArgs = z.infer<typeof oneOffSchema>

/** The one-off visit sheet's door (POST /api/ops/visits): service plans on + visit editing, the customer in the person's categories. */
async function oneOffGate(ctx: ToolContext, a: OneOffArgs) {
  await refuseFieldRole(ctx)
  const access = await resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)
  if (!access.feature || !access.edit) throw new ToolError('denied', REFUSED, 'no_permission')
  const db = orgDb(ctx.admin, ctx.orgId)
  const { data: cust } = await db.from('customers').select('id, name').eq('id', a.customer_id).maybeSingle()
  if (!cust || (await customerHiddenFrom(ctx.admin, ctx.profile as never, a.customer_id))) throw new ToolError('not_found')
  const { data: propRows } = await db.from('properties').select('id, label, address_text, active').eq('customer_id', a.customer_id).order('id')
  const props = ((propRows ?? []) as Array<{ id: string; label: string | null; address_text: string | null; active: boolean | null }>).filter((p) => p.active !== false)
  let prop = a.property_id ? props.find((p) => p.id === a.property_id) : props.length === 1 ? props[0] : undefined
  if (!prop) {
    if (a.property_id) throw new ToolError('bad_input', 'That property is not one of this customer\'s serviced properties (get_customer lists them).', 'bad_property')
    throw new ToolError('bad_input', props.length ? 'This customer has more than one property: pass property_id (get_customer lists them).' : 'This customer has no property to visit yet. Add one in the CRM first.', 'property_needed')
  }
  prop = prop as NonNullable<typeof prop>
  const trades = await loadOrgTrades(ctx.admin, ctx.orgId)
  const trade = trades.find((t) => t.slug === a.work_type && t.active)
  if (!trade) throw new ToolError('bad_input', 'Pick one of the company\'s work types (list_crews lists them).', 'bad_work_type')
  const today = await companyToday(ctx)
  if (a.date < today) throw new ToolError('bad_input', 'Pick today or a later day.', 'in_past')
  if (a.date > visitHorizon(today).to) throw new ToolError('bad_input', 'Pick a day within the next 6 weeks.', 'too_far')
  const crew = a.crew_id ? await activeCrew(ctx, a.crew_id) : null
  const { data: same } = await db.from('work_orders').select('id').eq('work_order_type', SERVICE_VISIT_TYPE).eq('property_id', prop.id).eq('scheduled_date', a.date).eq('status', 'scheduled').limit(1)
  // The arrival window / Emergency: the same check the writer runs (company clock, overnight, DST, already over).
  const time = await timeFor(ctx, { start: a.arrive_start, end: a.arrive_end, emergency: a.emergency }, a.date)
  return { customer: cust as { id: string; name: string | null }, prop, trade, crew, today, time, duplicate: (same ?? []).length > 0 }
}

/** A window + flag for a visit on `day`, checked as the writer checks it; Emergency refused until its database update is in. */
async function timeFor(ctx: ToolContext, raw: { start?: string; end?: string; emergency?: boolean }, day: string, previous?: Parameters<typeof cleanVisitTime>[4]) {
  const clean = cleanVisitTime(raw, day, await loadOrgTimeZone(ctx.admin, ctx.orgId), new Date(ctx.now ?? Date.now()), previous)
  if (!clean.ok) throw new ToolError('bad_input', clean.error, 'bad_time')
  if (clean.value.emergency && !(await emergencyReady(ctx.admin, ctx.orgId))) throw new ToolError('bad_input', EMERGENCY_NOT_READY, 'emergency_not_ready')
  return clean.value
}

/** The writer's own double-submit key, made from the change id: the same approval can never make a second visit. */
export const oneOffKeyOf = (changeId: string) => `ai_${changeId.replace(/[^A-Za-z0-9]/g, '').slice(0, 60)}`

export const bookOneOffVisit = writeTool({
  name: 'book_one_off_visit',
  title: 'Book a one-off visit for a customer',
  description: 'Books ONE visit (not a recurring plan) at a customer\'s property on a day (today or within 6 weeks, the company\'s calendar day), optionally with a crew. Same as the one-off visit sheet in the CRM. No price is set. The preview says which automatic customer messages (reminder, on the way, done) the company has on.',
  inputSchema: {
    type: 'object',
    properties: {
      customer_id: { type: 'string', description: 'Customer id from find_customer' },
      property_id: { type: 'string', description: 'Property id from get_customer (needed when the customer has more than one)' },
      work_type: { type: 'string', description: 'Work type slug from list_crews' },
      date: { type: 'string', description: 'Day, YYYY-MM-DD (today or later, within 6 weeks)' },
      crew_id: { type: 'string', description: 'Crew id from list_crews (optional)' },
      arrive_start: { type: 'string', description: 'Arrival window start, HH:MM on the company clock (optional; with arrive_end)' },
      arrive_end: { type: 'string', description: 'Arrival window end, HH:MM (earlier than the start = overnight, ends the next day)' },
      emergency: { type: 'boolean', description: 'Mark it Emergency (red on the schedule; booked for today on a crew, its lead is alerted)' },
      name: { type: 'string', maxLength: 80, description: 'Short name for the visit, e.g. "Spring cleanup" (optional). The customer sees it in reminders.' },
    },
    required: ['customer_id', 'work_type', 'date'],
    additionalProperties: false,
  },
  schema: oneOffSchema,
  write: {
    idempotent: true,
    async prepare(ctx, a): Promise<ChangePreview> {
      const g = await oneOffGate(ctx, a)
      const outlook = await visitMessageOutlook(ctx.admin, ctx.orgId, g.customer.id, new Date(ctx.now ?? Date.now()))
      const warnings = visitMessageWarnings(outlook, { visitIsToday: a.date === g.today })
      warnings.push(g.crew ? `It goes on ${g.crew.name}'s day list and crew phone page. The crew is not emailed or texted.` : 'No crew yet: it waits on the Visits board for a crew.')
      warnings.push('No price is set. Add one on the visit if it should be billed.')
      if (g.duplicate) warnings.push('This property already has a visit scheduled that day.')
      if (g.time.emergency && g.crew && a.date === g.today) warnings.push(`${g.crew.name}'s crew lead gets an Emergency alert on their phone.`)
      return {
        title: 'Book a one-off visit',
        lines: [
          { label: 'Customer', value: g.customer.name || 'Customer' },
          { label: 'Property', value: [g.prop.label, g.prop.address_text].filter(Boolean).join(' — ') || 'Property' },
          { label: 'Work', value: g.trade.label },
          ...(a.name ? [{ label: 'Name (the customer sees it)', value: a.name }] : []),
          { label: 'Day', value: dayWords(a.date) },
          { label: 'Crew', value: g.crew?.name ?? 'None yet' },
          ...(g.time.arriveStart || g.time.emergency ? [{ label: 'Arrival', value: visitTimeHistoryText(g.time) }] : []),
        ],
        links: [link('Open the customer', `/c/${g.customer.id}`)],
        recordIds: [g.customer.id, g.prop.id, ...(g.crew ? [g.crew.id] : [])],
        warnings,
      }
    },
    async apply(ctx, a, changeId) {
      const g = await oneOffGate(ctx, a)
      const body = { property_id: g.prop.id, trade: g.trade.slug, date: a.date, ...(a.name ? { name: a.name } : {}), ...(g.crew ? { sub_id: g.crew.id } : {}), ...(g.time.arriveStart || g.time.emergency ? { arrive_start: g.time.arriveStart, arrive_end: g.time.arriveEnd, emergency: g.time.emergency } : {}), idempotency_key: oneOffKeyOf(changeId) }
      const res = await createOneOffVisit(ctx.admin, ctx.orgId, ctx.userId, g.customer.id, body, new Date(ctx.now ?? Date.now()))
      if (!res.ok) throw new ToolError(res.status === 404 ? 'not_found' : 'bad_input', res.error, 'one_off_refused')
      return { summary: `Visit booked for ${dayWords(res.date)}${res.workOrderNumber ? ` (${res.workOrderNumber})` : ''}.${res.warning ? ` ${res.warning}` : ''}`, links: [link('Open the customer', `/c/${g.customer.id}`)], recordIds: [g.customer.id, ...(res.visitId ? [res.visitId] : [])] }
    },
  },
})

/* ---- schedule_job_crew → assignInstallTradeAsStaff --------------------------------------------------------------------- */

const LENGTHS = [0.5, 1, 1.5, 2] as const
const jobCrewSchema = z
  .object({
    work_order_id: z.string().regex(ID),
    crew_id: z.string().regex(ID),
    date: ymd.optional(),
    length_days: z.number().refine((n) => (LENGTHS as readonly number[]).includes(n), 'Use 0.5, 1, 1.5 or 2').optional(),
    start_time: z.enum(HALF_DAY_START_VALUES).optional(),
  })
  .strict()
type JobCrewArgs = z.infer<typeof jobCrewSchema>

/** /ops/schedule's door: job editing (staffAssignRefusal), the work order inside the person's categories, never a field role. */
async function jobCrewGate(ctx: ToolContext, a: JobCrewArgs) {
  await refuseFieldRole(ctx)
  const actor = { userId: ctx.userId, profile: ctx.profile as never }
  if (await staffAssignRefusal(ctx.admin, actor)) throw new ToolError('denied', REFUSED, 'no_permission')
  if (await recordHiddenFrom(ctx.admin, ctx.profile as never, a.work_order_id, workOrderInScope)) throw new ToolError('not_found')
  const loaded = await loadTradeWithJob(ctx.admin, ctx.orgId, a.work_order_id)
  if (!loaded) throw new ToolError('not_found')
  const { trade, job } = loaded
  if (job.cancelled_at) throw new ToolError('bad_input', 'This job is cancelled.', 'job_cancelled')
  if (trade.status === 'completed' || trade.status === 'cancelled') throw new ToolError('bad_input', `This crew work is ${trade.status}. Reopen it in the CRM first.`, `trade_${trade.status}`)
  // Saving puts the work back to "scheduled": never do that to a crew already working it. Change it on the job page.
  if (trade.status === 'in_progress') throw new ToolError('bad_input', 'This crew work is in progress. Change it on the job page in the CRM.', 'trade_in_progress')
  const crew = await activeCrew(ctx, a.crew_id)
  const today = await companyToday(ctx)
  const day = a.date ?? trade.scheduled_date
  if (!day) throw new ToolError('bad_input', 'This crew work has no day yet: give a date.', 'date_needed')
  if (day < today) throw new ToolError('bad_input', a.date ? 'Pick today or a later day.' : 'This crew work sits on a past day: give a new date.', 'in_past')
  if (day > addDaysYmd(today, 366)) throw new ToolError('bad_input', 'Pick a day within the next year.', 'too_far')
  const oldLength = parseInstallDays(trade.install_days) ?? 1
  const length = a.length_days ?? oldLength
  if (a.start_time && length !== 0.5) throw new ToolError('bad_input', 'A start time is only for a half-day booking (length_days 0.5).', 'time_needs_half_day')
  const startTime = length === 0.5 ? a.start_time ?? (trade.scheduled_time_start ? String(trade.scheduled_time_start).slice(0, 5) : '08:00') : null
  const oldStart = trade.scheduled_time_start ? String(trade.scheduled_time_start).slice(0, 5) : null
  const crewChanged = trade.assigned_sub_id !== crew.id
  const dayChanged = trade.scheduled_date !== day
  if (!crewChanged && !dayChanged && length === oldLength && (length !== 0.5 || startTime === oldStart) && trade.status === 'scheduled') {
    throw new ToolError('bad_input', 'It is already scheduled that way.', 'no_change')
  }
  const oldCrew = crewChanged ? await crewName(ctx, trade.assigned_sub_id) : null
  const label = tradeLabel(trade.trade, await loadOrgTrades(ctx.admin, ctx.orgId))
  return { trade, job, crew, day, length, startTime, crewChanged, dayChanged, oldCrew, label }
}

export const scheduleJobCrew = writeTool({
  name: 'schedule_job_crew',
  title: 'Schedule a crew for a job',
  description: 'Puts one crew work item of a job (one per trade — ids are the "crews" of get_job_summary) on a crew\'s day: sets or moves its day, changes its crew, or its length (0.5, 1, 1.5 or 2 days). Same as Jobs → Schedule in the CRM. Nobody is emailed or texted: crews with the app get one push after a few minutes, others are told when someone taps Send schedule on the Schedule. Leave date out to change only the crew.',
  inputSchema: {
    type: 'object',
    properties: {
      work_order_id: { type: 'string', description: 'The crew work id from get_job_summary → crews[].id' },
      crew_id: { type: 'string', description: 'Crew id from list_crews' },
      date: { type: 'string', description: 'Day, YYYY-MM-DD, today or later (leave out to keep the current day)' },
      length_days: { type: 'number', enum: [...LENGTHS], description: 'How long the crew is there (leave out to keep it)' },
      start_time: { type: 'string', enum: [...HALF_DAY_START_VALUES], description: 'Start, only for a half-day booking (default 08:00): one of the times the schedule screen offers' },
    },
    required: ['work_order_id', 'crew_id'],
    additionalProperties: false,
  },
  schema: jobCrewSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const g = await jobCrewGate(ctx, a)
      const warnings: string[] = []
      warnings.push(`Nobody is emailed or texted now. If ${g.crew.name} uses the app they get a push in a few minutes; if not, tap Send schedule on the Schedule to tell them.`)
      if (g.crewChanged && g.oldCrew) warnings.push(`${g.oldCrew} is taken off this work and its calendar invite (no email goes out), and their crew photo link stops working.`)
      if (g.crewChanged || !g.trade.crew_link_token) warnings.push(`A new crew photo link is made for ${g.crew.name}.`)
      warnings.push('The job\'s install date and status follow its crew schedule (a sold job moves to Scheduled).')
      // The owner's papers setting would refuse it at Approve: say so now instead.
      const stopped = await papersStop(ctx.admin, ctx.orgId, { workOrderId: a.work_order_id, subId: g.crew.id, scheduledDate: g.day, installDays: g.length })
      if (stopped) throw new ToolError('bad_input', stopped.error, 'papers_out_of_date')
      const papers = papersNote(g.crew.name, await crewPapers(ctx.admin, ctx.orgId, g.crew.id), lastWorkDay(g.day, g.length))
      if (papers) warnings.unshift(`${papers}.`)
      if (g.dayChanged && g.trade.scheduled_date) {
        warnings.push('The move is kept in the job\'s change history.')
        // A change put straight back is an Undo: it takes the roll off again instead of adding one.
        if ((await moveCountsAsRoll(ctx.admin, ctx.orgId, g.trade.scheduled_date, g.day)) && !(await justMoved(ctx.admin, ctx.orgId, g.trade.id, g.day, g.trade.scheduled_date))) warnings.push('This move counts as a roll: the job shows “Rolled” one more time.')
      }
      warnings.push(`${NO_CUSTOMER_MESSAGE} If the customer uses the customer portal, it shows the new date.`)
      return {
        title: 'Schedule a crew for a job',
        lines: [
          { label: 'Job', value: [g.job.job_number, g.job.address_text].filter(Boolean).join(' — ') || 'Job' },
          { label: 'Work', value: g.label },
          { label: 'Now', value: (g.trade.scheduled_date ? `${dayWords(g.trade.scheduled_date)} · ${lengthWords(parseInstallDays(g.trade.install_days) ?? 1)} · ${(g.crewChanged ? g.oldCrew : g.crew.name) ?? 'No crew'}` : 'Not scheduled') + (g.trade.status && g.trade.status !== 'scheduled' ? ` (status: ${String(g.trade.status).replace(/_/g, ' ')})` : '') },
          { label: 'Day', value: dayWords(g.day) },
          { label: 'Length', value: lengthWords(g.length) + (g.startTime ? `, starting ${formatWallClock12h(g.startTime)}` : '') },
          { label: 'Crew', value: g.crew.name },
        ],
        links: [link('Open the job', `/ops/jobs/${g.job.id}`)],
        recordIds: [g.job.id, g.trade.id, g.crew.id],
        warnings,
      }
    },
    async apply(ctx, a) {
      const g = await jobCrewGate(ctx, a)
      const res = await assignInstallTradeAsStaff(
        ctx.admin,
        { userId: ctx.userId, profile: ctx.profile as never },
        { workOrderId: g.trade.id, subId: g.crew.id, scheduledDate: a.date ?? null, installDays: a.length_days ?? null, scheduledTimeStart: a.start_time ?? null }
      )
      if (res.status !== 200) throw new ToolError(res.status === 404 ? 'not_found' : res.status === 403 ? 'denied' : 'bad_input', String(res.body.error ?? 'Could not schedule the crew'), `assign_${res.status}`)
      const cal = res.body.calendar
      // 'pending' = the crew's calendar is batched (lib/schedule-calendar-batch.ts) and updates after the company's quiet delay.
      const calWords = cal === 'pending' ? 'their calendar will update in a moment' : cal === 'synced' || cal === 'none' ? 'nobody was emailed' : 'the calendar was not updated — check the job'
      return { summary: `${g.label} scheduled with ${g.crew.name} on ${dayWords(g.day)}; ${calWords}.`, links: [link('Open the job', `/ops/jobs/${g.job.id}`)], recordIds: [g.job.id, g.trade.id, g.crew.id] }
    },
  },
})

/* ---- assign_visit_crew → applyVisitAction 'assign' --------------------------------------------------------------------- */

const visitCrewSchema = z.object({ visit_id: z.string().regex(ID), crew_id: z.string().regex(ID) }).strict()
type VisitCrewArgs = z.infer<typeof visitCrewSchema>

/** The Visits board's door (POST /api/ops/visits/[id]): service plans on + visit editing, the visit in the person's categories. */
async function visitCrewGate(ctx: ToolContext, a: VisitCrewArgs) {
  await refuseFieldRole(ctx)
  const access = await resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)
  if (!access.feature || !access.edit) throw new ToolError('denied', REFUSED, 'no_permission')
  const page = await loadVisitsPage(ctx.admin, ctx.orgId, { from: '2000-01-01', to: '2100-01-01', ids: [a.visit_id], accessNotes: false, limit: 1, scope: recordScopeOf(ctx.profile) })
  const visit = page.visits[0]
  if (!visit) throw new ToolError('not_found')
  if (visit.status !== 'scheduled') throw new ToolError('bad_input', 'Only a scheduled visit can change crew.', 'not_scheduled')
  if (visit.userId) throw new ToolError('bad_input', 'This visit is a person\'s (a follow-up step), not a crew\'s. Change it in the CRM.', 'person_visit')
  if (visit.scheduledDate < (await companyToday(ctx))) throw new ToolError('bad_input', 'This visit sits on a past day. Move it to today or later first.', 'in_past')
  const crew = await activeCrew(ctx, a.crew_id)
  if (visit.subId === crew.id) throw new ToolError('bad_input', 'That crew already has this visit.', 'same_crew')
  return { visit, crew }
}

export const assignVisitCrew = writeTool({
  name: 'assign_visit_crew',
  title: 'Change the crew on a visit',
  description: 'Gives one scheduled service visit (from list_visits) to another crew. The day stays. Same as the crew picker on the Visits board.',
  inputSchema: {
    type: 'object',
    properties: { visit_id: { type: 'string', description: 'Visit id from list_visits' }, crew_id: { type: 'string', description: 'Crew id from list_crews' } },
    required: ['visit_id', 'crew_id'],
    additionalProperties: false,
  },
  schema: visitCrewSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const { visit: v, crew } = await visitCrewGate(ctx, a)
      return {
        title: 'Change the crew on a visit',
        lines: [
          { label: 'Visit', value: `${v.workOrderNumber ?? 'Visit'} — ${v.planName}` },
          { label: 'Customer', value: v.customerName ?? 'Unknown' },
          ...(v.address ? [{ label: 'Address', value: v.address }] : []),
          { label: 'Day', value: dayWords(v.scheduledDate) },
          { label: 'From', value: v.subName ?? 'No crew' },
          { label: 'To', value: crew.name },
        ],
        links: v.customerId ? [link('Open the customer', `/c/${v.customerId}`)] : [],
        recordIds: [v.id, crew.id],
        warnings: [
          `It moves to ${crew.name}'s day list and crew phone page${v.subName ? ` and leaves ${v.subName}'s` : ''}; its stop number resets. No crew is emailed or texted.`,
          NO_CUSTOMER_MESSAGE,
        ],
      }
    },
    async apply(ctx, a) {
      const { visit: v, crew } = await visitCrewGate(ctx, a)
      const res = await applyVisitAction(ctx.admin, ctx.orgId, v.id, { action: 'assign', subId: crew.id }, { userId: ctx.userId, subId: null })
      if (!res.ok) throw new ToolError(res.status === 404 ? 'not_found' : 'bad_input', res.error, 'assign_refused')
      return { summary: `Visit given to ${crew.name}.`, links: v.customerId ? [link('Open the customer', `/c/${v.customerId}`)] : [], recordIds: [v.id, crew.id] }
    },
  },
})

/* ---- set_visit_time → applyVisitAction 'time' ------------------------------------------------------------------------- */

const visitTimeSchema = z
  .object({ visit_id: z.string().regex(ID), arrive_start: z.string().regex(HM).nullable().optional(), arrive_end: z.string().regex(HM).nullable().optional(), emergency: z.boolean().optional() })
  .strict()
type VisitTimeArgs = z.infer<typeof visitTimeSchema>

/** The Visits board's door (POST /api/ops/visits/[id]): service plans on + visit editing, the visit in the person's categories. */
async function visitTimeGate(ctx: ToolContext, a: VisitTimeArgs) {
  await refuseFieldRole(ctx)
  const access = await resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)
  if (!access.feature || !access.edit) throw new ToolError('denied', REFUSED, 'no_permission')
  const page = await loadVisitsPage(ctx.admin, ctx.orgId, { from: '2000-01-01', to: '2100-01-01', ids: [a.visit_id], accessNotes: false, limit: 1, scope: recordScopeOf(ctx.profile) })
  const visit = page.visits[0]
  if (!visit) throw new ToolError('not_found')
  if (visit.status !== 'scheduled') throw new ToolError('bad_input', 'Only a scheduled visit can change its arrival time.', 'not_scheduled')
  const before = { arriveStart: visit.arriveStart, arriveEnd: visit.arriveEnd, emergency: visit.emergency }
  // Left out = keep what the visit has; null = clear the window.
  const raw = { start: a.arrive_start === undefined ? before.arriveStart ?? undefined : a.arrive_start ?? undefined, end: a.arrive_end === undefined ? before.arriveEnd ?? undefined : a.arrive_end ?? undefined, emergency: a.emergency ?? before.emergency }
  const time = await timeFor(ctx, raw, visit.scheduledDate, before)
  return { visit, before, time, today: await companyToday(ctx) }
}

export const setVisitTime = writeTool({
  name: 'set_visit_time',
  title: 'Set a visit\'s arrival time or Emergency',
  description: 'Sets (or clears) the arrival window of one scheduled service visit (from list_visits) on the company clock, and/or marks it Emergency. An end earlier than the start is overnight (ends the next day). Same as "Arrival time" on the Visits board. A later move of the visit to another day clears the window.',
  inputSchema: {
    type: 'object',
    properties: {
      visit_id: { type: 'string', description: 'Visit id from list_visits' },
      arrive_start: { type: ['string', 'null'], description: 'HH:MM, or null to clear the window (left out = keep)' },
      arrive_end: { type: ['string', 'null'], description: 'HH:MM, or null to clear the window (left out = keep)' },
      emergency: { type: 'boolean', description: 'Mark or unmark Emergency (left out = keep)' },
    },
    required: ['visit_id'],
    additionalProperties: false,
  },
  schema: visitTimeSchema,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const { visit: v, before, time, today } = await visitTimeGate(ctx, a)
      const warnings = [time.arriveStart ? 'The customer\'s visit reminder and "on the way" message say this window when the company has them on.' : NO_CUSTOMER_MESSAGE]
      if (time.emergency && !before.emergency && v.subId && v.scheduledDate === today) warnings.push(`${v.subName ?? 'The crew'}'s crew lead gets an Emergency alert on their phone.`)
      return {
        title: 'Set a visit\'s arrival time',
        lines: [
          { label: 'Visit', value: `${v.workOrderNumber ?? 'Visit'} — ${v.planName}` },
          { label: 'Customer', value: v.customerName ?? 'Unknown' },
          { label: 'Day', value: dayWords(v.scheduledDate) },
          { label: 'From', value: visitTimeHistoryText(before) },
          { label: 'To', value: visitTimeHistoryText(time) },
        ],
        links: v.customerId ? [link('Open the customer', `/c/${v.customerId}`)] : [],
        recordIds: [v.id],
        warnings,
      }
    },
    async apply(ctx, a) {
      const { visit: v, time } = await visitTimeGate(ctx, a)
      const res = await applyVisitAction(ctx.admin, ctx.orgId, v.id, { action: 'time', ...time }, { userId: ctx.userId, subId: null })
      if (!res.ok) throw new ToolError(res.status === 404 ? 'not_found' : 'bad_input', res.error, 'time_refused')
      return { summary: `Arrival set: ${visitTimeHistoryText(time)}.`, links: v.customerId ? [link('Open the customer', `/c/${v.customerId}`)] : [], recordIds: [v.id] }
    },
  },
})

export const SCHEDULE_WRITE_TOOLS: readonly McpTool[] = [bookOneOffVisit, scheduleJobCrew, assignVisitCrew, setVisitTime] as unknown as readonly McpTool[]
