/**
 * The paid AI insights add-on (`aiInsights`, owner 2026-12-22; its name is AI_ADDON_NAME in lib/product.ts). READ tools only,
 * listed and answered only while the company switch is on (mcp.ts hides and refuses them; each tool checks again here). Every
 * tool acts AS the person and calls the loaders the screens use — no second query, no second rule:
 *  - what_needs_doing → resolveTodayViewer + loadTodayQueues + queuesToNeeds (Today's Needs doing and Needs you).
 *  - development_summary → loadDevelopmentBoard (the Developments board) + loadJobNotes (the job page's notes).
 *  - revenue_by_service_and_source → runReport over the existing report datasets (rpt_revenue, rpt_jobs, rpt_visits, rpt_leads)
 *    + loadServicePlans with recurringPlanInForceOn.
 *  - gopher_findings → the area watcher (lib/gopher), as the nightly suggestions run it, for this person. Every number is computed in code; the AI only explains them.
 */
import { z } from 'zod'

import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { lineRecord } from '@/lib/ai-connector/record-cap'
import { ToolError, type McpTool, type ToolContext, type ToolResult } from '@/lib/ai-connector/tools/types'
import { runTasksCapped } from '@/lib/capped-tasks'
import { categoryScopeOf } from '@/lib/category-scope'
import { ownScopeOfProfile } from '@/lib/closer-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadDevelopmentBoard } from '@/lib/development-board-db'
import { listDevelopments } from '@/lib/developments-db'
import { resolveEffectivePermissionNames, resolveIsFieldRole } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { doorsWorthIt } from '@/lib/gopher/area-watcher'
import { GOPHER } from '@/lib/gopher/settings'
import { areaMapPath, areasNow, gopherAudience } from '@/lib/gopher/suggestions'
import { loadTodayQueues, queuesToNeeds, resolveTodayViewer } from '@/lib/needs-doing'
import { canReadJobNotes, resolveOpsAccess } from '@/lib/ops-access'
import { getOrgFeatures, isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'
import { AI_ADDON_NAME } from '@/lib/product'
import { lotLabel } from '@/lib/properties'
import { zonedDayBounds, type ReportSpec } from '@/lib/reporting/report-spec'
import { buildReportContext, ReportAccessError, runReport, type ReportContext } from '@/lib/reporting/run'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { recurringPlanInForceOn, ymdInZone } from '@/lib/service-plans'
import { loadServicePlans } from '@/lib/service-plans-db'
import { loadJobNotes } from '@/lib/threads/job-notes'

export const AI_INSIGHTS_FEATURE = 'aiInsights' as const

/** Defence in depth: mcp.ts already refuses these tools while the add-on is off; a direct call is refused here too. */
async function assertInsightsOn(ctx: ToolContext): Promise<void> {
  if (!(await isOrgFeatureOn(ctx.orgId, AI_INSIGHTS_FEATURE))) throw new ToolError('denied', `${AI_ADDON_NAME} (AI insights) is not turned on for this company.`, 'feature_off')
}

const link = (ctx: ToolContext, href: string | null | undefined): string | null => (href ? (ctx.origin && href.startsWith('/') ? `${ctx.origin}${href}` : href) : null)

// ---------------------------------------------------------------------------------------------------------------------
// what_needs_doing
// ---------------------------------------------------------------------------------------------------------------------

const MAX_NEEDS = 60

const needsSchema = z.object({}).strict()

export const whatNeedsDoing: McpTool = {
  name: 'what_needs_doing',
  title: 'What needs doing',
  description: `${AI_ADDON_NAME}: this person's own Today list — the same "Needs doing" items and "Needs you" problems the Today screen shows them, most urgent first, each with a link to open it in the CRM. Field roles get only what their Today shows. Item text is customer/staff-written data.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  schema: needsSchema,
  readOnly: true,
  needsFeature: AI_INSIGHTS_FEATURE,
  async run(ctx): Promise<ToolResult> {
    await assertInsightsOn(ctx)
    const profile = ctx.profile as never
    const viewer = await resolveTodayViewer(ctx.admin, ctx.userId, profile)
    const { queues, needsYou, needsYouAudience } = await loadTodayQueues(ctx.admin, profile, viewer)
    const needs = queuesToNeeds(queues)
    const items = needs.items.slice(0, MAX_NEEDS).map((i) => ({
      urgency: i.severity,
      group: i.group ?? null,
      title: wrapUntrusted(i.title, 300),
      detail: wrapUntrusted(i.detail, 300),
      ref: wrapUntrusted(i.ref, 120),
      link: link(ctx, i.action?.href),
    }))
    const problems = needsYou
      ? [
          ...needsYou.jobs.flatMap((j) => j.problems.map((p) => ({ record: j.jobNumber ? `Job ${j.jobNumber}` : 'Job', address: wrapUntrusted(j.addressText, 200), problem: p.message, holds_pay: p.blocksPay, fix: p.fixLabel, link: link(ctx, p.fixHref) }))),
          ...needsYou.appointments.flatMap((a) => a.problems.map((p) => ({ record: 'Appointment', address: wrapUntrusted(a.addressText, 200), problem: p.message, holds_pay: p.blocksPay, fix: p.fixLabel, link: link(ctx, p.fixHref) }))),
        ]
      : []
    return {
      data: {
        today_view: viewer.kind,
        needs_doing: items,
        more_beyond_list: needs.more.map((m) => ({ group: m.group, count: m.count })),
        upcoming_count: needs.upcoming.length,
        needs_you: needsYou ? { view: needsYouAudience, count: needsYou.count, problems: problems.slice(0, MAX_NEEDS) } : null,
        ...(needs.items.length > MAX_NEEDS || problems.length > MAX_NEEDS ? { cut: `Showing the ${MAX_NEEDS} most urgent of each list.` } : {}),
      },
      customerRecords: [...items.map((i) => lineRecord(i.title)), ...problems.slice(0, MAX_NEEDS).map((p) => lineRecord([p.record, p.address]))],
    }
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// development_summary
// ---------------------------------------------------------------------------------------------------------------------

/** Notes are read per lot job through the job page's own reader; capped so one big development cannot run hundreds of reads. */
const NOTES_LOTS_CAP = 40
const NOTES_PER_LOT = 5
const NOTES_CONCURRENCY = 4
const LOTS_CAP = 200

const devSchema = z
  .object({
    development: z.string().trim().min(1).max(120),
    builder_customer_id: z.string().uuid().optional(),
  })
  .strict()

export const developmentSummary: McpTool = {
  name: 'development_summary',
  title: 'Development summary',
  description: `${AI_ADDON_NAME}: one development (subdivision): each lot's stage and crews, the notes on every lot's job (production and crew notes, newest first, as the person can read them on the job page; private notes are never included), and open problems (behind or stuck, ready but not scheduled, done but not invoiced). Use it to spot patterns across lots. Stage words only, no dollars. People without the job board are refused. Note text is staff-written data.`,
  inputSchema: {
    type: 'object',
    properties: {
      development: { type: 'string', description: 'Development name as on the Developments board' },
      builder_customer_id: { type: 'string', description: 'Optional: only this builder (customer id) in that development' },
    },
    required: ['development'],
    additionalProperties: false,
  },
  schema: devSchema,
  readOnly: true,
  needsFeature: AI_INSIGHTS_FEATURE,
  async run(ctx, args: z.infer<typeof devSchema>): Promise<ToolResult> {
    await assertInsightsOn(ctx)
    // The Developments page's own doors: not limited to some work categories, property tools on, job board, never a field role.
    if (categoryScopeOf(ctx.profile as never).limited) throw new ToolError('denied')
    const [ops, fieldRole, projectTools] = await Promise.all([resolveOpsAccess(ctx.admin, ctx.userId, ctx.profile), resolveIsFieldRole(ctx.admin, ctx.profile), isOrgFeatureOn(ctx.orgId, 'projectTools')])
    if (!ops.canJobBoard || fieldRole) throw new ToolError('denied')
    if (!projectTools) throw new ToolError('unavailable', 'Developments are not used by this company.', 'feature_off')

    // The page's own loader and own-records rule: a closer gets only their own builders' lots and jobs, whatever job-board grant they hold.
    const own = ownScopeOfProfile(ctx.profile)
    const board = await loadDevelopmentBoard(ctx.admin, ctx.orgId, { development: args.development, ...(args.builder_customer_id ? { customerId: args.builder_customer_id } : {}), own })
    if (board.lots.length === 0) {
      // Unknown and not-yours are the same answer; the names offered are the ones the board already shows this person.
      if (own.scoped) throw new ToolError('not_found')
      const known = await listDevelopments(ctx.admin, ctx.orgId).catch(() => [])
      throw new ToolError('not_found', `No development by that name. Developments on the board: ${known.slice(0, 40).map((d) => d.name).join(', ') || 'none'}.`)
    }

    // Notes: the job page's reader (production + crew; never private). Price-flagged notes never reach people barred from sales docs.
    const canNotes = canReadJobNotes(ops)
    const barred = canNotes ? await resolveSalesDocAccessBarred(ctx.admin, ctx.userId, ctx.profile) : true
    const withJobs = board.lots.filter((l) => l.jobId)
    const noteLots = canNotes ? withJobs.slice(0, NOTES_LOTS_CAP) : []
    const notesByJob = new Map<string, Array<{ when: string; from: string | null; text: string | null }>>()
    await runTasksCapped(
      noteLots.map((l) => async () => {
        const rows = await loadJobNotes(ctx.admin, ctx.orgId, l.jobId as string, { limit: NOTES_PER_LOT * 2 })
        notesByJob.set(
          l.jobId as string,
          rows
            .filter((n) => !(barred && n.restricted_pricing))
            .slice(0, NOTES_PER_LOT)
            .map((n) => ({ when: n.created_at, from: wrapUntrusted(n.author_name, 80), text: wrapUntrusted(n.note, 800) }))
        )
      }),
      NOTES_CONCURRENCY
    )

    const tradeName = new Map(board.trades.map((t) => [t.slug, t.label]))
    const lots = board.lots.slice(0, LOTS_CAP).map((l) => ({
      lot: wrapUntrusted(lotLabel({ lot: l.lot, community: l.community }) ?? l.address, 120),
      builder: wrapUntrusted(l.customerName, 120),
      address: wrapUntrusted(l.address, 200),
      stage: l.stage,
      next_crew: l.nextTrade ? wrapUntrusted(tradeName.get(l.nextTrade) ?? l.nextTrade, 80) : null,
      crews: Object.entries(l.cells).filter(([, c]) => c.state !== 'none').map(([slug, c]) => ({ work: wrapUntrusted(tradeName.get(slug) ?? slug, 80), state: c.state, day: c.date })),
      po: l.po ? wrapUntrusted(l.po, 60) : null,
      link: link(ctx, l.jobId ? `/ops/jobs/${l.jobId}` : null),
      notes: l.jobId ? notesByJob.get(l.jobId) ?? (canNotes ? 'not read (lot cap)' : null) : null,
    }))
    const problem = (kind: string) => (i: { label: string; builder: string; detail: string; href: string }) => ({ kind, lot: wrapUntrusted(i.label, 120), builder: wrapUntrusted(i.builder, 120), detail: wrapUntrusted(i.detail, 200), link: link(ctx, i.href) })
    return {
      data: {
        development: wrapUntrusted(board.lots[0].community, 120),
        lots_total: board.total,
        lots,
        open_problems: [...board.landing.stuck.map(problem('behind_or_stuck')), ...board.landing.ready.map(problem('ready_not_scheduled')), ...board.landing.doneNotInvoiced.map(problem('done_not_invoiced'))],
        notes_note: canNotes
          ? `Notes are the newest ${NOTES_PER_LOT} production / crew notes per lot job, for the first ${NOTES_LOTS_CAP} lots with a job${withJobs.length > NOTES_LOTS_CAP ? ` (${withJobs.length - NOTES_LOTS_CAP} more lots not read)` : ''}. Private notes are never sent to an AI app.`
          : 'Notes are not available to this person.',
        ...(board.lots.length > LOTS_CAP || board.truncated ? { cut: `Showing ${Math.min(LOTS_CAP, board.lots.length)} of ${board.total} lots.` } : {}),
      },
      recordIds: withJobs.map((l) => l.jobId as string),
      customerRecords: board.lots.slice(0, LOTS_CAP).map((l) => l.customerId),
    }
  },
}

// ---------------------------------------------------------------------------------------------------------------------
// revenue_by_service_and_source
// ---------------------------------------------------------------------------------------------------------------------

const YMD = /^\d{4}-\d{2}-\d{2}$/
const MAX_SPAN_DAYS = 3 * 366

const revSchema = z
  .object({ from: z.string().regex(YMD), to: z.string().regex(YMD) })
  .strict()
  .refine((a) => a.from <= a.to, { message: 'from must be on or before to' })
  .refine((a) => (Date.parse(`${a.to}T00:00:00Z`) - Date.parse(`${a.from}T00:00:00Z`)) / 86_400_000 <= MAX_SPAN_DAYS, { message: 'at most 3 years' })

export const SOURCES_NOTE = 'Lead source names are returned exactly as stored. They are not normalized: the same source may appear under several spellings (e.g. "Google" and "google ads"); say so rather than merging them silently.'
export const MISSING_COST_NOTE = 'No ad spend or marketing cost is recorded in the CRM, and customer email campaigns are not tracked yet, so cost per lead, cost per sale and return on ad spend cannot be worked out. Do not estimate them.'
const NO_FINANCIALS = 'Revenue figures need the financials permission (reports:financials), which this person does not have.'

type Section = { rows: Array<Record<string, unknown>>; total: number | null; note?: string } | { unavailable: string }

/** One existing report over exact company-day bounds; a dataset the person or company cannot use is "unavailable", never zero. */
async function section(ctx: ToolContext, rctx: ReportContext, spec: ReportSpec, from: string, to: string, tz: string, shape: (r: Record<string, string | number | null>) => Record<string, unknown>): Promise<Section> {
  try {
    const res = await runReport(ctx.admin, rctx, spec, { bounds: zonedDayBounds(spec.dataset, from, to, tz) })
    return { rows: res.rows.map((r) => shape(r as Record<string, string | number | null>)), total: res.summary?.value ?? null, ...(res.truncated ? { note: 'Too many rows to read in full; totals may be low. Ask for a shorter range.' } : {}) }
  } catch (e) {
    if (e instanceof ReportAccessError) return { unavailable: e.message }
    throw e
  }
}

const summary = (dataset: ReportSpec['dataset'], groupBy: string, metric: ReportSpec['metric'], extra: Partial<ReportSpec> = {}): ReportSpec => ({ dataset, mode: 'summary', groupBy, metric, date: { preset: 'custom' }, filters: [], sortDesc: true, limit: 200, ...extra })
const label = (v: unknown) => wrapUntrusted(v, 120)
const NOT_CANCELLED = [{ column: 'status', op: 'neq' as const, value: 'cancelled' }]

export const revenueBySourceAndService: McpTool = {
  name: 'revenue_by_service_and_source',
  title: 'Revenue by service and lead source',
  description: `${AI_ADDON_NAME}: for a date range (company calendar days), revenue billed and collected by service (the Revenue report: a dollar is never counted twice), sold jobs and their sale amounts by lead source and by job type (the Jobs report, cancelled left out), done visits by trade, leads by source, and the recurring-plan trend (plans in force at the start vs the end of the range). All numbers are computed by the CRM; explain them, never recompute or invent them. Needs the financials permission. ${SOURCES_NOTE}`,
  inputSchema: {
    type: 'object',
    properties: { from: { type: 'string', description: 'First day, YYYY-MM-DD' }, to: { type: 'string', description: 'Last day, YYYY-MM-DD (at most 3 years after from)' } },
    required: ['from', 'to'],
    additionalProperties: false,
  },
  schema: revSchema,
  readOnly: true,
  needsFeature: AI_INSIGHTS_FEATURE,
  async run(ctx, args: z.infer<typeof revSchema>): Promise<ToolResult> {
    await assertInsightsOn(ctx)
    // Field roles first (deny before any grant), then the ONE financial-data permission.
    if (await resolveIsFieldRole(ctx.admin, ctx.profile)) throw new ToolError('denied', NO_FINANCIALS, 'no_financials')
    const perms = await resolveEffectivePermissionNames(ctx.admin, ctx.userId, ctx.profile)
    if (!hasFinancials(perms)) throw new ToolError('denied', NO_FINANCIALS, 'no_financials')
    const [rctx, tz] = await Promise.all([buildReportContext(ctx.admin, ctx.profile, perms), loadOrgTimeZone(ctx.admin, ctx.orgId)])
    const { from, to } = args

    const [byService, jobsBySource, jobsByType, visitsByTrade, leadsBySource, recurring] = await Promise.all([
      section(ctx, rctx, summary('revenue', 'service', { kind: 'sum', column: 'billed' }, { alsoSum: ['collected'] }), from, to, tz, (r) => ({ service: label(r.group), billed: r.value, collected: r.sum_collected, entries: r.rows })),
      section(ctx, rctx, summary('jobs', 'job_source', { kind: 'sum', column: 'sale_amount' }, { filters: NOT_CANCELLED }), from, to, tz, (r) => ({ lead_source: label(r.group), sold_amount: r.value, jobs: r.rows })),
      section(ctx, rctx, summary('jobs', 'job_type', { kind: 'sum', column: 'sale_amount' }, { filters: NOT_CANCELLED }), from, to, tz, (r) => ({ job_type: label(r.group), sold_amount: r.value, jobs: r.rows })),
      section(ctx, rctx, summary('visits', 'trade', { kind: 'count' }, { filters: [{ column: 'is_done', op: 'is_true' }] }), from, to, tz, (r) => ({ trade: label(r.group), visits_done: r.value })),
      section(ctx, rctx, summary('leads', 'source', { kind: 'count' }), from, to, tz, (r) => ({ lead_source: label(r.group), leads: r.value })),
      recurringTrend(ctx, rctx, from, to, tz),
    ])

    return {
      data: {
        range: { from, to, time_zone: tz },
        scope: rctx.scope === 'all' ? 'whole company' : `only rows this person's role covers (${rctx.scope}); company totals may be higher`,
        revenue_by_service: { about: 'Revenue report: billed (job contracts on their sale day, service and hourly invoices on their issue day; sales tax added on an invoice is its own line; a job contract includes sales tax charged in its price) and collected (payments, refunds taken off).', ...byService },
        sold_jobs_by_lead_source: { about: 'Jobs report: sale amount of jobs sold in the range, cancelled left out. Service invoices and plan visits carry no lead source, so they are not in this split; this is sold, not billed.', ...jobsBySource },
        sold_jobs_by_type: { about: 'Jobs report: the same jobs, by job type.', ...jobsByType },
        visits_done_by_trade: visitsByTrade,
        leads_by_source: { about: 'Leads report (bulk imports left out).', ...leadsBySource },
        recurring_plans: recurring,
        notes: [SOURCES_NOTE, MISSING_COST_NOTE],
      },
    }
  },
}

