/**
 * The dashboard's cards: ONE catalog (Nathan, 2026-11-16). Pure data + rules, client-safe.
 *
 * A dashboard is either
 *   - the CLASSIC field-sales dashboard (doors, contacts, inspections, sits, closer stats, progress vs goals) — roofing and
 *     any company with no profile list: `app/dashboard/DashboardClient.tsx`, rendered exactly as before; its six sections are
 *     the `classic-*` cards below and can only be switched on or off (their place on the page is fixed), or
 *   - an ordered list of cards (everything else), each reading from an EXISTING source — never a new count or new money math.
 *
 * Sources a card may name (test-locked in lib/__tests__/dashboard-cards.test.ts):
 *   report  — the one report runner (lib/reporting/run.ts) over an rpt_* view, with the viewer's own scope and money fence;
 *   loader  — the loader a Today queue is built on (unpaid invoices, service visits) or the one a screen already uses
 *             (service plans, the time week), called as-is;
 *   none    — NO existing source: the card is listed so the owner can see it is wanted, is never drawn and cannot be added.
 *
 * Who sees a card: `audience` (owner = all cards; sales = their own numbers; crew = their crew's work, never money).
 * `money` says what a card needs: 'financials' = reports:financials (the one money permission); 'own' = a sale price on the
 * viewer's own deals (the report runner decides — see DatasetColumn.own). A person WITH reports:financials also sees the
 * 'financials' cards whatever their audience; field roles are denied before any of this (lib/dashboard-cards-server.ts).
 *
 * Stored per company at `orgs.settings.dashboardCards = { cards: [{ key, goal? }] }`, written ONLY by
 * `saveDashboardCards` (lib/dashboard-cards-server.ts) through mergeOrgSettings path ['dashboardCards']. Nothing stored =
 * the industry profile's starting list (`profile.dashboard.cards`; null = the classic dashboard).
 */
import type { PerformanceData } from '@/lib/financial-performance'
import type { OrgFeature, OrgFeatures } from '@/lib/org-features'
import type { ReportSpec } from '@/lib/reporting/report-spec'
import type { PulseCounts, TodayCrewRow } from '@/lib/today-crews-view'

export const DASHBOARD_CARDS_SETTINGS_KEY = 'dashboardCards'
export const MAX_DASHBOARD_CARDS = 60
export const MAX_CARD_GOAL = 1_000_000_000

/**
 * Who a card is built for. owner = health and leaks; office = today's problems (dispatcher); sales = my quotes and numbers;
 * crew = my day (a crew lead or a field tech: never money); billing = the books (money:record). A viewer sees the cards of
 * the audiences they hold, in the owner's order — the owner's list is ONE list for everyone.
 */
export type DashboardAudience = 'owner' | 'office' | 'sales' | 'crew' | 'billing'
export const AUDIENCE_LABELS: Record<DashboardAudience, string> = { owner: 'Owner', office: 'Office', sales: 'Sales', crew: 'Crew', billing: 'Billing' }
export type CardGroup = 'Classic' | 'Money' | 'Recurring' | 'Work' | 'Sales' | 'Leaderboards' | 'Projects' | 'Problems' | 'My day' | 'Billing' | 'Off-season'
export type CardDisplay = 'count' | 'money' | 'percent' | 'leaderboard' | 'list' | 'classic' | 'chart'
/** Groups that get a heading on the dashboard (the original lawn groups keep their layout). */
export const HEADED_GROUPS: readonly CardGroup[] = ['Projects', 'Problems', 'My day', 'Billing', 'Off-season']
/** A company with at most this many visits on the calendar in the next 14 days (and at least one plan) is off-season. */
export const OFF_SEASON_MAX_VISITS = 2

export const CLASSIC_SECTIONS = ['quick-stats', 'pay', 'my-goals', 'team-scoreboard', 'progress', 'account-overview'] as const
export type ClassicSection = (typeof CLASSIC_SECTIONS)[number]

export type LoaderName =
  | 'unpaidInvoices' | 'visits' | 'servicePlans' | 'timeWeek'
  // Role cards (lib/dashboard-role-loaders.ts): each reads an existing loader / ledger and adds no new money rule of its own.
  | 'revenuePerCrewHour' | 'contractedRecurring' | 'cancellations' | 'jobHours' | 'projects' | 'office' | 'sales' | 'crewDay' | 'billing' | 'renewals'
  // Role-dashboard cards (2026-12-15, lib/dashboard-roles.ts): the month's goal, Today's queues, the job board, the pipeline, profit.
  | 'goals' | 'needsYou' | 'jobsBoard' | 'deals' | 'profit'
  // Today's panels (2026-12-22, from Evan's demo): drawn whole on Today, never as a number tile or on the dashboard.
  | 'performance' | 'pulse'
  // Weather and work (components/weather/WeatherCard.tsx): no server numbers, the card loads itself after the page.
  | 'weather'

export type CardSource =
  | { kind: 'classic'; section: ClassicSection }
  | {
      kind: 'report'
      spec: ReportSpec
      /** What to read off the result: the grand total, or one value per group (leaderboards). */
      read: 'total' | 'groups'
      /**
       * Which dates the card covers. 'week' = this week, Sunday through Saturday in the company's own time zone, passed to the
       * runner as exact timestamps (lib/dashboard-cards-server.ts `dashboardWindow`); 'spec' = whatever `spec.date` says
       * (a rolling window, the same as the report). 'month' = this calendar month in the company's zone, passed the same way.
       * For 'week' and 'month' the spec's own `date` is not read.
       */
      range: 'week' | 'month' | 'spec'
    }
  | { kind: 'loader'; loader: LoaderName; measure: string }
  /** An existing screen drawn whole as a card (role dashboards only): the component loads its own numbers through its own gated API. */
  | { kind: 'widget'; widget: 'ops-dashboard' }
  | { kind: 'none'; reason: string }

export type DashboardCard = {
  key: string
  label: string
  description: string
  group: CardGroup
  audience: readonly DashboardAudience[]
  /** 'financials' = reports:financials; 'books' = reports:financials OR money:record (the job's books: owed, paid); 'own' = the viewer's own deals. */
  money: 'financials' | 'books' | 'own' | null
  /** 'in' = a weekly-work card, hidden while the company is off-season; 'off' = shown only then. */
  season?: 'in' | 'off'
  /** The company feature switch (or switches, all of them) this card needs on (lib/org-features.ts). */
  requires?: OrgFeature | readonly OrgFeature[]
  display: CardDisplay
  /** A number the owner can set a goal for (shown with the same progress bar as the classic "Progress vs goals"). */
  goal?: boolean
  /** Drawn on Today only (the crew's "My day" list): never on the dashboard, never in its editor. */
  todayOnly?: boolean
  /** A Today card drawn as a whole panel (a chart, a list), not as one number tile. The owner picks it per role like any Today card. */
  todayPanel?: boolean
  /** On the Dashboard only: Today already shows it beside its own schedule. */
  dashboardOnly?: boolean
  /** Only on the role dashboards (a person's own layout); never on the company's card list or in its editor. */
  roleOnly?: boolean
  source: CardSource
}

