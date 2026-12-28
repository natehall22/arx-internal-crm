/**
 * The job page's five tabs and which one opens first. Pure.
 *   Crews · Materials · Money · Notes · Files
 * Default = the next thing that needs doing, else the tab this person used last, else Crews:
 *   1. materials not (fully) sent on a job that still needs them  -> Materials
 *   2. a crew's last day has passed and it is not done            -> Crews
 *   3. the job is finished and money is still owed                -> Money
 */
import { crewLastDay } from '@/lib/job-trades'
import type { MaterialsStateKey } from '@/lib/job-materials-state'

export const JOB_TABS = ['crews', 'materials', 'money', 'notes', 'files'] as const
export type JobTab = (typeof JOB_TABS)[number]

export const JOB_TAB_LABELS: Record<JobTab, string> = {
  crews: 'Crews',
  materials: 'Materials',
  money: 'Money',
  notes: 'Notes',
  files: 'Files',
}

export function isJobTab(v: unknown): v is JobTab {
  return (JOB_TABS as readonly string[]).includes(String(v))
}

/**
 * Deep links into the job page (`/ops/jobs/<id>#<anchor>`): which tab holds each anchor. Every producer of such a link
 * (jobHref in lib/data-health.ts, the board, install schedule, work orders, all work, the certificate link) must use an
 * anchor listed here — `job-tabs-anchors.test.ts` fails otherwise. An anchor not listed falls back to the tab whose block
 * contains the element (`data-job-tab` on every tab block).
 */
export const JOB_ANCHOR_TABS: Record<string, JobTab> = {
  'job-trades': 'crews',
  'materials-section': 'materials',
  'payments-section': 'money',
  'invoices-section': 'money',
  'payroll-attribution-section': 'money',
  'billing-setup-section': 'money',
  'job-costs-ledger': 'money',
  'job-files-workspace-section': 'money', // the cost lines + receipts card (data health "Add costs")
  'job-costs-section': 'money',
  'job-files-section': 'files',
  'completion-certificate-tools': 'files',
}

