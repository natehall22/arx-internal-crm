/**
 * Builder budget on a lot's PO — the pure rules, client-safe (2026-12-19, Nathan). The database side is lib/lot-budget-db.ts.
 *
 * Builders (D.R. Horton and others) give a dollar budget per lot. The CRM shows the budget, what has been billed against it and
 * what is left, and warns as a lot runs low. HARD RULE (owner): information and warnings ONLY. It never refuses work, scheduling,
 * an invoice or a send: the real budget often lives in the builder's own software, so our number can be stale or wrong.
 * A blank budget means "not known": never $0, never a warning.
 *
 * Billed = the lot's ISSUED invoices (not draft, not void) BEFORE sales tax. Builder budgets are set on the work price; sales tax
 * is a pass-through the builder's budget line usually does not hold, so counting it would warn early on every taxed lot.
 * An invoice counts against the lot whose PO it is billed to: `billed_to_job_id`, else its own job (builders pay work from
 * whatever lot PO still has money). See `billedByLot`.
 */
import { invoiceIsIssued, invoicedPreTaxCents } from '@/lib/job-invoice-tax'
import { dollarsToCents } from '@/lib/purchase-orders'

/**
 * "Low" = this share of the budget or less is left. A constant, not a company setting yet (a setting needs its own admin screen,
 * route and writer; add one when a company asks for a different number).
 */
export const LOT_BUDGET_LOW_PERCENT = 15

export type LotBudgetStatus = 'unknown' | 'ok' | 'low' | 'over'

export type LotBudget = {
  /** null = the builder's budget is not known. */
  budgetCents: number | null
  /** Issued invoices billed to this lot's PO, before tax. */
  billedCents: number
  /** budget − billed (negative when over); null when the budget is not known. */
  leftCents: number | null
  status: LotBudgetStatus
}

/** Pure. Integer cents only, so the thresholds are exact. */
export function lotBudgetOf(budgetCents: number | null | undefined, billedCents: number, lowPercent: number = LOT_BUDGET_LOW_PERCENT): LotBudget {
  const billed = Math.round(Number(billedCents) || 0)
  if (budgetCents == null || !Number.isFinite(Number(budgetCents))) return { budgetCents: null, billedCents: billed, leftCents: null, status: 'unknown' }
  const budget = Math.round(Number(budgetCents))
  const left = budget - billed
  // left / budget <= pct / 100, written without division so $0 budgets and rounding cannot flip it.
  const status: LotBudgetStatus = left < 0 ? 'over' : left * 100 <= budget * lowPercent ? 'low' : 'ok'
  return { budgetCents: budget, billedCents: billed, leftCents: left, status }
}

export type BudgetInvoiceRow = { id: string; job_id: string; status: string | null; total_cents: number | null; tax_cents?: number | null; billed_to_job_id?: string | null }

/** The lot whose PO an invoice counts against: the one it is billed to, else its own job. */
export const budgetLotOf = (r: Pick<BudgetInvoiceRow, 'job_id' | 'billed_to_job_id'>): string => r.billed_to_job_id || r.job_id

/**
 * Pure. Billed cents per lot among `lotIds`, with the ONE invoice rules of lib/job-invoice-tax.ts: `invoiceIsIssued` (not draft,
 * not void) and `invoicedPreTaxCents` (total − tax; a negative tax counts as 0, as loadJobInvoiceFacts does). Rows may repeat
 * (read twice); each invoice counts once.
 */
export function billedByLot(rows: readonly BudgetInvoiceRow[], lotIds: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>()
  for (const id of Array.from(lotIds)) out.set(id, 0)
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    if (!invoiceIsIssued(r.status)) continue
    const lot = budgetLotOf(r)
    if (!out.has(lot)) continue
    out.set(lot, (out.get(lot) as number) + invoicedPreTaxCents([{ total_cents: r.total_cents, tax_cents: Number(r.tax_cents) > 0 ? Number(r.tax_cents) : 0 }]))
  }
  return out
}

/** Pure. "3 lots low · 1 over" for a development header; '' when none. Unknown budgets are never counted. */
export function budgetCountText(budgets: ReadonlyArray<LotBudget | null | undefined>): string {
  const low = budgets.filter((b) => b?.status === 'low').length
  const over = budgets.filter((b) => b?.status === 'over').length
  const parts: string[] = []
  if (low) parts.push(`${low} lot${low === 1 ? '' : 's'} low on budget`)
  if (over) parts.push(`${over} over budget`)
  return parts.join(' · ')
}

export const MAX_BUDGET_CENTS = 1_000_000_000 // $10M, the same cap as the dollars parser

/**
 * Pure: what a person typed → cents, `null` (clear: "not known"), or an error. Blank clears; it is never read as $0.
 */
export function parseBudgetInput(v: unknown): { ok: true; cents: number | null } | { ok: false; error: string } {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return { ok: true, cents: null }
  const cents = dollarsToCents(v)
  if (cents == null || cents > MAX_BUDGET_CENTS) return { ok: false, error: 'Type the budget in dollars, like 2500' }
  return { ok: true, cents }
}

const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/** Pure: "Budget $2,500.00 · Billed $2,200.00 · Left $300.00" ("Over by $X" past zero). null for an unknown budget. */
export function budgetLineText(b: LotBudget | null | undefined): string | null {
  if (!b || b.budgetCents == null || b.leftCents == null) return null
  const left = b.leftCents < 0 ? `Over by ${usd(-b.leftCents)}` : `Left ${usd(b.leftCents)}`
  return `Budget ${usd(b.budgetCents)} · Billed ${usd(b.billedCents)} · ${left}`
}

/** Chip words for a warning status; null for ok / unknown. */
export const budgetChipText = (s: LotBudgetStatus | null | undefined): string | null => (s === 'low' ? 'Budget low' : s === 'over' ? 'Over budget' : null)