/** Pure: a feature this card needs is off. An unknown map hides nothing. */
export function cardFeatureOff(card: Pick<DashboardCard, 'requires'>, features: Pick<OrgFeatures, OrgFeature> | null | undefined): boolean {
  if (!card.requires || !features) return false
  const needs = (Array.isArray(card.requires) ? card.requires : [card.requires]) as readonly OrgFeature[]
  return needs.some((f) => features[f] === false)
}

const base = (dataset: ReportSpec['dataset'], over: Partial<ReportSpec>): ReportSpec => ({
  dataset, mode: 'summary', groupBy: null, metric: { kind: 'count' }, date: { preset: '7d' }, filters: [], sortDesc: true, ...over,
})

const classic = (section: ClassicSection, label: string, description: string, requires?: OrgFeature): DashboardCard => ({
  ...(requires ? { requires } : {}),
  key: `classic-${section}`, label, description, group: 'Classic', audience: ['owner', 'sales', 'crew'], money: null, display: 'classic', source: { kind: 'classic', section },
})

type LoaderCard = Omit<DashboardCard, 'source'> & { loader: LoaderName; measure: string }
const L = ({ loader, measure, ...card }: LoaderCard): DashboardCard => ({ ...card, source: { kind: 'loader', loader, measure } })

export const DASHBOARD_CARDS: readonly DashboardCard[] = [
  // ── Classic field-sales sections: today's dashboard, unchanged ────────────────────────────────────────────────
  classic('quick-stats', 'Quick stats', 'Doors, contacts, inspections, sits, sales, close % and efficiency, plus attached sales.'),
  classic('pay', 'My pay', 'Your next check, what is still to come, My Comp Plan and the pay calculator.', 'payroll'),
  classic('my-goals', 'My goals', 'Your personal goals.', 'fullReports'),
  classic('team-scoreboard', 'Team scoreboard', 'Setter and closer stats for the team.'),
  classic('progress', 'Progress vs goals', 'Doors, contacts, inspections and sales against the weekly goals in settings.', 'fullReports'),
  classic('account-overview', 'Account overview', 'Leads, opportunities and projects.'),

  // ── OWNER · Money ────────────────────────────────────────────────────────────────────────────────────────────
  { key: 'billed-week', label: 'Billed this week', description: 'Job contracts and service invoices billed this week, sales tax included (the Revenue report).', group: 'Money', audience: ['owner'], money: 'financials', display: 'money', goal: true,
    source: { kind: 'report', read: 'total', range: 'week', spec: base('revenue', { metric: { kind: 'sum', column: 'billed' } }) } },
  // Collected and owed sit side by side: one card each (cash collected vs owed), the owed one also on the bookkeeper's dashboard.
  { key: 'collected-week', label: 'Collected this week', description: 'Payments received this week, refunds taken off (the Revenue report).', group: 'Money', audience: ['owner', 'billing'], money: 'books', display: 'money', goal: true,
    source: { kind: 'report', read: 'total', range: 'week', spec: base('revenue', { metric: { kind: 'sum', column: 'collected' } }) } },
  L({ key: 'unpaid-overdue', label: 'Unpaid and overdue', description: 'What customers still owe on sent invoices, and how many are past due (the list behind Today’s Unpaid invoices).', group: 'Money', audience: ['owner', 'billing'], money: 'books', display: 'money', loader: 'unpaidInvoices', measure: 'owed' }),
  L({ key: 'revenue-per-crew-hour', label: 'Revenue per person-hour', description: 'Visit prices ÷ clocked person-hours (two people for 3 hours = 6), this week. Only per-visit-priced visits with clocked time count; the card says how many.', group: 'Money', audience: ['owner'], money: 'financials', requires: 'timeTracking', display: 'money', loader: 'revenuePerCrewHour', measure: 'week' }),
  L({ key: 'change-orders-month', label: 'Change orders this month', description: 'Signed change orders this month and what they added (cancelled jobs left out).', group: 'Money', audience: ['owner'], money: 'financials', display: 'money', loader: 'projects', measure: 'changeOrders' }),

  // ── OWNER · Recurring ────────────────────────────────────────────────────────────────────────────────────────
  L({ key: 'active-plans', label: 'Active plans', description: 'Service plans running now (not paused or ended).', group: 'Recurring', audience: ['owner'], money: null, requires: 'servicePlans', display: 'count', loader: 'servicePlans', measure: 'active' }),
  L({ key: 'new-plans-month', label: 'New plans this month', description: 'Service plans sold since the 1st.', group: 'Recurring', audience: ['owner'], money: null, requires: 'servicePlans', display: 'count', goal: true, loader: 'servicePlans', measure: 'new-month' }),
  L({ key: 'cancellations-month', label: 'Cancellations this month', description: 'Plans staff ended and jobs cancelled since the 1st. Job reasons are shown; plans record no reason.', group: 'Recurring', audience: ['owner'], money: null, display: 'count', loader: 'cancellations', measure: 'month' }),
  L({ key: 'mrr', label: 'Contracted recurring revenue', description: 'What active recurring plans bill over the 12 months from this month (per-visit, monthly and yearly prices), with the monthly average. Per-hour plans are not counted.', group: 'Recurring', audience: ['owner'], money: 'financials', requires: 'servicePlans', display: 'money', loader: 'contractedRecurring', measure: 'next12' }),
  { key: 'visit-hours-vs-plan', label: 'Visit hours vs plan', description: 'Clocked hours against the time a visit was planned to take.', group: 'Recurring', audience: ['owner'], money: null, requires: 'servicePlans', display: 'count',
    source: { kind: 'none', reason: 'Service-plan visits have no planned duration, so there is nothing to compare clocked hours against. Job hours vs estimate is on the Projects cards.' } },

  // ── OWNER · Projects (grading and other project work) ────────────────────────────────────────────────────────
  L({ key: 'projects-backlog', label: 'Backlog', description: 'Sold jobs not started yet (sold, materials, scheduled) and their value. Cancelled jobs left out.', group: 'Projects', audience: ['owner'], money: 'financials', display: 'money', loader: 'projects', measure: 'backlog' }),
  L({ key: 'projects-active', label: 'Jobs in progress', description: 'Jobs started and not finished.', group: 'Projects', audience: ['owner', 'office'], money: null, display: 'count', loader: 'projects', measure: 'active' }),
  L({ key: 'projects-cost-vs-estimate', label: 'Cost, hours and margin by job', description: 'Jobs in progress: budget vs actual cost (the cost ledger), estimated vs clocked hours, and margin.', group: 'Projects', audience: ['owner'], money: 'financials', requires: ['projectTools', 'jobCosts'], display: 'leaderboard', loader: 'projects', measure: 'costVsEstimate' }),
  L({ key: 'job-hours', label: 'Job hours vs estimate', description: 'Clocked hours on jobs that have estimated hours, against the estimate.', group: 'Projects', audience: ['owner', 'office'], money: null, requires: 'timeTracking', display: 'count', loader: 'jobHours', measure: 'jobs' }),

  // ── Work (owner, office, crew) ───────────────────────────────────────────────────────────────────────────────
  L({ key: 'visits-done-week', label: 'Visits done', description: 'Visits finished this week, of the visits scheduled for the week.', group: 'Work', audience: ['owner', 'office', 'crew'], money: null, season: 'in', requires: 'servicePlans', display: 'count', goal: true, loader: 'visits', measure: 'done' }),
  L({ key: 'visits-skipped-week', label: 'Visits skipped', description: 'Visits skipped this week, with the most common reasons.', group: 'Work', audience: ['owner', 'office', 'crew'], money: null, season: 'in', requires: 'servicePlans', display: 'count', loader: 'visits', measure: 'skipped' }),
  L({ key: 'visits-moved-week', label: 'Rain-day moves', description: 'Visits sitting on a different day than planned this week (rain days and other moves).', group: 'Work', audience: ['owner', 'office', 'crew'], money: null, season: 'in', requires: 'servicePlans', display: 'count', loader: 'visits', measure: 'moved' }),

  // ── OFFICE · Today's problems ────────────────────────────────────────────────────────────────────────────────
  L({ key: 'office-crews-today', label: 'Crews today', description: 'Each crew’s visits left and done today, and visits still open from earlier days.', group: 'Problems', audience: ['office'], money: null, season: 'in', requires: 'servicePlans', display: 'leaderboard', loader: 'office', measure: 'crewsToday' }),

  // Today's office cards (2026-12-22): work nobody is on yet — sold jobs with no date (the "Jobs to schedule" list) or, for a
  // service company, visits this week with no crew (the "Visits with no crew" list). Counted from those same lists.
  L({ key: 'weather-work', label: 'Weather and work', description: 'Seven days of forecast beside the booked work, with a warning when rain, wind or cold could affect it. Limits: Settings → Crews & subcontractors.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'list', dashboardOnly: true, loader: 'weather', measure: 'week' }),
  L({ key: 'office-not-assigned', label: 'Not assigned', description: 'Sold jobs with no date yet, or (service companies) visits this week with no crew: the same lists as on Today, counted.', group: 'Problems', audience: ['owner', 'office'], money: null, display: 'count', loader: 'office', measure: 'notAssigned' }),

  // ── SALES · My numbers ───────────────────────────────────────────────────────────────────────────────────────
  L({ key: 'my-quotes-out', label: 'Quotes waiting on a customer', description: 'Sent quotes still unsigned, oldest first, with the amount and how long they have waited. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: 'own', display: 'list', loader: 'sales', measure: 'quotesOut' }),
  L({ key: 'won-vs-lost', label: 'Won vs lost', description: 'Deals opened in the last 30 days: how many were won, lost and are still open. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'wonLost' }),
  L({ key: 'my-sales-goal', label: 'My weekly sales goal', description: 'Quotes you won this week against the weekly sales goal set for you in Dashboard settings.', group: 'Sales', audience: ['sales'], money: null, requires: 'fullReports', display: 'count', loader: 'sales', measure: 'goal' }),
  L({ key: 'quotes-sent-week', label: 'Quotes sent', description: 'Quotes sent to customers this week (counted from the day each was sent).', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'quotesSent' }),
  { key: 'quotes-won-week', label: 'Quotes won', description: 'Quotes approved and signed this week.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', goal: true,
    source: { kind: 'report', read: 'total', range: 'week', spec: base('sales', { metric: { kind: 'count' } }) } },
  L({ key: 'win-rate', label: 'Win rate', description: 'Deals won ÷ deals won or lost, for deals closed this calendar month. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'percent', loader: 'sales', measure: 'winRateMonth' }),
  { key: 'dollars-sold-week', label: 'Dollars sold', description: 'Signed sales this week. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: 'own', display: 'money', goal: true,
    source: { kind: 'report', read: 'total', range: 'week', spec: base('sales', { metric: { kind: 'sum', column: 'amount' } }) } },

  // ── CREW · My day (no money, ever) ───────────────────────────────────────────────────────────────────────────
  L({ key: 'my-day', label: 'My day', description: 'Today’s stops in order: address, notes and gate codes, done or left.', group: 'My day', audience: ['crew'], money: null, requires: 'servicePlans', display: 'list', todayOnly: true, loader: 'crewDay', measure: 'stops' }),
  L({ key: 'my-visits-left', label: 'Stops left today', description: 'Stops still to do today, of the stops on your crew’s day.', group: 'My day', audience: ['crew'], money: null, requires: 'servicePlans', display: 'count', loader: 'crewDay', measure: 'left' }),
  L({ key: 'my-hours-today', label: 'Person-hours today', description: 'Paid person-hours (everyone’s paid day added up, breaks out) so far today — the same number the day clock shows. Visits have no planned time, so there is no budget to compare against.', group: 'My day', audience: ['crew'], money: null, requires: 'timeTracking', display: 'count', loader: 'crewDay', measure: 'hours' }),

  // ── BILLING · The books ──────────────────────────────────────────────────────────────────────────────────────
  L({ key: 'ar-aging', label: 'Unpaid by age', description: 'Sent invoices still owing, by how far past due they are.', group: 'Billing', audience: ['billing', 'owner'], money: 'books', display: 'leaderboard', loader: 'billing', measure: 'aging' }),
  L({ key: 'unbilled-visits', label: 'Done, not billed yet', description: 'Finished visits waiting on an invoice (the Ready to bill list), and their value.', group: 'Billing', audience: ['billing'], money: 'books', requires: 'servicePlans', display: 'money', loader: 'billing', measure: 'unbilled' }),
  L({ key: 'qb-problems', label: 'QuickBooks sync problems', description: 'Records the CRM could not send to QuickBooks without a person.', group: 'Billing', audience: ['billing', 'owner'], money: null, requires: 'quickbooks', display: 'list', loader: 'billing', measure: 'qb' }),

  // ── Off-season (owner, office): shown instead of the weekly work cards ───────────────────────────────────────
  L({ key: 'renewals-open', label: 'Plans to renew', description: 'Plans that ended or end within 60 days with no active plan at the same property.', group: 'Off-season', audience: ['owner', 'office'], money: null, season: 'off', requires: 'servicePlans', display: 'list', loader: 'renewals', measure: 'renewals' }),
  L({ key: 'next-season-plans', label: 'Next season sold', description: 'Active plans that have not started yet, and what they bill over their first 12 months.', group: 'Off-season', audience: ['owner', 'office'], money: null, season: 'off', requires: 'servicePlans', display: 'count', loader: 'renewals', measure: 'nextSeason' }),
  L({ key: 'offseason-unpaid', label: 'Unpaid balances', description: 'What customers still owe, shown while the weekly work is quiet.', group: 'Off-season', audience: ['owner', 'office'], money: 'books', season: 'off', display: 'money', loader: 'unpaidInvoices', measure: 'owed' }),

  // ── Role dashboards (2026-12-15, lib/dashboard-roles.ts presets). Same sources as above, a different window or shape. ─────────
  { key: 'dollars-sold-month', label: 'Sold this month', description: 'Signed sales this calendar month, signed change orders included (on the day each was signed). A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: 'own', display: 'money',
    source: { kind: 'report', read: 'total', range: 'month', spec: base('sales', { metric: { kind: 'sum', column: 'amount' } }) } },
  L({ key: 'open-pipeline', label: 'Quotes out (not signed)', description: 'The dollars on sent quotes still waiting on a customer: the same quotes and total as “Quotes waiting on a customer”. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: 'own', display: 'money', loader: 'sales', measure: 'quotesTotal' }),
  // The field-sales week (the numbers Today showed owners and closers before 2026-12-22), kept as cards so no role loses them: the
  // owner can put them on any role's Today. The board's own period counts (fetchPeriodMetricRows / summarizePeriodRows), the
  // company's Sunday–Saturday; an owner (and office, for sales) sees the company, everyone else their own. Every company that had them on Today keeps them (roofing, home builder).
  L({ key: 'sits-week', label: 'Sits this week', description: 'Appointments sat this week (the scoreboard’s count). A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'week:sits' }),
  L({ key: 'sales-week', label: 'Sales this week', description: 'Sales this week, one per deal (the scoreboard’s count). Owners and office see the company; a salesperson sees their own.', group: 'Sales', audience: ['owner', 'office', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'week:sales' }),
  L({ key: 'inspections-set-week', label: 'Inspections set', description: 'Inspections set this week (the scoreboard’s count). A salesperson sees the ones they set.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'week:inspectionsSet' }), // roofing-ok: canvassing-only card
  L({ key: 'appointments-week', label: 'Appointments', description: 'Appointments on the calendar this week. A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'count', loader: 'sales', measure: 'week:calendar' }),
  // A service company's old Today tiles (industry profile `today.ownerTiles`), kept as cards so Today shows them by default (2026-12-22).
  L({ key: 'visits-left-today', label: 'Visits left today', description: 'Visits on today’s schedule not done yet (Today’s visit list, counted).', group: 'Work', audience: ['owner', 'office', 'sales'], money: null, requires: 'servicePlans', display: 'count', loader: 'office', measure: 'visitsLeft' }),
  L({ key: 'unpaid-count', label: 'Unpaid invoices', description: 'How many sent invoices are still owing (Today’s unpaid list, counted; no amounts).', group: 'Money', audience: ['owner', 'office'], money: null, display: 'count', loader: 'unpaidInvoices', measure: 'count' }),
  { key: 'billed-7d', label: 'Billed, last 7 days', description: 'Job contracts and service invoices billed in the last 7 days, sales tax included (the Revenue report). Only people who see company money.', group: 'Money', audience: ['owner', 'office', 'sales'], money: 'financials', display: 'money',
    source: { kind: 'report', read: 'total', range: 'spec', spec: base('revenue', { metric: { kind: 'sum', column: 'billed' }, date: { preset: '7d' } }) } },
  // Billed this month (Today's owner card, 2026-12-22; named for what it counts so it is not read as "sold"): billed, the SAME report and column as "Billed this week", for the calendar month.
  { key: 'revenue-month', label: 'Billed this month', description: 'Job prices (signed change orders included) and service invoices billed this calendar month, sales tax included (the Revenue report).', group: 'Money', audience: ['owner'], money: 'financials', display: 'money',
    source: { kind: 'report', read: 'total', range: 'month', spec: base('revenue', { metric: { kind: 'sum', column: 'billed' } }) } },
  { key: 'collected-month', label: 'Collected this month', description: 'Payments received this calendar month, refunds taken off (the Revenue report).', group: 'Money', audience: ['owner', 'billing'], money: 'books', display: 'money',
    source: { kind: 'report', read: 'total', range: 'month', spec: base('revenue', { metric: { kind: 'sum', column: 'collected' } }) } },
  L({ key: 'monthly-goal', label: 'Monthly goal', description: 'Sold this month against the goal, in dollars, sales or both (the owner picks per role). Owners: the company goal from Settings → Goals, checked against the reps’ goals. Reps: their own goal.', group: 'Sales', audience: ['owner', 'sales'], money: null, requires: 'fullReports', display: 'count', loader: 'goals', measure: 'month' }),
  L({ key: 'profit-month', label: 'Profit and margin', description: 'Jobs finished this month: their price, job costs and profit before commission (the Jobs report); margin = profit ÷ sale price including sales tax. Jobs with no costs logged are left out and counted.', group: 'Money', audience: ['owner'], money: 'financials', requires: 'jobCosts', display: 'money', loader: 'profit', measure: 'month' }),
  L({ key: 'needs-you', label: 'Needs you today', description: 'The lists on Today with something in them, and how many: the same lists, counted.', group: 'Problems', audience: ['owner', 'office'], money: null, display: 'list', loader: 'needsYou', measure: 'today' }),
  L({ key: 'jobs-today', label: 'Jobs on the schedule today', description: 'Jobs on today’s schedule that are not finished or cancelled, including the second day of a crew booked over two days.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'count', loader: 'jobsBoard', measure: 'today' }),
  L({ key: 'jobs-done-week', label: 'Jobs finished this week', description: 'Jobs marked complete this week.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'count', goal: true, loader: 'jobsBoard', measure: 'doneWeek' }),
  L({ key: 'jobs-by-stage', label: 'Jobs by stage', description: 'Open jobs in each column of the job board.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'leaderboard', loader: 'jobsBoard', measure: 'stages' }),
  L({ key: 'my-appointments-today', label: 'Today’s appointments', description: 'Your appointments still ahead today (the list on Today).', group: 'Sales', audience: ['sales'], money: null, display: 'list', loader: 'sales', measure: 'apptsToday' }),
  { key: 'ops-overview', label: 'Operations overview', description: 'The operations dashboard: active jobs, open work orders, materials, jobs needing attention and recent orders. Money only for people who may see it.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'list', roleOnly: true,
    source: { kind: 'widget', widget: 'ops-dashboard' } },
  // Today's panels (owner decision 2026-12-22, from Evan's demo). Financial performance (on the Dashboard too since 2026-12-23, when
  // Nathan moved it off Today; drawn whole by the same component, the same money gate): sold / collected / gross profit by day against
  // the monthly goal, from the SAME specs as Sold this month, Collected this month and Profit and margin (lib/financial-performance-server.ts).
  L({ key: 'financial-performance', label: 'Financial performance', description: 'Sold, collected or gross profit over the week, month or quarter, against the monthly goal from Settings → Goals.', group: 'Money', audience: ['owner', 'office'], money: 'financials', display: 'money', todayPanel: true, loader: 'performance', measure: 'periods' }),
  // Operations pulse: today's work by status and the crew list, from Today's crews (lib/today-crews.ts). No money.
  L({ key: 'operations-pulse', label: 'Operations pulse', description: 'Today’s work by status (in progress, scheduled, needs a crew, done) and each crew’s booking: time, place, trade, crew.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'list', todayOnly: true, todayPanel: true, loader: 'pulse', measure: 'today' }),
  // Charts (2026-12-23, Nathan, from Evan's "Live analytics cockpit"): the job board drawn as a ring and a donut, from the SAME job
  // rows as Jobs by stage (lib/job-status.ts column rule, cancelled never counted). Tap a status or a slice: the jobs behind it.
  L({ key: 'production-progress', label: 'Production progress', description: 'Open jobs by stage, as on the job board, and jobs finished in the dates picked (this month when none). Tap a stage to see its jobs.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'chart', loader: 'jobsBoard', measure: 'progress' }),
  L({ key: 'work-distribution', label: 'Work distribution', description: 'Open jobs and jobs finished in the dates picked, by division (the company’s trades), plus service visits in those dates. Tap a division to see its work.', group: 'Work', audience: ['owner', 'office'], money: null, display: 'chart', loader: 'jobsBoard', measure: 'divisions' }),
  L({ key: 'deals-by-stage', label: 'Deals by stage', description: 'Open deals with no quote yet and open deals with a quote that is not signed (the pipeline’s Leads and Opportunities tabs). A salesperson sees their own.', group: 'Sales', audience: ['owner', 'sales'], money: null, display: 'leaderboard', loader: 'deals', measure: 'stages' }),

  { key: 'sold-by-rep-month', label: 'Sold this month by rep', description: 'Signed sales this calendar month for each salesperson (signed change orders included), biggest first. A salesperson sees their own row.', group: 'Leaderboards', audience: ['owner', 'sales'], money: 'own', display: 'leaderboard',
    source: { kind: 'report', read: 'groups', range: 'month', spec: base('sales', { groupBy: 'closer_user_id', metric: { kind: 'sum', column: 'amount' } }) } },

  // ── Leaderboards ─────────────────────────────────────────────────────────────────────────────────────────────
  { key: 'salespeople', label: 'Salespeople', description: 'Quotes won and dollars sold this week, per salesperson (one row per person, not per name). A salesperson sees their own row.', group: 'Leaderboards', audience: ['owner', 'sales'], money: 'own', display: 'leaderboard',
    source: { kind: 'report', read: 'groups', range: 'week', spec: base('sales', { groupBy: 'closer_user_id', metric: { kind: 'sum', column: 'amount' } }) } },
  L({ key: 'crews', label: 'Crews', description: 'Visits done, hours and skips this week, per crew. A crew lead sees their own crew. Never shows money.', group: 'Leaderboards', audience: ['owner', 'office', 'crew'], money: null, season: 'in', requires: 'servicePlans', display: 'leaderboard', loader: 'visits', measure: 'crews' }),
]

const BY_KEY = new Map(DASHBOARD_CARDS.map((c) => [c.key, c]))
export const dashboardCardByKey = (key: string): DashboardCard | undefined => BY_KEY.get(key)
export const DASHBOARD_CARD_KEYS: readonly string[] = DASHBOARD_CARDS.map((c) => c.key)
export const isClassicCard = (c: DashboardCard): boolean => c.source.kind === 'classic'
export const isDrawableCard = (c: DashboardCard): boolean => c.source.kind !== 'none'
/** A card that may be on the dashboard: drawable and not Today-only (the crew's "My day" list lives on Today; its loader still serves it through loadMyDayCards). */
export const isDashboardCard = (c: DashboardCard): boolean => isDrawableCard(c) && !c.todayOnly
/** A card the company's own card list may hold (the owner's editor): a dashboard card that is not role-dashboard-only. */
export const isCompanyListCard = (c: DashboardCard): boolean => isDashboardCard(c) && !c.roleOnly
export const CLASSIC_CARD_KEYS: readonly string[] = DASHBOARD_CARDS.filter(isClassicCard).map((c) => c.key)

/** The cards a company may put on its dashboard: its features on, a real source, and the classic family only for the classic dashboard. */
export function cardsOfferedTo(features: Pick<OrgFeatures, OrgFeature> | null | undefined, mode: 'classic' | 'cards'): DashboardCard[] {
  return DASHBOARD_CARDS.filter((c) => isCompanyListCard(c) && (mode === 'classic') === isClassicCard(c) && !cardFeatureOff(c, features))
}

/** `orgs.settings.dashboardCards.movedIn`: this card list was saved after Today's numbers moved here (2026-12-23), so it is drawn exactly as saved. */
export const MOVED_IN_KEY = 'movedIn'
export const savedSinceMove = (settings: unknown): boolean => asObject(asObject(settings)[DASHBOARD_CARDS_SETTINGS_KEY])[MOVED_IN_KEY] === true

export type SavedCard = { key: string; goal: number | null }
export type DashboardMode = 'classic' | 'cards'
export type ResolvedDashboard = { mode: DashboardMode; cards: SavedCard[]; custom: boolean }

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}
const goalOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_CARD_GOAL ? v : null)

/** Pure, tolerant read of what was stored: unknown / undrawable / duplicate keys are dropped, never thrown on. */
export function readSavedCards(settings: unknown): SavedCard[] | null {
  const raw = asObject(asObject(settings)[DASHBOARD_CARDS_SETTINGS_KEY]).cards
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  const out: SavedCard[] = []
  for (const item of raw.slice(0, MAX_DASHBOARD_CARDS)) {
    const o = asObject(item)
    const card = typeof o.key === 'string' ? BY_KEY.get(o.key) : undefined
    if (!card || !isCompanyListCard(card) || seen.has(card.key)) continue
    seen.add(card.key)
    out.push({ key: card.key, goal: card.goal ? goalOf(o.goal) : null })
  }
  return out.length ? out : null
}

/**
 * The dashboard a company has: its own saved list, else the profile's starting list (`profile.dashboard.cards`, null = classic).
 * A saved list is all classic cards (classic, sections on/off) or all new cards — never mixed (`readSavedCards` keeps the
 * kind of the FIRST card, so a hand-edited mixed list can't draw half of each).
 */
export function resolveDashboard(settings: unknown, profileCards: readonly string[] | null | undefined): ResolvedDashboard {
  const saved = readSavedCards(settings)
  if (saved) {
    const firstClassic = isClassicCard(BY_KEY.get(saved[0].key)!)
    const same = saved.filter((c) => isClassicCard(BY_KEY.get(c.key)!) === firstClassic)
    return { mode: firstClassic ? 'classic' : 'cards', cards: same, custom: true }
  }
  if (!profileCards) return { mode: 'classic', cards: CLASSIC_CARD_KEYS.map((key) => ({ key, goal: null })), custom: false }
  const keys = profileCards.filter((k) => { const c = BY_KEY.get(k); return !!c && isCompanyListCard(c) })
  return { mode: 'cards', cards: keys.map((key) => ({ key, goal: null })), custom: false }
}

/** What the owner's editor may send. Server-side validation (the route and the writer both use it). */
export function parseCardsInput(input: unknown, features: Pick<OrgFeatures, OrgFeature> | null | undefined): { ok: true; cards: SavedCard[] } | { ok: false; error: string } {
  const raw = asObject(input).cards
  if (!Array.isArray(raw)) return { ok: false, error: 'Send the list of cards' }
  if (raw.length === 0) return { ok: false, error: 'Keep at least one card' }
  if (raw.length > MAX_DASHBOARD_CARDS) return { ok: false, error: `At most ${MAX_DASHBOARD_CARDS} cards` }
  const seen = new Set<string>()
  const cards: SavedCard[] = []
  for (const item of raw) {
    const o = asObject(item)
    const key = typeof o.key === 'string' ? o.key : ''
    const card = BY_KEY.get(key)
    if (!card) return { ok: false, error: `Unknown card: ${key.slice(0, 40) || '(blank)'}` }
    if (!isCompanyListCard(card)) return { ok: false, error: `${card.label} is not a dashboard card` }
    if (cardFeatureOff(card, features)) return { ok: false, error: `${card.label} needs a feature your company has turned off` }
    if (seen.has(key)) return { ok: false, error: `${card.label} is listed twice` }
    seen.add(key)
    let goal: number | null = null
    if (o.goal !== undefined && o.goal !== null && o.goal !== '') {
      if (!card.goal) return { ok: false, error: `${card.label} has no goal` }
      goal = goalOf(o.goal)
      if (goal === null) return { ok: false, error: `${card.label}: the goal must be a number above 0` }
    }
    cards.push({ key, goal })
  }
  const classicCount = cards.filter((c) => isClassicCard(BY_KEY.get(c.key)!)).length
  if (classicCount !== 0 && classicCount !== cards.length) return { ok: false, error: 'Classic sections and cards cannot be mixed on one dashboard' }
  return { ok: true, cards }
}

export type DashboardViewer = {
  audiences: ReadonlySet<DashboardAudience>
  financials: boolean
  /** money:record (the job's books). Not company financials: profit, cost and pay stay behind `financials`. */
  books?: boolean
  /** May open Billing (the page's own gate). false = no tile links there. */
  opensBilling?: boolean
  /** The company's weekly work is quiet (lib/dashboard-cards-server.ts `detectOffSeason`). */
  offSeason?: boolean
}

/**
 * The cards this viewer may see, in the owner's order: features on, drawable, audience, money, season. Pure.
 * An owner sees the owner cards (health and leaks), not every role's cards; somebody holding reports:financials sees the
 * 'financials' and 'books' money cards whatever their audience (a 'books' card is also open to money:record in the billing audience).
 */
export function cardsForViewer(list: readonly SavedCard[], viewer: DashboardViewer, features: Pick<OrgFeatures, OrgFeature> | null | undefined): Array<{ card: DashboardCard; goal: number | null }> {
  const out: Array<{ card: DashboardCard; goal: number | null }> = []
  for (const s of list) {
    const card = BY_KEY.get(s.key)
    if (!card || !isDrawableCard(card)) continue
    if (cardFeatureOff(card, features)) continue
    if (card.money === 'financials' && !viewer.financials) continue
    if (card.money === 'books' && !viewer.financials && !viewer.books) continue
    // Off-season is the owner's and the office's view of the company; a crew or salesperson's own-day cards never swap.
    const offSeason = viewer.offSeason === true && (viewer.audiences.has('owner') || viewer.audiences.has('office'))
    if (card.season === 'in' && offSeason) continue
    if (card.season === 'off' && !offSeason) continue
    const inAudience = card.audience.some((a) => viewer.audiences.has(a)) || ((card.money === 'financials' || card.money === 'books') && viewer.financials)
    if (!inAudience) continue
    out.push({ card, goal: card.goal ? s.goal : null })
  }
  return out
}

/* ------------------------------------------------------------------------ *
 * What the page hands the client (serialisable).
 * ------------------------------------------------------------------------ */

export type TileData = {
  kind: 'tile'
  key: string
  label: string
  display: Exclude<CardDisplay, 'leaderboard' | 'list' | 'classic'>
  /** null = could not be loaded (shown as a dash, never a false 0). */
  value: number | null
  /** A second line, e.g. "of 30 scheduled" or the top skip reasons. */
  sub?: string
  /** Why there is no number (nothing to measure yet), said in words. Different from a failed read: that is a dash and nothing else. */
  unavailable?: string
  goal: number | null
  group?: CardGroup
  /** The page filters this card cannot honor, said in small text ("All divisions · This month"). Absent = it honors every active one. */
  filterNote?: string
  /** The page filters changed this number: a 0 is drawn as 0, never as "nothing yet". */
  filtered?: boolean
  /** The list behind this number is one this person may not open: a plain tile, no link. */
  noLink?: boolean
  /** Numbers behind the main one, drawn as bars (Profit and margin: price vs job costs). Same display rules as `value`. */
  parts?: Array<{ key: string; label: string; value: number | null; display: 'money' | 'count' | 'percent' }>
  /**
   * The same number over the same span one period earlier (Today's trend line: "▲ 12% vs Nov 1–21"), from the same report with
   * earlier bounds — never a second definition. Absent = no comparison was asked for or this card has none.
   */
  previous?: number | null
  /** What `previous` covers, said after the change ("vs Nov 1–21"). */
  vs?: string
  /** Dollars so far this month, a running total per company day (same report as `value`, grouped by day). Home screens' sparkline. */
  spark?: number[]
  /** Dashboard Profit card: margin (share of 1) for each of the last months; null = no costed job that month. */
  history?: Array<{ label: string; margin: number | null }>
  /** The company's margin target (percent), drawn as a line on that chart. Absent = none set. */
  target?: number | null
  /** Only people with reports:financials see this card: said on the card ("Owners only"). */
  ownersOnly?: boolean
  /**
   * An already-computed margin, as a share of 1 (the report's percent ÷ 100). Drawn as a dial.
   * Absent = no dial. null = the ratio could not be read (a dash, never a made-up 0).
   */
  dialShare?: number | null
}
export type LeaderboardData = {
  kind: 'leaderboard'
  key: string
  label: string
  columns: Array<{ key: string; label: string; format: 'count' | 'money' | 'hours' | 'percent' }>
  rows: Array<{ id: string; name: string; values: Array<number | null> }>
  empty: string
  failed: boolean
  group?: CardGroup
  filterNote?: string
  /** One-number tables drawn as filling bars (jobs by stage, unpaid by age) on the role dashboard. */
  bars?: boolean
}
export type ListRow = {
  id: string
  title: string
  detail: string
  /** A link to where the work is done (never to a customer's money for a viewer who can't see it). */
  href?: string
  tone?: 'warn'
  /** Needs you: how many are on that list (drawn as a counting number). */
  value?: number
  /** My day: this stop is finished or skipped. */
  done?: boolean
  /** My day: the stop's work-order id, for the clock-in button (only on stops still open). */
  clockStopId?: string
}
/** A short list: today's problems, my day, quotes waiting. `count` is the true total (the rows are capped). */
export type ListData = {
  kind: 'list'
  key: string
  label: string
  count: number
  sub?: string
  rows: ListRow[]
  empty: string
  failed: boolean
  /** My day with the company's time clock on: the day clock card (components/time/DayClockCard.tsx) sits above the stops. */
  clock?: boolean
  group?: CardGroup
  filterNote?: string
}
/**
 * The month's goal (role dashboards): sold so far against the goal, in dollars and / or number of sales (`goalType`, the owner's
 * choice per role). `reps` is the owner's check of the reps' goals against the company goal (owners and admins only).
 */
export type GoalData = {
  kind: 'goal'
  key: string
  label: string
  goalType: 'dollars' | 'sales' | 'both'
  /** null = this viewer may not see dollars (the sale amounts are fenced): the card shows sales only. */
  dollars: { value: number | null; goal: number | null } | null
  sales: { value: number | null; goal: number | null }
  /** Whose goal: the company's (owner) or the person's own (rep). */
  whose: 'company' | 'mine'
  reps?: { dollars: number | null; sales: number | null; people: number }
  /** Where the goal is typed in, for the people who may change it. */
  setHref?: string
  group?: CardGroup
  filterNote?: string
}
/** The team scoreboard, kept as a card on the role dashboards: drawn by the existing scoreboard, which loads its own numbers. */
export type ScoreboardData = { kind: 'scoreboard'; key: string; label: string; group?: CardGroup; filterNote?: string }
/** An existing screen drawn whole (role dashboards): the operations dashboard. It loads its own numbers. */
export type WidgetData = { kind: 'widget'; key: string; label: string; widget: 'ops-dashboard'; group?: CardGroup; filterNote?: string }
/**
 * A classic dashboard section kept on a role dashboard (no capability is lost when a classic company turns role dashboards on).
 * Every classic section the person keeps is drawn together by the existing classic dashboard (app/dashboard/DashboardClient.tsx,
 * `embedded`), in its own fixed order, where the first of them sits in the layout.
 */
export type ClassicData = { kind: 'classic'; key: string; label: string; section: ClassicSection; group?: CardGroup; filterNote?: string }
/** Operations pulse (Today): the donut's counts and Today's crews rows (capped; `total` is every row). */
export type PulseData = { kind: 'pulse'; key: string; label: string; rows: TodayCrewRow[]; total: number; counts: PulseCounts; /** An empty day: the next one with work (lib/today-crews.ts). */ next?: { day: string; line: string }; group?: CardGroup; filterNote?: string }
/** One record behind a chart's status or slice (a job or a visit), linking to where it is worked on. */
export type DrillRow = { id: string; title: string; detail: string; href: string | null }
/** One status (progress) or division (distribution): its count, and the first records behind it (`more` = how many are not listed). */
export type ChartSegment = { id: string; label: string; count: number; rows: DrillRow[]; more: number; /** Its color (lib/color-code.ts): the stage's status color or the trade's own. */ color?: string; /** Where every one of them is listed. */ allHref?: string }
/**
 * A chart card (2026-12-23): 'progress' = the open jobs as one stacked bar in the job board's stages, with the finished jobs as their
 * own number; 'distribution' = a donut of work by division with a legend. Every count is a count of rows the loader read.
 */
export type ChartData = {
  kind: 'chart'
  key: string
  label: string
  chart: 'progress' | 'distribution'
  /** What the chart counts, in one line. */
  sub: string
  /** The big number (in the donut's middle) and its small label. */
  center: { value: number | null; text: string }
  segments: ChartSegment[]
  /** Progress only: the jobs finished in the dates, apart from the open stages (not part of `total`). */
  finished?: ChartSegment
  total: number
  empty: string
  failed: boolean
  /** Distribution: the division the page filter picked (its slice is marked). */
  selected?: string | null
  group?: CardGroup
  filterNote?: string
}
export type { PerformanceData }
/** Weather and work: drawn whole by its own component, which loads its own data. */
export type WeatherData = { kind: 'weather'; key: string; label: string; group?: CardGroup; filterNote?: string }
export type CardData = TileData | LeaderboardData | ListData | GoalData | ScoreboardData | WidgetData | ClassicData | PulseData | PerformanceData | ChartData | WeatherData

export function formatCardValue(display: TileData['display'], value: number | null): string {
  if (value === null) return '—'
  if (display === 'money') return value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  if (display === 'percent') return `${Math.round(value)}%`
  return value.toLocaleString('en-US')
}

/**
 * "Unpaid and overdue" and "Done, not billed yet" read together (money owed, money not yet asked for): when either would be on the
 * top row, both are. Only when both cards are already there, so money access is decided where it always was. Pure.
 */
function owedBesideUnbilled(cards: readonly CardData[]): readonly CardData[] {
  const numbers = cards.filter((c) => c.kind === 'tile' && !c.parts)
  const owed = numbers.findIndex((c) => c.key === 'unpaid-overdue')
  const unbilled = numbers.findIndex((c) => c.key === 'unbilled-visits')
  if (owed < 0 || unbilled < 0) return cards
  const pair = [numbers[owed], numbers[unbilled]]
  const rest = cards.filter((c) => !pair.includes(c))
  const first = Math.min(owed, unbilled)
  // On the top row: from the earlier one's place, never so late that one falls off. Else: unbilled right after owed.
  const at = first < TICKER_MAX ? Math.min(first, TICKER_MAX - 2) : owed - (unbilled < owed ? 1 : 0)
  const before = rest.filter((c) => c.kind === 'tile' && !c.parts)[at]
  rest.splice(before ? rest.indexOf(before) : rest.length, 0, ...pair)
  return rest
}

/** The number row on top of the dashboard: the first four number cards in the owner's order. Each is shown ONCE (as a ticker, not again in the grid). */
export const TICKER_MAX = 4
export function splitTickers(all: readonly CardData[]): { tickers: TileData[]; rest: CardData[] } {
  const cards = owedBesideUnbilled(all)
  const tickers: TileData[] = []
  const rest: CardData[] = []
  for (const c of cards) {
    if (c.kind === 'tile' && !c.parts && tickers.length < TICKER_MAX) tickers.push(c)
    else rest.push(c)
  }
  return { tickers, rest }
}

/**
 * A company with nothing to show yet: every number is a real 0 (or "nothing to measure"), every list and table is empty, nothing
 * failed to load. The dashboard then says what to do next instead of drawing rows of zeros. Pure.
 */
export function dashboardIsEmpty(cards: readonly CardData[]): boolean {
  if (cards.length === 0) return false
  return cards.every((c) => {
    // Something last period (or in the last months) is a quiet month, not a new company.
    if (c.kind === 'tile') return (!c.unavailable ? c.value === 0 : c.value === null) && !c.previous && !c.spark?.some((v) => v !== 0) && !c.history?.some((m) => m.margin !== null)
    if (c.kind === 'leaderboard') return !c.failed && c.rows.length === 0
    if (c.kind === 'goal') return c.sales.value === 0 && (c.dollars === null || c.dollars.value === 0)
    if (c.kind === 'scoreboard' || c.kind === 'widget' || c.kind === 'classic' || c.kind === 'weather') return true
    if (c.kind === 'performance') return !!c.initial.series && !c.initial.truncated && c.initial.series.total === 0
    if (c.kind === 'pulse') return c.total === 0
    if (c.kind === 'chart') return !c.failed && c.total === 0 && !c.finished?.count
    return !c.failed && c.count === 0 && c.rows.length === 0
  })
}

/**
 * The company's own word for a job ("Project" for a builder) in what the cards say. Pure; a company whose word is "Job" gets the
 * cards back unchanged. Only the whole words job / jobs (any case) in the card's own words are replaced — never in rows, which carry customer and staff text.
 */
/** One card text in the company's words (job / jobs → its own word). Pure; also used for the role dashboard's "Add a card" list. */
export function sayDashboardWords(v: string, terms: { job: string; jobs: string }): string {
  if (terms.job === 'Job' && terms.jobs === 'Jobs') return v
  return v.replace(/\b(jobs?)\b/gi, (m) => {
    const plural = m.toLowerCase() === 'jobs'
    const word = plural ? terms.jobs : terms.job
    return m[0] === m[0].toUpperCase() ? word : word.toLowerCase()
  })
}

export function applyDashboardWords(cards: CardData[], terms: { job: string; jobs: string }): CardData[] {
  if (terms.job === 'Job' && terms.jobs === 'Jobs') return cards
  const say = (v: string): string => sayDashboardWords(v, terms)
  const opt = (v: string | undefined) => (v === undefined ? v : say(v))
  return cards.map((c): CardData => {
    if (c.kind === 'tile') return { ...c, label: say(c.label), ...(c.sub !== undefined ? { sub: say(c.sub) } : {}), ...(c.unavailable !== undefined ? { unavailable: say(c.unavailable) } : {}) }
    if (c.kind === 'leaderboard') return { ...c, label: say(c.label), empty: say(c.empty), columns: c.columns.map((x) => ({ ...x, label: say(x.label) })) }
    if (c.kind === 'chart') return { ...c, label: say(c.label), sub: say(c.sub), empty: say(c.empty), center: { ...c.center, text: say(c.center.text) }, segments: c.segments.map((x) => ({ ...x, label: say(x.label) })), ...(c.finished ? { finished: { ...c.finished, label: say(c.finished.label) } } : {}) }
    if (c.kind === 'goal' || c.kind === 'scoreboard' || c.kind === 'widget' || c.kind === 'classic' || c.kind === 'performance' || c.kind === 'pulse' || c.kind === 'weather') return { ...c, label: say(c.label) }
    return { ...c, label: say(c.label), empty: say(c.empty), sub: opt(c.sub) }
  })
}

/**
 * Which half-width cards would be left alone on their row (a whole-width card or the end comes next): they take the whole row, so the
 * page never has a hole in it. Plain number tiles (a quarter wide) end a run. Pure.
 */
export function loneHalves(cards: readonly CardData[]): Set<string> {
  const lone = new Set<string>()
  let run: string[] = []
  const end = () => { if (run.length % 2) lone.add(run[run.length - 1]); run = [] }
  for (const c of cards) {
    const half = c.kind === 'weather' || c.kind === 'chart' || c.kind === 'list' || c.kind === 'goal' || c.kind === 'performance' || (c.kind === 'tile' && !!c.parts) || (c.kind === 'leaderboard' && (c.bars === true || c.key === 'ar-aging'))
    if (half) run.push(c.key)
    else end()
  }
  end()
  return lone
}

/** The plain numbers after the four on top: drawn as rows of one quiet card, not as more tiles. A number with bars, a dial or a goal keeps its own card. Pure. */
export function splitPlainNumbers(cards: readonly CardData[]): { numbers: TileData[]; rest: CardData[] } {
  const numbers: TileData[] = []
  const rest: CardData[] = []
  for (const c of cards) {
    if (c.kind === 'tile' && !c.parts && c.goal === null && c.dialShare === undefined) numbers.push(c)
    else rest.push(c)
  }
  return { numbers, rest }
}

/**
 * Numbers with nothing in them yet, folded into ONE calm line instead of a dash and a sentence on every tile (Nathan 2026-12-23).
 * Empty = a real 0 with no earlier non-zero (never a failed read: that stays a dash on its own card), a number with nothing to
 * measure yet (`unavailable`), a chart with nothing counted, or a bar list with no rows. With a page filter on (`filtering`) nothing
 * is folded: 0 is then an answer, and each card says what it could not filter. Pure; order kept.
 */
export function foldEmptyCards(cards: readonly CardData[], filtering = false): { shown: CardData[]; empty: Array<{ key: string; label: string }> } {
  const shown: CardData[] = []
  const empty: Array<{ key: string; label: string }> = []
  if (filtering) return { shown: [...cards], empty }
  for (const c of cards) {
    const isEmpty =
      c.kind === 'tile' ? ((c.value === 0 && !c.previous) || (c.value === null && !!c.unavailable))
      : c.kind === 'chart' ? !c.failed && c.total === 0 && !c.finished?.count
      : c.kind === 'leaderboard' ? !!c.bars && !c.failed && c.rows.length === 0
      : false
    if (isEmpty) empty.push({ key: c.key, label: c.label })
    else shown.push(c)
  }
  return { shown, empty }
}
