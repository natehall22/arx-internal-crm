/**
 * Pay preview (Nathan, 2026-12-22) — the pure half, client-safe: the version of one person's pay, the email words, and the owner's
 * "send automatically" setting. The send itself is `sendPayPreviews` (lib/payroll-pay-preview-email.ts).
 *
 * A preview goes to ONE person and holds only their own pay: the week, their hours by day (job time, paid drive, lunch), regular /
 * overtime, each of their pay lines (the week's own lines from `loadPayWeek`, the PAY_LINE_SOURCES definition; nothing re-added)
 * and their total. Line words are fixed per kind (+ the job number): a line's `math` can carry a job's commission base and an
 * adjustment's reason is office text, so neither is ever put in the email body. The attached pay sheet (the existing person-facing
 * renderer, the company's own "show math" choice) carries the detail.
 */
import { formatDate, formatDateWeekday } from '@/lib/format'
import { formatPayrollMoney } from '@/lib/payroll-format'
import type { PayWeekLine, PayWeekPerson } from '@/lib/payroll-pay-week'
import type { PaidDay } from '@/lib/time-tracking'

export const PAY_PREVIEW_SETTINGS_KEY = 'payPreview'

/** 32-bit FNV-1a, two seeds: the same answer in the browser and on the server (no crypto needed: this is a change detector). */
function fnv(text: string, seed: number): string {
  let h = seed >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * The version of one person's pay this week: changes whenever any of their pay lines, their hours or their total changes. Built from
 * an explicit field list (never JSON of the whole object), so the screen (PayWeekClient's week) and the send agree. Pure.
 */
export function payPreviewVersion(person: Pick<PayWeekPerson, 'total' | 'raw' | 'hours' | 'lines'>): string {
  const parts = [
    person.total,
    person.raw,
    person.hours ? `${person.hours.regular}/${person.hours.overtime}` : '-',
    ...person.lines.map((l) => [l.kind, l.what, l.math, l.amount, l.jobId ?? '', l.adjustmentId ?? '', l.adjustmentKind ?? ''].join('|')),
  ].join('\n')
  return `${fnv(parts, 0x811c9dc5)}${fnv(parts, 0x01234567)}`
}

/** The email ledger key of one person's preview of one week at one version: a double tap / retry sends once; a change sends again. */
export function payPreviewKey(periodId: string, userId: string, version: string): string {
  return `pay_preview:${periodId}:${userId}:${version}`
}
export const payPreviewKeyPrefix = (periodId: string) => `pay_preview:${periodId}:`

/** Who gets a preview: people with at least one pay line this week. Pure. */
export function previewPeople<P extends Pick<PayWeekPerson, 'lines'>>(people: P[]): P[] {
  return people.filter((p) => p.lines.length > 0)
}

/** The fixed words of a pay line in the email (never `math`, never an adjustment's reason). Pure. */
export function previewLineLabel(line: Pick<PayWeekLine, 'kind' | 'what' | 'jobNumber' | 'adjustmentKind'>): string {
  const job = line.jobNumber ? ` · Job ${line.jobNumber}` : ''
  switch (line.kind) {
    case 'Commission':
      return `Commission${job}`
    case 'Hourly':
      return 'Hourly pay'
    case 'Units':
      return 'Per-unit pay'
    case 'Minimum':
      return 'Weekly minimum'
    case 'Bonus':
      return 'Bonus'
    case 'Adjustment':
      // `what` here is one of the fixed adjustment words (ADJUSTMENT_WORDS / "Commission adjustment"), never typed text.
      return `${line.what || 'Fix'}${job}`
    default:
      return 'Pay'
  }
}

const hours = (seconds: number) => (Math.round((seconds / 3600) * 100) / 100).toFixed(2)
// Bare calendar days (company-zone dates already): never zone-shifted.
const dayWords = (ymd: string) => formatDateWeekday(ymd)
const longDate = (ymd: string) => formatDate(ymd)

export function payPreviewSubject(input: { weekStart: string; weekEnding: string; updated: boolean; companyName: string }): string {
  const what = input.updated ? 'Updated pay preview' : 'Pay preview'
  return `${what}: ${longDate(input.weekStart)} – ${longDate(input.weekEnding)}${input.companyName ? ` · ${input.companyName}` : ''}`
}

/**
 * The email body (plain text, short). Only this person's own numbers. `days` = their clocked time by day (company zone), empty when
 * the company does not use the time clock. Pure.
 */
export function payPreviewBody(input: {
  person: Pick<PayWeekPerson, 'name' | 'total' | 'raw' | 'hours' | 'lines'>
  weekStart: string
  weekEnding: string
  payDate: string
  days: PaidDay[]
  updated: boolean
  sheetAttached: boolean
  companyName: string
  canReply: boolean
  /** The tax line of their attached sheet, when somebody said how they are paid. */
  taxLine?: string
}): string {
  const p = input.person
  const first = (p.name || '').trim().split(/\s+/)[0] || 'there'
  const lines: Array<string | null> = [
    `Hi ${first},`,
    '',
    input.updated ? 'Your pay preview changed. This replaces the earlier one.' : null,
    `Here is a preview of your pay for ${longDate(input.weekStart)} – ${longDate(input.weekEnding)}.`,
    'Preview, not final: it can still change before payroll is approved.',
    `Payday: ${longDate(input.payDate)}`,
    '',
  ]
  if (input.days.length) {
    lines.push('Hours by day')
    for (const d of input.days) {
      const bits = [`job ${hours(d.jobSeconds)} h`]
      if (d.driveSeconds > 0) bits.push(`paid drive ${hours(d.driveSeconds)} h`)
      if (d.breakSeconds > 0) bits.push(`lunch ${hours(d.breakSeconds)} h (not paid)`)
      lines.push(`${dayWords(d.day)}: ${hours(d.paidSeconds)} h paid (${bits.join(', ')})`)
    }
    lines.push('')
  }
  if (p.hours) {
    lines.push(`Regular: ${p.hours.regular.toFixed(2)} h · Overtime: ${p.hours.overtime.toFixed(2)} h`, '')
  }
  lines.push('Pay')
  for (const l of p.lines) lines.push(`${previewLineLabel(l)}: ${formatPayrollMoney(l.amount)}`)
  lines.push(`Total: ${formatPayrollMoney(p.total)}`)
  if (input.taxLine) lines.push(input.taxLine)
  if (p.raw < 0) lines.push(`(${formatPayrollMoney(p.raw)} carries to next week)`)
  lines.push('')
  if (input.sheetAttached) lines.push('Your pay sheet is attached.')
  lines.push(input.canReply ? 'Something look wrong? Reply to this email.' : 'Something look wrong? Tell your crew lead or the office.')
  lines.push('', input.companyName)
  return lines.filter((l): l is string => l !== null).join('\n')
}

// ── Owner setting: "Send pay previews automatically on <weekday> <time>" ──────────────────────────────────────────────────────

export type PayPreviewSchedule = {
  auto: boolean
  /** 0 = Sunday … 6 = Saturday, company time zone. */
  weekday: number
  /** Hour of the day, 0–23, company time zone (the run is hourly). */
  hour: number
  /** The owner who turned it on: automatic sends go out under their name and stop if they are no longer an owner. */
  savedBy: string | null
}

export const DEFAULT_PAY_PREVIEW_SCHEDULE: PayPreviewSchedule = { auto: false, weekday: 1, hour: 8, savedBy: null }

/** Tolerant reader of `orgs.settings.payPreview` (default off). Pure. */
export function readPayPreviewSchedule(settings: unknown): PayPreviewSchedule {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>)[PAY_PREVIEW_SETTINGS_KEY] : null
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const int = (v: unknown, min: number, max: number, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : d)
  return {
    auto: o.auto === true,
    weekday: int(o.weekday, 0, 6, DEFAULT_PAY_PREVIEW_SCHEDULE.weekday),
    hour: int(o.hour, 0, 23, DEFAULT_PAY_PREVIEW_SCHEDULE.hour),
    savedBy: typeof o.savedBy === 'string' ? o.savedBy : null,
  }
}

/** "Monday at 8 AM". Pure. */
export function scheduleWords(s: Pick<PayPreviewSchedule, 'weekday' | 'hour'>): string {
  const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][s.weekday]
  const h = s.hour % 12 === 0 ? 12 : s.hour % 12
  return `${day} at ${h} ${s.hour < 12 ? 'AM' : 'PM'}`
}