/** The tab to open for a URL hash: the listed anchor, else the tab of the block that contains it (`containerTab`), else null. */
export function jobTabForAnchor(hash: string, containerTab?: string | null): JobTab | null {
  const anchor = hash.replace(/^#/, '')
  if (!anchor) return null
  if (Object.prototype.hasOwnProperty.call(JOB_ANCHOR_TABS, anchor)) return JOB_ANCHOR_TABS[anchor]
  return isJobTab(containerTab) ? containerTab : null
}

export type DefaultTabInput = {
  jobStatus: string
  materialsKey: MaterialsStateKey
  trades: Array<{ status: string; scheduled_date: string | null; install_days: number | string | null }>
  todayYmd: string
  /** Cents still owed (contract minus payments); null when unknown or the viewer cannot see money. */
  balanceOwedCents: number | null
  /** Tabs this viewer may open (Money is hidden without job-money access). */
  allowed: ReadonlyArray<JobTab>
  lastTab?: string | null
  /** false = no materials-ordering step: the Materials tab never asks for attention or opens by default. Left out = true. */
  materialsStep?: boolean
}

const NEEDS_MATERIALS = new Set(['sold', 'materials', 'scheduled', 'in_progress'])

export function pickDefaultJobTab(i: DefaultTabInput): JobTab {
  const ok = (t: JobTab) => i.allowed.includes(t)
  if (i.materialsStep !== false && ok('materials') && NEEDS_MATERIALS.has(i.jobStatus) && (i.materialsKey === 'not_ordered' || i.materialsKey === 'partial')) return 'materials'
  const live = i.trades.filter((t) => t.status !== 'cancelled')
  const overdue = live.some((t) => {
    const last = crewLastDay(t)
    return t.status !== 'completed' && !!last && last < i.todayYmd
  })
  // A finished job's next step is the money (jobNextStep), even with a crew row nobody ticked off: the dot still says so.
  if (ok('crews') && overdue && i.jobStatus !== 'cancelled' && i.jobStatus !== 'on_hold' && i.jobStatus !== 'complete') return 'crews'
  if (ok('money') && i.jobStatus === 'complete' && (i.balanceOwedCents ?? 0) > 0) return 'money'
  if (i.lastTab && isJobTab(i.lastTab) && ok(i.lastTab)) return i.lastTab
  return ok('crews') ? 'crews' : i.allowed[0] ?? 'crews'
}

/** Which tabs show a "needs you" dot. */
export function tabsNeedingAttention(i: Omit<DefaultTabInput, 'allowed' | 'lastTab'>): JobTab[] {
  const out: JobTab[] = []
  if (i.materialsStep !== false && NEEDS_MATERIALS.has(i.jobStatus) && (i.materialsKey === 'not_ordered' || i.materialsKey === 'partial')) out.push('materials')
  if (i.trades.some((t) => t.status !== 'cancelled' && t.status !== 'completed' && (crewLastDay(t) ?? '9999') < i.todayYmd)) out.push('crews')
  if (i.jobStatus === 'complete' && (i.balanceOwedCents ?? 0) > 0) out.push('money')
  return out
}

/** The job page is one scroll of these sections; this is each one's place (a block sits at its section's base + its own number). */
export const JOB_SECTION_BASE: Record<JobTab, number> = { crews: 100, materials: 200, money: 300, notes: 500, files: 400 }

/** Section titles on the one-scroll job page (the words the owner chose; the tab names above stay for deep links). */
export const JOB_SECTION_TITLES: Record<Exclude<JobTab, 'notes'>, string> = {
  crews: 'Schedule & crews',
  materials: 'What’s needed',
  money: 'Money',
  files: 'Files',
}

export type NextStepInput = Omit<DefaultTabInput, 'allowed' | 'lastTab'> & {
  /** false = the paid-in-full rule says no, even with nothing owed yet (hours or lot work not billed, no price). Left out = unknown. */
  paidInFull?: boolean
  /** Sections this viewer may open (Money is left out without job-money access). */
  allowed: ReadonlyArray<JobTab>
}
export type JobNext = { text: string; /** Fewer words for a phone header. */ short?: string; tab: JobTab | null; done: boolean }

/** The ONE next thing on this job, in words, and the section that does it. Same rules as the default tab / attention dots above. */
export function jobNextStep(i: NextStepInput): JobNext {
  const ok = (t: JobTab) => i.allowed.includes(t)
  if (i.jobStatus === 'cancelled') return { text: 'This job was cancelled.', tab: null, done: true }
  if (i.jobStatus === 'collected') return { text: 'Closed out. Nothing left to do.', tab: null, done: true }
  if (i.jobStatus === 'on_hold') return { text: 'On hold. Resume it when the customer is ready.', tab: null, done: false }
  const live = i.trades.filter((t) => t.status !== 'cancelled')
  if (i.materialsStep !== false && ok('materials') && NEEDS_MATERIALS.has(i.jobStatus) && (i.materialsKey === 'not_ordered' || i.materialsKey === 'partial')) {
    return { text: i.materialsKey === 'partial' ? 'Finish ordering materials' : 'Order materials', tab: 'materials', done: false }
  }
  const late = i.jobStatus !== 'complete' && live.some((t) => t.status !== 'completed' && (crewLastDay(t) ?? '9999') < i.todayYmd)
  if (late && ok('crews')) return { text: 'A crew’s day has passed: mark it done or move it', tab: 'crews', done: false }
  if (['sold', 'materials'].includes(i.jobStatus) && ok('crews') && !live.some((t) => t.scheduled_date)) return { text: 'Schedule the crew', tab: 'crews', done: false }
  if (i.jobStatus === 'complete') {
    if (ok('money') && (i.balanceOwedCents ?? 0) > 0) return { text: 'Collect the balance', tab: 'money', done: false }
    if (ok('money') && i.balanceOwedCents !== null) {
      return i.paidInFull === false
        ? { text: 'Finished, but not fully billed. Check the money.', tab: 'money', done: false }
        : { text: 'Paid in full: close it out', tab: 'money', done: false }
    }
    // Money is not this viewer's to see (or not loaded yet): say what the button beside these words does.
    return { text: 'Finished. Mark it collected once it is paid.', tab: null, done: false }
  }
  if (i.jobStatus === 'in_progress') return { text: 'Crew is working. Mark the job complete when it is done.', short: 'Crew is working', tab: ok('crews') ? 'crews' : null, done: false }
  return { text: 'Nothing is waiting on you.', tab: null, done: false }
}