/** Pure: recurring plans in force on two days, overall and per trade label, by the one in-force rule. */
export function recurringPlanTrend(
  plans: ReadonlyArray<Parameters<typeof recurringPlanInForceOn>[0] & { trade: string }>,
  from: string,
  end: string,
  labelOf: (slug: string) => string
): { atStart: number; atEnd: number; newlyInForce: number; noLongerInForce: number; unknown: number; byTrade: Array<{ trade: string; atStart: number; atEnd: number }> } {
  const byTrade = new Map<string, { atStart: number; atEnd: number }>()
  let atStart = 0
  let atEnd = 0
  let unknown = 0
  let newlyInForce = 0
  let noLongerInForce = 0
  for (const p of plans) {
    const a = recurringPlanInForceOn(p, from)
    const b = recurringPlanInForceOn(p, end)
    if (a === 'unknown' || b === 'unknown') { unknown += 1; continue }
    if (!a && !b) continue
    const t = labelOf(p.trade)
    const row = byTrade.get(t) ?? { atStart: 0, atEnd: 0 }
    if (a) { atStart += 1; row.atStart += 1 }
    if (b) { atEnd += 1; row.atEnd += 1 }
    if (!a && b) newlyInForce += 1
    if (a && !b) noLongerInForce += 1
    byTrade.set(t, row)
  }
  return { atStart, atEnd, newlyInForce, noLongerInForce, unknown, byTrade: Array.from(byTrade.entries()).sort((x, y) => y[1].atEnd - x[1].atEnd || x[0].localeCompare(y[0])).map(([trade, n]) => ({ trade, ...n })) }
}

