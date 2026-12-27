/**
 * Job trades — the crews that work a job.
 *
 * A job can need several crews on different (or the same) days: roofing,
 * gutters, siding, … Each is ONE `work_orders` row with `trade` set
 * (`work_order_type = 'install'`), carrying its own sub, date, length, Google
 * invite and crew photo link. See `supabase/migrations/202609150001_*`.
 *
 * `production_jobs.scheduled_date` / `install_days` / `assigned_sub_id` are
 * read by 40+ places (ops board, dashboards, payroll install date, sub RLS).
 * They are kept, but DERIVED: `syncJobScheduleFromTrades` (lib/job-trades-db.ts)
 * is the only writer, applying {@link deriveJobSchedule}. Never schedule a job
 * by writing those columns directly — that is a second answer to "who is on
 * this job, when" and it silently skips the invite.
 *
 * Trades appear two ways:
 *   - automatically (`ensureJobTrades`, lib/job-trades-db.ts): the primary trade (from
 *     `job_type`), plus any trade whose line items were sold on the proposal;
 *   - by hand, from the job page, for work sold outside the proposal.
 * Auto trades are only ever ADDED. Removing one sets it `cancelled` (kept, so
 * the unique index stops it being re-added on the next page load).
 *
 * WHICH trades exist (slugs, labels, order, line-item keywords) is each company's
 * own list — `lib/org-trades.ts` (`org_trades` table), the one source. This file
 * is PURE and client-safe (lengths, crew link, derivation). Database
 * reads/writes live in `lib/job-trades-db.ts`.
 */

import { getAppUrl } from '@/lib/app-url'
import { addDaysToDateOnly } from '@/lib/date-only'
import { MIXED_JOB_TYPE, detectTradesFromLineItems, sortTradeSlugs, type OrgTrade, type Trade } from '@/lib/org-trades'

/* ------------------------------------------------------------------------ *
 * Crew time on site. Ops picks it by hand for now; the values are what a future
 * auto-estimate writes too. Stored as NUMERIC on work_orders.install_days.
 * ------------------------------------------------------------------------ */

export const INSTALL_DAY_OPTIONS = [0.5, 1, 1.5, 2] as const
export type InstallDays = (typeof INSTALL_DAY_OPTIONS)[number]

export function parseInstallDays(value: unknown): InstallDays | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return (INSTALL_DAY_OPTIONS as readonly number[]).includes(n) ? (n as InstallDays) : null
}

/** A NULL or unrecognised length is one day — the pre-trades default. */
export function installDaysOrDefault(value: unknown): InstallDays {
  return parseInstallDays(value) ?? 1
}

export function formatInstallDays(value: unknown): string {
  switch (installDaysOrDefault(value)) {
    case 0.5:
      return '½ day'
    case 1:
      return '1 day'
    case 1.5:
      return '1½ days'
    case 2:
      return '2 days'
  }
}

/** How many calendar dates the crew touches: ½ → 1, 1½ → 2. */
export function calendarDaySpan(value: unknown): 1 | 2 {
  return installDaysOrDefault(value) > 1 ? 2 : 1
}

/** A ½-day crew block, in hours. */
export const HALF_DAY_HOURS = 4
const DEFAULT_HALF_DAY_START = '08:00'

/** Latest ½-day start: the block must end by 11 PM (`24:00:00` is not a valid wall-clock time). */
const LATEST_HALF_DAY_START_MINUTES = 23 * 60 - HALF_DAY_HOURS * 60

/** `HH:mm[:ss]` → minutes after midnight for a ½-day start; bad/missing → 8:00 AM, clamped so the block ends the same day. */
export function halfDayStartMinutes(time: string | null | undefined): number {
  const match = /^(\d{2}):(\d{2})/.exec(time ?? '') ?? /^(\d{2}):(\d{2})/.exec(DEFAULT_HALF_DAY_START)!
  const minutes = Number(match[1]) * 60 + Number(match[2])
  return Math.min(minutes, LATEST_HALF_DAY_START_MINUTES)
}

