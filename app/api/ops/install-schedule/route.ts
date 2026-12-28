import { companyHolidays } from '@/lib/company-holidays'
import { crewSendEmail } from '@/lib/email-address'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { filterJobsForPerson } from '@/lib/closer-scope'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveOpsAccess } from '@/lib/ops-access'
import { parseScheduleWindow } from '@/lib/schedule-window'
import { addDaysToDateOnly } from '@/lib/install-calendar'
import { calendarDaySpan, installDaysOrDefault, parseInstallDays } from '@/lib/job-trades'
import { loadOrgTrades, primaryTradeForJobType, sortTrades, tradeOptions, type Trade } from '@/lib/org-trades'
import { ensureJobTrades } from '@/lib/job-trades-db'
import { enrichJobsWithDevelopment } from '@/lib/lot-jobs-queue'
import { lotLabel } from '@/lib/properties'
import { loadAccessNotes } from '@/lib/properties-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadWorkOrderRollCounts } from '@/lib/work-order-moves-db'
import { canRollTrade } from '@/lib/work-order-rolls'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { chunks } from '@/lib/id-chunks'
import { mapLimit } from '@/lib/map-limit'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { ymdInZone } from '@/lib/service-plans'
import {
  enrichOpsJobsWithMeasureSoldSquaresFallback,
  enrichOpsJobsWithSoldSquares,
} from '@/lib/ops-board-sold-squares'

/** Job columns the board needs, plus what `enrichOpsJobsWith*SoldSquares` require to resolve squares. */
const BOARD_JOB_COLUMNS = `
  id,
  job_number,
  status,
  job_type,
  address_text,
  sale_date,
  created_at,
  cancelled_at,
  project_id,
  accepted_proposal_id,
  linked_proposal_id,
  property_id,
  customer:customers(id, name),
  project:projects(sold_roof_squares, opportunity_id)
`

type BoardJobRow = {
  id: string
  job_number: string
  status: string
  job_type: string
  address_text: string | null
  sale_date: string | null
  created_at: string
  cancelled_at: string | null
  project_id: string | null
  accepted_proposal_id?: string | null
  linked_proposal_id?: string | null
  property_id?: string | null
  development?: { name: string; lot: string | null } | null
  customer?: { id: string; name: string | null } | { id: string; name: string | null }[] | null
  project?: unknown
  sold_squares?: number | null
}

type BoardTradeRow = {
  id: string
  job_id: string
  trade: Trade
  status: string
  assigned_sub_id: string | null
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | string | null
  created_at: string
}

const BOARD_TRADE_COLUMNS =
  'id, job_id, trade, status, assigned_sub_id, scheduled_date, scheduled_time_start, install_days, created_at'

const DONE_JOB_STATUSES = ['complete', 'collected']

/** Jobs whose crews still need scheduling. */
const OPEN_JOB_STATUSES = ['sold', 'materials', 'scheduled', 'in_progress']

/** A builder's lot: the development and lot number, and the one lot label built from them (lib/properties). All null = not a lot. */
function lotFields(row: BoardJobRow): { lot_label: string | null; community: string | null; lot: string | null } {
  const d = row.development
  const p = d ? { community: d.name, lot: d.lot } : null
  return { lot_label: lotLabel(p), community: p?.community ?? null, lot: p?.lot ?? null }
}

function customerName(row: BoardJobRow): string | null {
  const c = row.customer
  const one = Array.isArray(c) ? c[0] : c
  return one?.name ?? null
}

/** Every row of a read, a page at a time (the repo's pager), in the `{ data, error }` shape this route checks. */
function everyRow<T>(read: Parameters<typeof fetchSupabaseAllPages<T>>[0]) {
  return fetchSupabaseAllPages<T>(read).then(
    (data) => ({ data, error: null }),
    (error: Error) => ({ data: null, error })
  )
}

/**
 * GET /api/ops/install-schedule?start=YYYY-MM-DD&end=YYYY-MM-DD
 *
 * Everything the install-schedule board needs in one call: active subs (the
 * rows), TRADES already scheduled inside the window (one chip per crew — a job
 * with roofing, gutters and siding is three chips), and the holding queue of
 * trades on open jobs that have no date yet, oldest sale first.
 */
