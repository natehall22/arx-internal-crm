/**
 * The pay sheet: one page-set per person for a pay week, the document owners hand out ("customer, address, pay type, amount, running
 * total, total to pay"). ONE model (`buildPaySheet`, pure) feeds the PDF (lib/pdf/payroll-person-sheet.ts) so what is printed is what
 * the screen shows. A locked week is read from its stored lines (loadPayWeek never recalculates an approved week); an open week is a
 * PREVIEW and says so on the page. No percentages or math unless the company turned `showMath` on. Looks (colors) and the plain-word
 * pay-type labels are per company, in `orgs.settings.paySheet`; nothing about any one company is in code.
 */
import type { PayWeek, PayWeekLine, PayWeekPerson } from '@/lib/payroll-pay-week'
import { hasAdvanceBack, payTaxLine, payTotalWord, type PaidAs } from '@/lib/paid-as'
import { payoutRoleWord } from '@/lib/payroll-role-words'

export const PAY_SHEET_SETTINGS_KEY = 'paySheet'

/** The street part of an address (before the first comma). */
export const streetOf = (a: string | null | undefined): string | undefined => (a ? a.split(',')[0].trim() || undefined : undefined)

/**
 * THE label of a pay line that is tied to a job: "26-0037 · Jane Smith · 9917 Brigstock Ct" (job number, customer, street only: no city, state,
 * zip or country). Used by the Pay this week screen, the pay sheet and the pay statement, so they can never read differently. A missing piece
 * is left out; nothing but the job's own facts goes in (never a typed reason). '' when there is nothing to name. Pure.
 */
export function jobLineLabel(j: { jobNumber?: string | null; customer?: string | null; address?: string | null }): string {
  return [j.jobNumber, j.customer, streetOf(j.address)].map((x) => (x ?? '').trim()).filter(Boolean).join(' · ')
}

export type PaySheetColors = { primary: string; accent: string; text: string; light: string }
export type PaySheetSettings = { colors: PaySheetColors; showMath: boolean; /** pay-type key (a payout role like `sales_rep`, or Hourly / Units / Minimum / Bonus / Adjustment / advance) -> the words on the sheet */ labels: Record<string, string> }

/** Neutral until a company sets its own (colors are brand values the owner saves; never typed in code). */
export const DEFAULT_PAY_SHEET: PaySheetSettings = { colors: { primary: '#222222', accent: '#555555', text: '#111111', light: '#F2F2F2' }, showMath: false, labels: {} }

const HEX = /^#[0-9a-fA-F]{6}$/

/** Tolerant reader of `orgs.settings.paySheet`: anything malformed falls back to the neutral value for that field. */
export function readPaySheetSettings(settings: unknown): PaySheetSettings {
  const raw = settings && typeof settings === 'object' ? ((settings as Record<string, unknown>)[PAY_SHEET_SETTINGS_KEY] as Record<string, unknown> | undefined) : undefined
  const c = (raw?.colors ?? {}) as Record<string, unknown>
  const hex = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d)
  const labels: Record<string, string> = {}
  const rawLabels = raw?.labels && typeof raw.labels === 'object' ? (raw.labels as Record<string, unknown>) : {}
  for (const [k, v] of Object.entries(rawLabels)) if (/^[a-z_]{1,40}$/i.test(k) && typeof v === 'string' && v.trim() && v.trim().length <= 60) labels[k] = v.trim()
  return { colors: { primary: hex(c.primary, DEFAULT_PAY_SHEET.colors.primary), accent: hex(c.accent, DEFAULT_PAY_SHEET.colors.accent), text: hex(c.text, DEFAULT_PAY_SHEET.colors.text), light: hex(c.light, DEFAULT_PAY_SHEET.colors.light) }, showMath: raw?.showMath === true, labels }
}

/** The plain words for a line's pay type; a company's own label wins. */
const DEFAULT_LABELS: Record<string, string> = {
  sales_rep: 'Sales Commission',
  owner: 'Sales Commission',
  setter: 'Setter Commission',
  inspector: 'Inspection Commission',
  self_gen: 'Self-Generated Sales Commission',
  Hourly: 'Hourly Pay',
  Units: 'Per-Unit Pay',
  Minimum: 'Weekly Minimum',
  Bonus: 'Bonus',
  fix: 'Adjustment',
  // A fix tied to a job. "Withholding" for money taken back is the owner's own word (2026-12-03) and can read like tax: change it HERE only.
  job_fix: 'Commission',
  job_take_back: 'Withholding',
  balance: 'Balance Carried Over',
  advance: 'Advance',
  advance_recovery: 'Advance Repaid',
  recurring_commission: 'Recurring Commission',
  // Pay statement words (Nathan 2026-12-17, legal): reps and staff never read "chargeback". Display only; code names stay.
  statement_commission: 'Commission advance',
  commission_adjustments: 'Commission adjustments',
  commission_adjustment: 'Commission adjustment',
  advance_recovered: 'Advance recovered',
}