export function formatWallClock12h(time: string | null | undefined): string {
  const minutes = halfDayStartMinutes(time)
  const h24 = Math.floor(minutes / 60)
  const m = minutes % 60
  const suffix = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`
}

/** The ½-day start times a person may pick (the schedule modal and the AI connector's schedule_job_crew): the ONE list. */
export const HALF_DAY_START_VALUES = ['07:00', '08:00', '09:00', '10:00', '12:00', '13:00'] as const
export const HALF_DAY_STARTS: ReadonlyArray<{ value: (typeof HALF_DAY_START_VALUES)[number]; label: string }> = HALF_DAY_START_VALUES.map((value) => ({ value, label: formatWallClock12h(value) }))

/* ------------------------------------------------------------------------ *
 * Crew photo link
 * ------------------------------------------------------------------------ */

/**
 * 192 bits, URL-safe. Stored as-is: it only grants photo upload to one trade.
 * Web Crypto (not node:crypto) so this module stays importable from client
 * components for its labels and length helpers.
 */
export function newCrewLinkToken(): string {
  const bytes = new Uint8Array(24)
  globalThis.crypto.getRandomValues(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function crewLinkUrl(token: string, appUrl?: string | null): string {
  return `${getAppUrl({ appUrl })}/crew/${token}`
}

/** A link keeps working this long after the crew's last scheduled day (return trips, late photos). */
export const CREW_LINK_GRACE_DAYS = 30

/* ------------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------------ */

export const JOB_TRADE_COLUMNS =
  'id, org_id, job_id, work_order_number, trade, trade_source, status, assigned_sub_id, scheduled_date, scheduled_time_start, install_days, install_google_event_id, install_calendar_id, install_sync_failed_at, install_sync_error, crew_link_token, completed_at, created_at'

export type JobTradeRow = {
  id: string
  org_id: string
  job_id: string
  work_order_number: string
  trade: Trade
  trade_source: 'auto' | 'manual' | null
  status: string
  assigned_sub_id: string | null
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | string | null
  install_google_event_id: string | null
  install_calendar_id: string | null
  install_sync_failed_at: string | null
  install_sync_error: string | null
  crew_link_token: string | null
  completed_at: string | null
  created_at: string
}

export function isTradeActive(row: { status: string }): boolean {
  return row.status !== 'cancelled'
}

export function isTradeComplete(row: { status: string }): boolean {
  return row.status === 'completed'
}

/* ------------------------------------------------------------------------ *
 * Which trades are on a job, for lists, chips and filters (pure)
 * ------------------------------------------------------------------------ */

/** One crew row of a job; the day and crew are what a list shows as the next date. */
export type JobTradeCrew = { trade: Trade; status: string; date?: string | null; days?: number | string | null; crew?: string | null }

/** What the database knows about one job's trades (`loadJobTradeFacts`, lib/job-trades-db.ts). */
export type JobTradeFacts = {
  crews: JobTradeCrew[]
  /** Trades named by the signed agreement; filled only for complete / collected jobs. */
  signed: Trade[]
}

/**
 * A job's trades, in the company's order:
 *   1. its crew rows that are not cancelled (the source);
 *   2. no such row yet (rows are created lazily): its `job_type`, only if it is one of the company's ACTIVE trades, so the
 *      column default 'roofing' never shows on a company without roofing;
 *   3. a `mixed` / unknown type: the company's own keywords over the sold scope text;
 *   plus, on a finished job, what the signed agreement says (a finished job never gets another crew row), except a trade
 *   whose crew row was cancelled.
 * Never answers 'mixed'. Empty = nothing known.
 */
export function tradesOnJob(
  job: { crews?: readonly { trade: Trade; status: string }[]; signed?: readonly Trade[]; jobType?: string | null; scopeText?: string | null },
  orgTrades: readonly OrgTrade[]
): Trade[] {
  const rows = job.crews ?? []
  const fromCrews = rows.filter(isTradeActive).map((c) => c.trade)
  const removed = new Set(rows.filter((c) => !isTradeActive(c)).map((c) => c.trade))
  const signed = (job.signed ?? []).filter((t) => !removed.has(t))
  const type = job.jobType ?? ''
  let base = fromCrews
  if (base.length === 0) {
    if (type !== MIXED_JOB_TYPE && orgTrades.some((t) => t.slug === type && t.active)) base = [type]
    else if (job.scopeText) base = detectTradesFromLineItems([{ name: job.scopeText }], orgTrades)
  }
  return sortTradeSlugs([...base, ...signed], orgTrades)
}

/* ------------------------------------------------------------------------ *
 * Job-level schedule derived from trades (pure)
 * ------------------------------------------------------------------------ */

/** Job statuses trades are allowed to move. Never touches on_hold/complete/collected. */
const STATUSES_TRADES_MAY_ADVANCE = new Set(['sold', 'materials', 'scheduled'])

export type DerivedJobSchedule = {
  scheduled_date: string | null
  install_days: number | null
  assigned_sub_id: string | null
  status: string
}

/**
 * Pure: what the job-level columns should say given its trades.
 *
 * - `scheduled_date`: the earliest scheduled active trade's date.
 * - `assigned_sub_id`: the roofing crew when roofing is scheduled (the legacy
 *   sub portal and RLS key off it), else the earliest trade's crew.
 * - `install_days`: that earliest trade's calendar-day span (integer column).
 * - status: sold/materials → scheduled once any trade is booked; scheduled →
 *   in_progress once any trade is done; scheduled → materials only
 *   when `revertToMaterials` (ops just took a booking OFF and nothing is booked
 *   or done) — never as a side effect of adding a trade, which would undo ops'
 *   own "Materials Ready — Schedule Job" click. Completing the JOB stays a
 *   manual step: 'complete' starts payroll materialization.
 */
export function deriveJobSchedule(
  job: { status: string; scheduled_date?: string | null },
  trades: Pick<JobTradeRow, 'trade' | 'status' | 'assigned_sub_id' | 'scheduled_date' | 'install_days'>[],
  opts: { revertToMaterials?: boolean; /** Where "revert" goes for a job with no materials step: back to Sold. Left out = Material Ordering. */ revertTo?: 'materials' | 'sold' } = {}
): DerivedJobSchedule {
  const active = trades.filter(isTradeActive)
  const scheduled = active
    .filter((t) => t.scheduled_date && t.assigned_sub_id)
    .sort((a, b) => String(a.scheduled_date).localeCompare(String(b.scheduled_date)))
  const earliest = scheduled[0] ?? null
  const roofing = scheduled.find((t) => t.trade === 'roofing') ?? null
  const completed = active.filter(isTradeComplete)
  const open = active.filter((t) => !isTradeComplete(t))

  let status = job.status
  if (STATUSES_TRADES_MAY_ADVANCE.has(job.status)) {
    // Any crew done moves the job on site — including the LAST crew, so the job
    // page offers "Mark Job Complete" rather than "Start Job".
    if (completed.length > 0) {
      status = 'in_progress'
    } else if (scheduled.length > 0 && (job.status === 'sold' || job.status === 'materials')) {
      status = 'scheduled'
    } else if (
      opts.revertToMaterials &&
      scheduled.length === 0 &&
      completed.length === 0 &&
      job.status === 'scheduled'
    ) {
      status = opts.revertTo ?? 'materials'
    }
  }

  // A job that already had a date and now only has dated work with no crew keeps following that work (never wiped).
  const crewless = !earliest && job.scheduled_date ? (active.map((t) => t.scheduled_date).filter(Boolean).sort()[0] ?? null) : null

  return {
    scheduled_date: earliest?.scheduled_date ?? crewless,
    install_days: earliest ? calendarDaySpan(earliest.install_days) : crewless ? 1 : null,
    assigned_sub_id: (roofing ?? earliest)?.assigned_sub_id ?? null,
    status,
  }
}

/** A crew's last day: its scheduled day, or the next day for a crew booked over two calendar days (1½ / 2 days). Client-safe. */
export function crewLastDay(t: { scheduled_date?: string | null; install_days?: number | string | null }): string | null {
  if (!t.scheduled_date) return null
  return calendarDaySpan(t.install_days) > 1 ? addDaysToDateOnly(t.scheduled_date, 1) : t.scheduled_date
}