export async function GET(request: Request) {
  let authUser: { id: string }
  let profile: { id: string; org_id: string; role: string; custom_role_id?: string | null; category_limit?: unknown; is_super_admin?: boolean | null }
  try {
    const ctx = await requireAuthApi()
    authUser = ctx.authUser
    profile = ctx.profile as typeof profile
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const adminClient = createServiceClient()
  const { canJobBoard } = await resolveOpsAccess(adminClient, authUser.id, profile)
  if (!canJobBoard) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsed = parseScheduleWindow(new URL(request.url).searchParams)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 })
  }
  const { start, end } = parsed.window
  // A 2-day crew that started the day before the window still occupies its first column.
  const lookbackStart = addDaysToDateOnly(start, -1)

  const orgId = profile.org_id

  // `?readOnly=1` (the weather card, on Today and the Dashboard): only read. Nothing is created from a page that is not the schedule.
  const readOnly = new URL(request.url).searchParams.get('readOnly') === '1'
  if (!readOnly) {
    // Trades are created lazily from each job's current assignment (see
    // ensureJobTrades) — do it for every job the board could show before reading.
    // Paged: one read stops at 1,000 jobs. A failed read leaves those jobs for the next load, as before.
    const [openJobs, windowJobs] = await Promise.all([
      everyRow<{ id: string }>((from, to) =>
        adminClient
          .from('production_jobs')
          .select('id')
          .eq('org_id', orgId)
          .in('status', OPEN_JOB_STATUSES)
          .is('cancelled_at', null)
          .order('id')
          .range(from, to)
      ),
      everyRow<{ id: string }>((from, to) =>
        adminClient
          .from('production_jobs')
          .select('id')
          .eq('org_id', orgId)
          .gte('scheduled_date', lookbackStart)
          .lte('scheduled_date', end)
          .order('id')
          .range(from, to)
      ),
    ])
    await ensureJobTrades(
      adminClient,
      orgId,
      [...(openJobs.data || []), ...(windowJobs.data || [])].map((j) => j.id)
    )
  }

  const [subsRes, scheduledRes, openTradesRes] = await Promise.all([
    adminClient
      .from('sub_contractors')
      .select('id, company_name, services, scheduling_email, email, phone')
      .eq('org_id', orgId)
      .eq('active', true)
      .order('company_name'),
    everyRow<BoardTradeRow>((from, to) =>
      adminClient
        .from('work_orders')
        .select(BOARD_TRADE_COLUMNS)
        .eq('org_id', orgId)
        .not('trade', 'is', null)
        .not('job_id', 'is', null)
        // Dated work with no crew yet is included too (a job scheduled before crews were picked): the Schedule shows it under Not
        // assigned with its day, as the old production Calendar showed every scheduled job.
        .neq('status', 'cancelled')
        .gte('scheduled_date', lookbackStart)
        .lte('scheduled_date', end)
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
    everyRow<BoardTradeRow>((from, to) =>
      adminClient
        .from('work_orders')
        .select(BOARD_TRADE_COLUMNS)
        .eq('org_id', orgId)
        .not('trade', 'is', null)
        .not('job_id', 'is', null)
        .eq('status', 'pending')
        .is('scheduled_date', null)
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
  ])

  if (subsRes.error) {
    console.error('[install-schedule GET] subs:', subsRes.error)
    return NextResponse.json({ error: 'Failed to load subcontractors' }, { status: 500 })
  }
  if (scheduledRes.error || openTradesRes.error) {
    console.error('[install-schedule GET] trades:', scheduledRes.error || openTradesRes.error)
    return NextResponse.json({ error: 'Failed to load scheduled trades' }, { status: 500 })
  }

  const scheduledTrades = (scheduledRes.data || []).filter(
    // The lookback only exists for 2-calendar-day crews.
    (t) => (t.scheduled_date as string) >= start || installDaysOrDefault(t.install_days) > 1
  )
  const pendingTrades = openTradesRes.data || []

  // Looking only creates no trade crews, so a dated job that has no crew booking on its day still has to count (as on Today's own
  // list, lib/today-crews.ts). It reads as the trades it has, else the one the board would create for it.
  const orgTrades = await loadOrgTrades(adminClient, orgId)
  let undated: BoardTradeRow[] = []
  if (readOnly) {
    type Dated = { id: string; job_type: string | null; status: string; scheduled_date: string | null; install_days: number | string | null }
    const { data: dated, error: datedError } = await everyRow<Dated>((from, to) =>
      adminClient
        .from('production_jobs')
        .select('id, job_type, status, scheduled_date, install_days')
        .eq('org_id', orgId)
        .in('status', [...OPEN_JOB_STATUSES, ...DONE_JOB_STATUSES])
        .is('cancelled_at', null)
        .gte('scheduled_date', lookbackStart)
        .lte('scheduled_date', end)
        .order('created_at')
        .order('id')
        .range(from, to)
    )
    if (datedError) {
      console.error('[install-schedule GET] dated jobs:', datedError)
      return NextResponse.json({ error: 'Failed to load scheduled trades' }, { status: 500 })
    }
    const bare = (dated || []).filter(
      (j) =>
        j.scheduled_date &&
        (j.scheduled_date >= start || installDaysOrDefault(j.install_days) > 1) &&
        !scheduledTrades.some((t) => t.job_id === j.id && (t.scheduled_date as string) <= (j.scheduled_date as string) && (j.scheduled_date as string) <= addDaysToDateOnly(t.scheduled_date as string, calendarDaySpan(t.install_days) - 1))
    )
    undated = bare.flatMap((j) => {
      const own = Array.from(new Set(pendingTrades.filter((t) => t.job_id === j.id).map((t) => t.trade)))
      return (own.length ? own : [primaryTradeForJobType(j.job_type, orgTrades)]).map((trade) => ({
        id: `job-${j.id}-${trade}`,
        job_id: j.id,
        trade,
        status: DONE_JOB_STATUSES.includes(j.status) ? 'completed' : 'pending',
        assigned_sub_id: null,
        scheduled_date: j.scheduled_date,
        scheduled_time_start: null,
        install_days: j.install_days,
        created_at: '',
      }))
    })
  }

  const jobIds = Array.from(new Set([...scheduledTrades, ...undated, ...pendingTrades].map((t) => t.job_id)))
  // In chunks: a long `.in()` URL fails, and one read stops at 1,000 rows.
  const jobReads = await mapLimit(chunks(jobIds), 6, async (part) => adminClient.from('production_jobs').select(BOARD_JOB_COLUMNS).eq('org_id', orgId).in('id', part))
  const jobsError = jobReads.find((r) => r.error)?.error ?? null
  const jobsData = jobReads.flatMap((r) => r.data ?? [])
  if (jobsError) {
    console.error('[install-schedule GET] jobs:', jobsError)
    return NextResponse.json({ error: 'Failed to load jobs' }, { status: 500 })
  }
  const allJobs = jobsData as unknown as BoardJobRow[]
  // THE job-list filter for a person (lib/closer-scope.ts): their work categories (a job's own category, else its customer's), then
  // the closers' own-records rule. A failed read shows nothing (fails closed), as the category check always did.
  const visibleIds = new Set(
    (await filterJobsForPerson(adminClient, profile, allJobs.map((j) => ({ id: j.id, customer_id: (Array.isArray(j.customer) ? j.customer[0] : j.customer)?.id ?? null }))).catch((e) => (console.error('[install-schedule GET] scope:', e), []))).map((j) => j.id)
  )
  const jobs = allJobs.filter((j) => visibleIds.has(j.id))

  // Reuse the board's existing squares resolution instead of re-deriving it here.
  const jobById = new Map(jobs.map((j) => [j.id, j]))
  // Gate / access notes, so a card can say how to get in: only for work still to do, and not for a look-only read (the weather card).
  const propertyOf = (j: unknown) => (j as { property_id?: string | null }).property_id
  const [, , accessNotes] = await Promise.all([
    // 40 jobs at a time: the squares reader puts every id in one URL and reads their quote lines in one go.
    mapLimit(chunks(jobs, 40), 4, (part) => enrichOpsJobsWithSoldSquares(adminClient, orgId, part).then(() => enrichOpsJobsWithMeasureSoldSquaresFallback(adminClient, orgId, part))),
    enrichJobsWithDevelopment(adminClient, orgId, jobs as unknown as Array<Record<string, unknown>>),
    readOnly ? new Map<string, string>() : loadAccessNotes(adminClient, orgId, jobs.filter((j) => !DONE_JOB_STATUSES.includes(j.status)).map(propertyOf)),
  ])
  const gateFor = (job: BoardJobRow, tradeStatus: string) => (tradeStatus === 'completed' || DONE_JOB_STATUSES.includes(job.status) ? null : accessNotes.get(propertyOf(job) ?? '') ?? null)

  // "Not ready — roll" (and its count) is for companies that run service plans; the Board is unchanged for the rest.
  const rollEnabled = await isOrgFeatureOn(orgId, 'servicePlans')
  const todayYmd = rollEnabled ? ymdInZone(new Date(), await loadOrgTimeZone(adminClient, orgId)) : ''
  const rolls = rollEnabled ? await loadWorkOrderRollCounts(adminClient, orgId, scheduledTrades.map((t) => t.id)) : new Map<string, number>()

  const scheduled = [...scheduledTrades, ...undated].flatMap((t) => {
    const job = jobById.get(t.job_id)
    if (!job || job.cancelled_at) return []
    return [
      {
        id: t.id,
        job_id: job.id,
        job_number: job.job_number,
        trade: t.trade,
        customer_name: customerName(job),
        address_text: job.address_text,
        ...lotFields(job),
        access_notes: gateFor(job, t.status),
        scheduled_date: t.scheduled_date,
        scheduled_time_start: t.scheduled_time_start,
        install_days: installDaysOrDefault(t.install_days),
        assigned_sub_id: t.assigned_sub_id,
        status: t.status,
        job_status: job.status,
        total_squares: t.trade === 'roofing' ? job.sold_squares ?? null : null,
        roll_count: rolls.get(t.id) ?? 0,
        // Day 2+ of a multi-day crew is not rolled (the office moves it).
        can_roll: !readOnly && rollEnabled && canRollTrade(t, todayYmd),
      },
    ]
  })

  const unscheduled = sortTrades(pendingTrades, orgTrades).flatMap((t) => {
    const job = jobById.get(t.job_id)
    if (!job || job.cancelled_at || !OPEN_JOB_STATUSES.includes(job.status)) return []
    return [
      {
        id: t.id,
        job_id: job.id,
        job_number: job.job_number,
        trade: t.trade,
        customer_name: customerName(job),
        address_text: job.address_text,
        ...lotFields(job),
        access_notes: gateFor(job, t.status),
        job_status: job.status,
        total_squares: t.trade === 'roofing' ? job.sold_squares ?? null : null,
        sold_at: job.sale_date ?? job.created_at,
        install_days: parseInstallDays(t.install_days),
      },
    ]
  })

  // Company holidays in the window (shaded on the boards; a drop on one asks first). Settings unreadable = the federal defaults.
  const { holidays: holidaySettings } = await loadCrewDaySettings(adminClient, orgId)
  const holidays = companyHolidays(holidaySettings, start, end)
  // `can_email` = "Send schedule" has an address (its own rule, `crewSendEmail`); the general address itself is not sent.
  const subs = ((subsRes.data ?? []) as Array<{ email?: string | null; scheduling_email?: string | null }>).map(({ email, ...s }) => ({ ...s, can_email: crewSendEmail({ ...s, email }) !== null }))
  return NextResponse.json({ subs, scheduled, unscheduled, orgTrades: tradeOptions(orgTrades), rollEnabled, holidays })
}