/** A pay-document word by key: the company's own label (`orgs.settings.paySheet.labels`) wins, else the default above. Pure. */
export function payWord(key: string, labels: Record<string, string> = {}): string {
  return labels[key] ?? DEFAULT_LABELS[key] ?? titleCase(key.replace(/_/g, ' '))
}
const titleCase = (s: string) => s.replace(/\b\w/g, (m) => m.toUpperCase())

export function payTypeKey(l: PayWeekLine): string {
  if (l.kind === 'Commission') return l.roleKey ?? l.participantRole ?? 'sales_rep'
  if (l.kind === 'Adjustment') return l.adjustmentKind ?? 'fix'
  return l.kind
}

export function payTypeLabel(l: PayWeekLine, labels: Record<string, string>): string {
  const key = payTypeKey(l)
  // A recurring line that takes money back (a refund) reads "Commission adjustment" (rep-facing wording rule, 2026-12-17), even when the company renamed
  // "Recurring Commission"; the company's own 'commission_adjustment' word still wins (payWord).
  if (l.kind === 'Adjustment' && l.adjustmentKind === 'recurring_commission' && l.amount < 0) return payWord('commission_adjustment', labels)
  if (labels[key]) return labels[key]
  if (l.kind === 'Adjustment' && l.adjustmentKind === 'recurring_commission' && l.recurringRole === 'setter') return labels.recurring_commission_setter ?? 'Recurring Setter Commission' // roofing-ok: setter is a sales role in every industry
  if (l.kind === 'Adjustment') return adjustmentPayTypeLabel({ kind: l.adjustmentKind ?? 'fix', jobId: l.jobId, amount: l.amount }, labels)
  if (l.kind === 'Bonus' && l.what && l.what !== 'Bonus') return titleCase(l.what)
  return DEFAULT_LABELS[key] ?? titleCase(payoutRoleWord(key))
}

/**
 * The plain words for an adjustment (a payroll_adjustments row, or a pay-week Adjustment line). THE one rule, shared by the pay sheet and
 * the pay statement summary: a fix tied to a job is that job's commission, or a Withholding when it takes money back (Nathan); one with no job is a plain adjustment, or a
 * correction when it takes money back; the weekly-minimum top-up keeps its own name. A company's own label for the kind wins.
 */
export function adjustmentPayTypeLabel(a: { kind: string; jobId?: string | null; amount: number }, labels: Record<string, string>): string {
  const key = a.kind === 'weekly_minimum' ? 'Minimum' : a.kind || 'fix'
  if (labels[key]) return labels[key]
  if (a.jobId && !SYSTEM_ADJUSTMENTS.has(a.kind)) return payWord(a.amount < 0 ? 'job_take_back' : 'job_fix', labels)
  if (key === 'fix' && a.amount < 0) return 'Correction'
  return DEFAULT_LABELS[key] ?? titleCase(payoutRoleWord(key))
}

/**
 * What stands in the Customer column of a line with no job: the first plain phrase of its reason, with any rate or dollar figure left
 * out (the sheet shows no math unless the company turned it on) and cut to fit. Never blank for a line that has any words at all.
 */
export function shortReason(reason: string | null | undefined, fallback = ''): string {
  const parts = String(reason ?? '').split(/[,;]| [-–—] /).map((x) => x.trim())
  const first = parts.find((x) => x && !/[%$]/.test(x)) ?? ''
  const text = first.replace(/^(one-off|fix|adjustment)\s*:\s*/i, '').trim() || first
  const out = text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text
  return out || fallback
}

/** Lines the system writes itself: their reason is a sentence with figures, so the column says what the line is. */
export const SYSTEM_ADJUSTMENTS = new Set(['advance', 'advance_recovery', 'balance'])

/** Adjustments whose reason is the system's commission / minimum MATH (rates, paid bases, dollar figures): show-math-only, like commission math. */
export const MATH_ADJUSTMENTS = new Set(['weekly_minimum', 'commission_change', 'recurring_commission'])

/** A fix / withholding / one-off typed by the office (not a system line, not a math line). */
export const isTypedAdjustmentKind = (kind: string | null | undefined): boolean => !SYSTEM_ADJUSTMENTS.has(kind ?? '') && !MATH_ADJUSTMENTS.has(kind ?? '')

/**
 * THE rule for whether an employee sees the office's reason on an adjustment line (pay sheet Notes, pay statement, My pay, the statement API).
 * Nathan, 2026-12-03: employees see what a line is AND why, so the typed reason of a fix / withholding is ALWAYS visible, whatever "show math"
 * says. "Show math" keeps governing commission math (rates, dollar figures) and the math adjustments (`MATH_ADJUSTMENTS`: weekly minimum, commission change). System lines (advance, balance)
 * keep their own sentence, which was never hidden. Do not re-implement this test anywhere: call it.
 */
