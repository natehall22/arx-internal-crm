import type { FundingState } from '@/lib/funding/plan-db'
import type { FundingLine, FundingView, LineState } from '@/lib/funding/plan'
import { formatPrice } from '@/lib/format'
import type { StatusTone } from '@/lib/status'
import { ymdLabel } from '@/lib/ymd-label'

export type ReadyState = Extract<FundingState, { ready: true }>
export type Act = (action: string, input: Record<string, unknown>, done?: string) => Promise<{ ok: boolean; error?: string; invoiceId?: string }>

/** $95,000 when whole, $95,000.50 when not: the plan is mostly round numbers and must fit a phone. */
export const usd = (cents: number): string => formatPrice(cents / 100)
export const pct = (bps: number): string => `${Number((bps / 100).toFixed(2))}%`

/** What a person typed as dollars, in cents; null = not an amount. */
export function typedCents(v: string): number | null {
  const t = v.replace(/[$,\s]/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}
export const dollarsText = (cents: number): string => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2))

export const PILL: Record<LineState, [StatusTone, string]> = {
  own: ['neutral', 'We cover this'],
  not_ready: ['neutral', 'Not ready'],
  asked: ['warning', 'Asked'],
  approved: ['warning', 'Needs its invoice'],
  invoice_draft: ['warning', 'Invoice not sent'],
  billed: ['info', 'Billed'],
  part_paid: ['warning', 'Part paid'],
  paid: ['success', 'Paid'],
}

export function pillOf(l: FundingLine): [StatusTone, string] {
  if (l.partApproved && (l.state === 'invoice_draft' || l.state === 'approved')) return ['warning', 'Part approved']
  if (l.state === 'asked' && l.askedOn) return ['warning', `Asked ${ymdLabel(l.askedOn)}`]
  if (l.state === 'not_ready' && l.can.ask && l.stageDone) return ['info', 'Ready to ask']
  if (l.state === 'not_ready' && l.can.bill && !l.can.ask) return ['neutral', 'Not billed']
  if (l.state === 'billed' && l.viaClient) return ['warning', 'Waiting on client']
  return PILL[l.state]
}

/** The one thing to do next on a line, in a word or two; null = nothing. */
export function nextStep(l: FundingLine): string | null {
  if (l.can.approve) return `${l.payerKind === 'bank' ? 'Bank' : 'Investor'}’s answer`
  if (l.can.ask) return 'Ask for it'
  if (l.can.bill) return 'Make invoice'
  if (l.state === 'invoice_draft') return 'Send invoice'
  if (l.state === 'billed' || l.state === 'part_paid') return 'Record payment'
  return null
}

/** The amounts behind a part answer, a part payment or held money, under the status; null = the status says it all. */
export function noteOf(l: FundingLine, view: FundingView): string | null {
  // A paid draw they still hold money on. Once any is given back, which draw it came from is not known: the payer and totals say it.
  if (l.state === 'paid' && l.heldCents > 0 && view.payers.find((p) => p.id === l.payerId)?.givenBackCents === 0) return `${usd(l.heldCents)} held`
  if (l.state === 'part_paid' && l.invoice) return `${usd(l.invoice.owedCents)} owed`
  if (l.partApproved && (l.state === 'invoice_draft' || l.state === 'approved') && l.approvedCents !== null && l.askedCents !== null) return `${usd(l.approvedCents)} of ${usd(l.askedCents)}`
  return null
}

/** What a line waits on when there is nothing to do on it yet; null = there is a next step, or it is finished. */
export function waitingOn(l: FundingLine): string | null {
  return l.state === 'not_ready' && l.stageName && !l.stageDone ? `Waiting on ${l.stageName}` : null
}

/** The line to act on first: the only one whose button is filled in. */
export function firstToDo(v: FundingView): string | null {
  const at = (f: (l: FundingLine) => boolean) => v.lines.find(f)?.id
  return at((l) => l.state === 'invoice_draft') ?? at((l) => l.state === 'approved') ?? at((l) => l.state === 'asked') ?? at((l) => l.state === 'part_paid')
    ?? at((l) => l.stageDone && l.can.ask) ?? at((l) => (l.can.ask || l.can.bill) && !waitingOn(l)) ?? null
}

export const newKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)