/** The automatic run is due: on the chosen local weekday, at or after the chosen local hour. Pure (the caller gives local values). */
export function autoPreviewDue(s: PayPreviewSchedule, local: { weekday: number; hour: number }): boolean {
  return s.auto && local.weekday === s.weekday && local.hour >= s.hour
}

// ── Screen state ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the ledger says about one person this week (newest attempt per version). */
export type PreviewSend = { version: string; status: 'sent' | 'sending' | 'failed'; atWords: string | null }

export type PayPreviewState = {
  /** Per person: their sends this week, newest first. */
  sends: Record<string, PreviewSend[]>
  /** People (ids) who can't get a preview: no valid email. (Someone who left still gets one for an open week with their pay on it.) */
  noEmail: string[]
  schedule: PayPreviewSchedule
  canEditSchedule: boolean
}

export type PersonPreviewStatus =
  | { kind: 'no_email' }
  | { kind: 'sent'; atWords: string | null }
  | { kind: 'changed'; atWords: string | null }
  | { kind: 'sending' }
  | { kind: 'failed' }
  | { kind: 'not_sent' }

/** One person's line on Pay this week ("Preview sent 8:31 AM" / "Changed since preview" / "No email"). Pure. */
export function personPreviewStatus(state: Pick<PayPreviewState, 'sends' | 'noEmail'>, userId: string, currentVersion: string): PersonPreviewStatus {
  if (state.noEmail.includes(userId)) return { kind: 'no_email' }
  const sends = state.sends[userId] ?? []
  const current = sends.find((s) => s.version === currentVersion)
  if (current?.status === 'sent') return { kind: 'sent', atWords: current.atWords }
  if (current?.status === 'sending') return { kind: 'sending' }
  if (current?.status === 'failed') return { kind: 'failed' }
  const earlier = sends.find((s) => s.status === 'sent')
  if (earlier) return { kind: 'changed', atWords: earlier.atWords }
  return { kind: 'not_sent' }
}