export function adjustmentReasonVisible(kind: string | null | undefined, showMath: boolean): boolean {
  return isTypedAdjustmentKind(kind) || SYSTEM_ADJUSTMENTS.has(kind ?? '') || showMath
}

export type PaySheetRow = { customer: string; address: string; /** `jobLineLabel` of a line tied to a job ('' otherwise): what the sheet prints in its first column. */ job?: string; payType: string; amount: number; running: number; math?: string }
export type PaySheet = {
  person: string
  payDate: string
  weekStart: string
  weekEnding: string
  rows: PaySheetRow[]
  /** What the check pays (never below $0). */
  total: number
  /** Set when the lines add to less than $0: that much is carried to next week. */
  carried: number
  preview: boolean
  showMath: boolean
  /** Employee copy (pay preview email): no customer, street, office reason or commission math; job number only. */
  employeeCopy?: boolean
  /** Set for a contractor or an employee (lib/paid-as.ts): what is true about tax on this sheet. Absent when nobody said how they are paid. */
  taxLine?: string
  /** The word beside the total when it is not "Total to pay" (an employee's total is before taxes). */
  totalWord?: string
  /** One line per fix / withholding with a typed reason ("26-0037 · Withholding: …"). Printed always, whatever show math says (Nathan, 2026-12-03); commission math stays show-math-only. Absent when there are none. */
  notes?: string[]
}

/** One person's sheet from the week's own lines. Pure. A zero line is left off; the running total follows the line order. */
export function buildPaySheet(week: Pick<PayWeek, 'state' | 'period'>, p: PayWeekPerson, settings: Pick<PaySheetSettings, 'labels' | 'showMath'>, opts: { employeeCopy?: boolean; paidAs?: PaidAs | null } = {}): PaySheet {
  // Employee copy (pay preview emails leave the CRM): same lines and totals, but no customer, street, office reason or math that can
  // carry a job's price (commission base); only an hourly line keeps its own hours × rate when the company shows math.
  const emp = opts.employeeCopy === true
  const advanceBack = hasAdvanceBack(p.lines)
  const taxLine = payTaxLine(opts.paidAs, advanceBack)
  const totalWord = payTotalWord(opts.paidAs, '', advanceBack)
  let running = 0
  const rows: PaySheetRow[] = []
  const notes: string[] = []
  for (const l of p.lines) {
    if (Math.round(l.amount * 100) === 0) continue
    running = Math.round((running + l.amount) * 100) / 100
    // A line tied to a job names its customer and street; one with no job says what it is for, so no row is left blank.
    const payType = payTypeLabel(l, settings.labels)
    if (emp) {
      const job = l.jobId && l.jobNumber ? `Job ${l.jobNumber}` : ''
      const what = job ? '' : l.kind === 'Adjustment' && SYSTEM_ADJUSTMENTS.has(l.adjustmentKind ?? '') ? l.what : payType
      rows.push({ customer: what, address: '', ...(job ? { job } : {}), payType, amount: l.amount, running, ...(settings.showMath && l.kind === 'Hourly' && l.math ? { math: l.math } : {}) })
      continue
    }
    const customer = l.customer || (l.kind === 'Adjustment' && !l.address ? (SYSTEM_ADJUSTMENTS.has(l.adjustmentKind ?? '') ? l.what : settings.showMath ? shortReason(l.math, payType) : payType) : '')
    const job = l.jobId ? jobLineLabel(l) : ''
    const reason = l.kind === 'Adjustment' && isTypedAdjustmentKind(l.adjustmentKind) ? (l.math ?? '').trim() : ''
    if (reason) notes.push(`${[l.jobNumber, payType].filter(Boolean).join(' · ')}: ${reason}`)
    rows.push({ customer, address: l.address ?? (l.kind === 'Commission' ? l.what : ''), ...(job ? { job } : {}), payType, amount: l.amount, running, ...(settings.showMath && l.math ? { math: l.math } : {}) })
  }
  return { person: p.name, payDate: week.period.payDate, weekStart: week.period.weekStart, weekEnding: week.period.weekEnding, rows, total: p.total, carried: p.raw < 0 ? Math.round(-p.raw * 100) / 100 : 0, preview: week.state !== 'approved', showMath: settings.showMath, ...(emp ? { employeeCopy: true } : {}), ...(taxLine ? { taxLine } : {}), ...(totalWord ? { totalWord } : {}), ...(notes.length ? { notes } : {}) }
}

/** First_Last_Pay_Sheet_YYYY-MM-DD.pdf (the pay date). */
export function paySheetFilename(name: string, payDate: string): string {
  const base = name.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Pay'
  return `${base}_Pay_Sheet_${payDate}.pdf`
}