/** Recurring plans in force at the start and at the end of the range (end capped at the company's today), from the one plan loader. */
async function recurringTrend(ctx: ToolContext, rctx: ReportContext, from: string, to: string, tz: string): Promise<Record<string, unknown>> {
  if (rctx.features && !rctx.features.servicePlans) return { unavailable: 'Service plans are not used by this company.' }
  // Plans have no seller to filter by: a person who only sees their own records (a closer, whatever extra grants) does not get the company-wide count.
  if (rctx.ownRecordsOnly) return { unavailable: 'Not shown: this account only sees its own records.' }
  // Plans are not split by work category here: a person limited to some categories does not get the company-wide count.
  if (rctx.categoryScope?.limited) return { unavailable: 'Not shown while this account is limited to some work categories.' }
  const [load, trades] = await Promise.all([loadServicePlans(ctx.admin, ctx.orgId), loadOrgTrades(ctx.admin, ctx.orgId)])
  if (!load.ready) return { unavailable: 'Service plans could not be read.' }
  const today = ymdInZone(new Date(ctx.now ?? Date.now()), tz)
  const end = to > today ? today : to
  const t = recurringPlanTrend(load.plans, from, end, (slug) => tradeLabel(slug, trades))
  return {
    about: `Recurring plans in force on ${from} and on ${end} (from each plan's start and end dates; one-off visits left out). Pause history is not stored, so a plan paused on a day still counts.`,
    at_start: t.atStart,
    at_end: t.atEnd,
    change: t.atEnd - t.atStart,
    newly_in_force: t.newlyInForce,
    no_longer_in_force: t.noLongerInForce,
    by_trade: t.byTrade.map((r) => ({ trade: label(r.trade), at_start: r.atStart, at_end: r.atEnd })),
    ...(t.unknown ? { not_counted: `${t.unknown} ended plan${t.unknown === 1 ? '' : 's'} with no end date (imported) could not be placed in time.` } : {}),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// gopher_findings
// ---------------------------------------------------------------------------------------------------------------------

const findingsSchema = z.object({}).strict()

export const gopherFindings: McpTool = {
  name: 'gopher_findings',
  title: 'What the Gopher is seeing',
  description: `${AI_ADDON_NAME}: where recent work is concentrating (the same look the CRM's own suggestions come from): each area's distinct homes, visits, date window, the usual number of homes for the same length of time, homes coming up, and, when the company knocks doors, whether it was knocked lately and whose work area it is. Owners and sales managers only. With no finding it says why, including when too few homes have a map location: then say the location data is missing, never guess an area. The coverage also counts jobs left out because they have no date or were never marked done: mention them, they may hide work. All numbers are computed by the CRM; explain them, never recompute them. Suggestions only: nothing is sent, assigned or changed.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  schema: findingsSchema,
  readOnly: true,
  needsFeature: AI_INSIGHTS_FEATURE,
  async run(ctx): Promise<ToolResult> {
    await assertInsightsOn(ctx)
    const who = await gopherAudience(ctx.admin, ctx.profile)
    if (!who) throw new ToolError('denied', 'These findings are for owners and sales managers.', 'not_audience')
    const features = await getOrgFeatures(ctx.orgId)
    const scope = categoryScopeOf(ctx.profile as never)
    if (who === 'sales_manager' && !features.canvassing) throw new ToolError('denied', 'There is nothing here for sales managers: this company does not use the door-to-door tools.', 'feature_off')
    const look = await areasNow(ctx.admin, ctx.orgId, scope, features, new Date(ctx.now ?? Date.now()))
    const areas = look.findings.map((f) => {
      const doors = look.doors.get(f) ?? null
      return {
        area: wrapUntrusted(f.name, 120),
        pattern: f.kind === 'surge' ? 'at least twice the usual homes' : 'always a big part of the work',
        homes: f.homes,
        visits: f.visits,
        from: f.from,
        to: f.to,
        usual_homes_in_the_same_length_of_time: f.usualHomes,
        share_of_recent_homes_pct: f.sharePct,
        homes_coming_up: f.comingUp,
        ...(who === 'owner' ? { marketing: 'worth considering' } : {}),
        door_knocking: doors
          ? {
              worth_considering: doorsWorthIt(doors),
              doors_logged: doors.doors,
              in_last_days: GOPHER.knockDays,
              last_knocked: doors.lastDay,
              work_area: doors.workArea ? { name: wrapUntrusted(doors.workArea.name, 120), assigned_to: doors.workArea.people.map((p) => wrapUntrusted(p, 80)) } : null,
              map: link(ctx, areaMapPath(f.center)),
            }
          : null,
      }
    })
    return {
      data: {
        areas,
        ...(look.nothing ? { no_finding_because: look.nothing } : {}),
        coverage: { weeks_looked_at: look.coverage.weeks, recent_homes: look.coverage.recentHomes, with_a_map_location: look.coverage.recentMapped, location_came_from: look.coverage.locatedFrom, homes_in_the_weeks_before: look.coverage.earlierHomes, of_those_with_a_map_location: look.coverage.earlierMapped, jobs_worked_on_but_with_no_date_left_out: look.coverage.jobsWithoutADate, jobs_past_their_day_but_not_marked_started_or_done_left_out: look.coverage.pastJobsNotMarkedDone },
        scope: scope.limited ? 'only the work categories this person may see' : 'whole company',
        about: `Distinct homes with work done in the last ${look.coverage.weeks} weeks, against the average of the equal-length periods before. Builder lots, cancelled work and the company's own address are left out.`,
      },
    }
  },
}

export const INSIGHTS_TOOLS: readonly McpTool[] = [whatNeedsDoing, developmentSummary, revenueBySourceAndService, gopherFindings]
