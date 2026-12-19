/**
 * Billing work on ANOTHER lot's PO, and billing leftover PO items to cover extra work — the pure rules, client-safe
 * (2026-12-19, Nathan; Precision Maintenance and other companies working for home builders). Database side: lib/lot-po-billing-db.ts.
 *
 * Why: builders (D.R. Horton and others) give a dollar budget per lot PO. When one lot's PO runs dry the builder says "bill lot 190's
 * mowing on lot 263's PO", or "I mow lots 1-5 but bill it on lot 1's PO"; builders also refuse extra POs ("4 pallets of sod sat unused
 * on that PO, just bill that"). The real work stays recorded on the lot where it happened (the invoice's own job / visit); only the PO it
 * is billed on moves (`job_invoices.billed_to_job_id` + `customer_po`). NEVER blocks: an over-budget lot is a note, never a refusal.
 */
import type { LotBudget } from '@/lib/lot-budget'

export const BILL_TO_LOT_NOT_READY = 'Billing on another lot’s PO needs a database update first'
export const ONLY_DRAFT = 'Only a draft invoice can move to another lot’s PO. A sent invoice never changes.'
export const OTHER_BUILDER = 'That lot belongs to a different builder'
export const NOT_A_LOT = 'That job is not on a lot in a development'
export const TARGET_NEEDS_PO = 'That lot has no PO # yet, and this builder requires one. Add the lot’s PO # first.'

/** One lot whose PO an invoice may be billed on. `left` follows lib/lot-budget.ts (null budget = "budget not set"). */
export type BillToLotOption = {
  jobId: string
  jobNumber: string | null
  lotLabel: string
  address: string
  po: string | null
  budget: LotBudget | null
}

/**
 * Pure: most money left first (the lot the office most likely wants), then lots with no budget set (unknown is never ranked as $0),
 * then lots already over, each group by lot label. Stable for equal keys.
 */
export function sortBillToLotOptions<T extends Pick<BillToLotOption, 'lotLabel' | 'budget'>>(rows: readonly T[]): T[] {
  const rank = (b: LotBudget | null) => (b?.leftCents == null ? 1 : b.leftCents >= 0 ? 0 : 2)
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ra = rank(a.r.budget)
      const rb = rank(b.r.budget)
      if (ra !== rb) return ra - rb
      const la = a.r.budget?.leftCents
      const lb = b.r.budget?.leftCents
      if (la != null && lb != null && la !== lb) return lb - la
      return a.r.lotLabel.localeCompare(b.r.lotLabel, undefined, { numeric: true }) || a.i - b.i
    })
    .map((x) => x.r)
}

/** Pure: does a lot match what the office typed (lot, development, address, PO #, job #)? Blank matches all. */
export function billToLotMatches(o: Pick<BillToLotOption, 'lotLabel' | 'address' | 'po' | 'jobNumber'>, q: string): boolean {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = [o.lotLabel, o.address, o.po ?? '', o.jobNumber ?? ''].join(' ').toLowerCase()
  return words.every((w) => hay.includes(w))
}

const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/** Pure: "Left $300.00" / "Over by $50.00" / "Budget not set". */
export function leftText(b: LotBudget | null | undefined): string {
  if (!b || b.leftCents == null) return 'Budget not set'
  return b.leftCents < 0 ? `Over by ${usd(-b.leftCents)}` : `Left ${usd(b.leftCents)}`
}

/** Pure: the non-blocking note when the picked lot cannot cover this invoice (or is already over). null when fine or unknown. */
export function overBudgetNote(b: LotBudget | null | undefined, invoicePreTaxCents: number): string | null {
  if (!b || b.leftCents == null) return null
  if (b.leftCents < 0) return 'This lot is already over the builder’s budget. You can still bill it here.'
  if (invoicePreTaxCents > b.leftCents) return `This invoice is more than the ${usd(b.leftCents)} left on this lot’s PO. You can still bill it here.`
  return null
}

/** One invoice billed across lots, as the lot job card lists it. */
export type CrossLotLink = { invoiceId: string; invoiceNumber: string | null; status: string; lotLabel: string; po: string | null }

/** "Billed on Lot 263 · Oak Ridge’s PO (PO 4411)" — the line on the lot where the work happened. */
export const billedOnText = (lotLabel: string, po: string | null) => `Billed on ${lotLabel}’s PO${po ? ` (PO ${po})` : ''}`
/** "Covers work on Lot 190 · Oak Ridge" — the line on the lot whose PO pays. */
export const coversText = (lotLabel: string) => `Covers work on ${lotLabel}`

export const MAX_LEFTOVER_NOTE = 500

/**
 * The internal note a "Bill leftover from PO" invoice must carry (what real work it covers, who approved). Staff-only:
 * it is saved to `job_invoices.internal_note`, which no customer output (PDF, print, email, portal) reads.
 */
export function parseLeftoverNote(v: unknown): { ok: true; note: string } | { ok: false; error: string } {
  const note = typeof v === 'string' ? v.trim() : ''
  if (note.length < 3) return { ok: false, error: 'Say what real work this covers (for example: extra mowing on lot 190, approved by the super)' }
  if (note.length > MAX_LEFTOVER_NOTE) return { ok: false, error: `Keep the note under ${MAX_LEFTOVER_NOTE} letters` }
  return { ok: true, note }
}
