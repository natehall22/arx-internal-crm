/**
 * The job page's tabs: the ONE map of what each is called and which one holds every deep link. Pure.
 *   Overview · Production · Materials & POs · Money · Files · Activity
 * The keys are the addresses that already exist (/ops/jobs/<id>/crews, /c/…/job/materials, ?tab=): Production is `crews`,
 * Activity is `notes`. Overview opens first; an address that names a tab, a spot (#anchor) or a "Fix it" key opens that one.
 */
import { crewLastDay } from '@/lib/job-trades'
import type { MaterialsStateKey } from '@/lib/job-materials-state'

export const JOB_TABS = ['overview', 'crews', 'materials', 'money', 'files', 'notes'] as const
export type JobTab = (typeof JOB_TABS)[number]

export const JOB_TAB_LABELS: Record<JobTab, string> = {
  overview: 'Overview',
  crews: 'Production',
  materials: 'Materials & POs',
  money: 'Money',
  files: 'Files',
  notes: 'Activity',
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
  'job-permit': 'crews',
  'job-schedule': 'crews',
  'materials-section': 'materials',
  'purchase-orders-section': 'materials',
  'funding-section': 'money',
  'payments-section': 'money',
  'invoices-section': 'money',
  'change-orders-section': 'money',
  'job-budget': 'money',
  'job-bills': 'money',
  'job-financials': 'money',
  'payroll-attribution-section': 'money',
  'billing-setup-section': 'money',
  'job-costs-ledger': 'money',
  'job-files-workspace-section': 'money', // the cost lines + receipts card (data health "Add costs")
  'job-costs-section': 'money',
  'job-files-section': 'files',
  'job-related-section': 'files',
  'completion-certificate-tools': 'files',
  // The addresses of the old one-page file and one-scroll job page.
  'sec-job': 'overview',
  'sec-money': 'money',
  'sec-files': 'files',
  'job-section-crews': 'crews',
  'job-section-materials': 'materials',
  'job-section-money': 'money',
  'job-section-files': 'files',
}

/** The tab to open for a URL hash: the listed anchor, else the tab of the block that contains it (`containerTab`), else null. */
export function jobTabForAnchor(hash: string, containerTab?: string | null): JobTab | null {
  const anchor = hash.replace(/^#/, '')
  if (!anchor) return null
  if (Object.prototype.hasOwnProperty.call(JOB_ANCHOR_TABS, anchor)) return JOB_ANCHOR_TABS[anchor]
  return isJobTab(containerTab) ? containerTab : null
}

/** "Fix it" (`?fix=<key>`, lib/needs-fix.ts): the tab holding each key's `data-fix` spot. Header spots need no tab. */
export const JOB_FIX_TABS: Record<string, JobTab> = {
  no_install_date: 'crews',
  install_past_due: 'crews',
  crew_past_due: 'crews',
  crew_not_done: 'crews',
  trade_done_no_photos: 'crews',
  permit_pending: 'crews',
  permit_reinspect: 'crews',
  permit_result: 'crews',
  permit_expiring: 'crews',
  materials_not_ordered: 'materials',
  materials_to_order: 'materials',
  awaiting_payment: 'money',
  collected_but_short: 'money',
  invoice_overdue: 'money',
  completed_no_costs: 'money',
  unreviewed_costs: 'money',
  no_signed_contract: 'money',
  missing_commission_base: 'money',
  commission_base_mismatch: 'money',
  sale_amount_mismatch: 'money',
  no_deal_linked: 'money',
  no_closer: 'money',
  no_setter: 'money',
  self_gen_setter_conflict: 'money',
}

/**
 * The tab an address asks for: a "Fix it" key, else a #anchor, else `?tab=`, else null (the caller's own start).
 * `claim:<id>` (insurance) is on Money.
 */
export function jobTabFromAddress(search: string, hash: string): JobTab | null {
  const q = new URLSearchParams(search)
  const fix = q.get('fix')
  if (fix) {
    if (fix.startsWith('claim:')) return 'money'
    if (Object.prototype.hasOwnProperty.call(JOB_FIX_TABS, fix)) return JOB_FIX_TABS[fix]
  }
  const byHash = jobTabForAnchor(hash)
  if (byHash) return byHash
  const tab = q.get('tab')
  return isJobTab(tab) ? tab : null
}

export type JobStateInput = {
  jobStatus: string
  materialsKey: MaterialsStateKey
  trades: Array<{ status: string; scheduled_date: string | null; install_days: number | string | null }>
  todayYmd: string
  /** Cents still owed (contract minus payments); null when unknown or the viewer cannot see money. */
  balanceOwedCents: number | null
  /** false = no materials-ordering step: the Materials tab never asks for attention. Left out = true. */
  materialsStep?: boolean
}

const NEEDS_MATERIALS = new Set(['sold', 'materials', 'scheduled', 'in_progress'])

/** Which tabs show a "needs you" dot. */
export function tabsNeedingAttention(i: JobStateInput): JobTab[] {
  const out: JobTab[] = []
  if (i.materialsStep !== false && NEEDS_MATERIALS.has(i.jobStatus) && (i.materialsKey === 'not_ordered' || i.materialsKey === 'partial')) out.push('materials')
  // A finished job's crews are history, whatever their rows still say.
  if (i.jobStatus !== 'complete' && i.jobStatus !== 'collected' && i.trades.some((t) => t.status !== 'cancelled' && t.status !== 'completed' && (crewLastDay(t) ?? '9999') < i.todayYmd)) out.push('crews')
  if (i.jobStatus === 'complete' && (i.balanceOwedCents ?? 0) > 0) out.push('money')
  return out
}

export type NextStepInput = JobStateInput & {
  /** false = the paid-in-full rule says no, even with nothing owed yet (hours or lot work not billed, no price). Left out = unknown. */
  paidInFull?: boolean
  /** Tabs this viewer may open (Money is left out without job-money access). */
  allowed: ReadonlyArray<JobTab>
}
export type JobNext = { text: string; /** Fewer words for a phone header. */ short?: string; tab: JobTab | null; done: boolean }

/** The ONE next thing on this job, in words, and the tab that does it. Same rules as the attention dots above. */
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
