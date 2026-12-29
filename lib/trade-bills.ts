/**
 * Trade bills: the pure rules (client-safe, no I/O). Server: lib/trade-bills-db.ts. Switch `tradeBills`.
 *
 * The CRM RECORDS that a bill was paid. It moves no money and keeps no books. A bill's cost counts once, when the bill is recorded
 * (lib/job-cost-ledger.ts); nothing here adds, changes or removes a cost. OK to pay, waiting on a draw and paid are three separate facts.
 */
import { budgetState, codeForLine, type BudgetRow, type BudgetView, type CostCode } from '@/lib/cost-codes'
import { formatDateShort, formatPrice } from '@/lib/format'
import { daysBetweenYmd } from '@/lib/service-plans'

export const BILL_PAY_METHODS = ['check', 'ach', 'card', 'cash', 'other'] as const
export type BillPayMethod = (typeof BILL_PAY_METHODS)[number]
export const BILL_PAY_METHOD_LABEL: Readonly<Record<BillPayMethod | 'credit', string>> = { check: 'Check', ach: 'Bank transfer', card: 'Card', cash: 'Cash', other: 'Other', credit: 'Vendor credit' }
export const isBillPayMethod = (v: unknown): v is BillPayMethod => (BILL_PAY_METHODS as readonly unknown[]).includes(v)

export type BillPayment = { id: string; amountCents: number; paidOn: string; method: BillPayMethod | 'credit'; checkNumber: string | null; note: string | null; by: string | null }
export type BillFile = { documentId: string; filename: string }

/** Where a bill stands with QuickBooks (lib/quickbooks/bill-state.ts). Only for a company that sends its bills there. */
export type BillInBooks = 'waiting' | 'sent' | 'needs_you' | 'not_sent'
export const BILL_IN_BOOKS: Readonly<Record<BillInBooks, string>> = { waiting: 'Waiting', sent: 'In QuickBooks', needs_you: 'Needs you', not_sent: 'Not sent' }

export type TradeBill = {
  id: string
  /** Null = it was entered with no purchase order. */
  poId: string | null
  poLabel: string
  vendorId: string
  vendorName: string
  billNumber: string | null
  billDate: string | null
  dueDate: string | null
  isCredit: boolean
  amountCents: number
  heldCents: number
  /** Money paid on it plus vendor credits used on it. For a credit: how much of it was used. */
  settledCents: number
  okToPay: { /** The day it was marked, on the company's clock. */ day: string; by: string | null } | null
  costCode: string | null
  costType: string
  costLineId: string | null
  /** It was matched to a cost already on the job; that cost as it was before, which voiding brings back. */
  tiedCostCents?: number | null
  /** It took only part of that cost, which dropped by as much. */
  partOfCost?: boolean
  /** What was left of that cost: still on the job, taken by another bill, or deleted. */
  restOfCost?: 'here' | 'billed' | 'gone' | null
  quickBooks?: BillInBooks | null
  waitsOn: { id: string; label: string; /** Nothing to wait for any more: the draw was paid, or taken off the plan. */ over: 'paid' | 'removed' | null } | null
  waiver: BillFile | null
  files: BillFile[]
  payments: BillPayment[]
  /** The vendor's insurance, workers' comp or W-9 needs a look before paying (lib/trade-papers.ts). A warning only. */
  papers: string | null
  version: number
}

const money = (cents: number) => formatPrice(cents / 100)
/** What voiding this bill does to the job's costs, as `void_vendor_bill` does it (migration 202612290520). '' = it has no cost. */
export function voidingDoes(b: Pick<TradeBill, 'amountCents' | 'costLineId' | 'tiedCostCents' | 'partOfCost' | 'restOfCost'>): string {
  if (!b.costLineId) return ''
  if (b.tiedCostCents == null) return 'Its cost comes off the job.'
  if (!b.partOfCost) return `The cost it was matched to stays on the job${b.tiedCostCents === b.amountCents ? '.' : `, back at ${money(b.tiedCostCents)}.`}`
  if (b.restOfCost === 'here') return `Its ${money(b.amountCents)} goes back to the cost it was part of. The job’s total stays the same.`
  return `The job’s total goes down by ${money(b.amountCents)}: ${b.restOfCost === 'billed' ? 'another bill already took the rest of that cost' : 'the rest of that cost was deleted'}.`
}

/** Still owed on the bill, held money included. A credit owes nothing. */
export const owedCents = (b: Pick<TradeBill, 'isCredit' | 'amountCents' | 'settledCents'>): number => (b.isCredit ? 0 : Math.max(0, b.amountCents - b.settledCents))
/** What can be paid now: what is owed less what is held back. */
export const payableCents = (b: Pick<TradeBill, 'isCredit' | 'amountCents' | 'settledCents' | 'heldCents'>): number => Math.max(0, owedCents(b) - (b.isCredit ? 0 : b.heldCents))
/** What is left of a vendor credit. */
export const creditLeftCents = (b: Pick<TradeBill, 'isCredit' | 'amountCents' | 'settledCents'>): number => (b.isCredit ? Math.max(0, b.amountCents - b.settledCents) : 0)

export type BillState = 'credit' | 'paid' | 'held' | 'overdue' | 'due_soon' | 'open'
export const BILL_DUE_SOON_DAYS = 7

/** Where the bill stands on money and date alone. OK to pay and the draw are their own facts, shown beside it. */
export function billState(b: Pick<TradeBill, 'isCredit' | 'amountCents' | 'settledCents' | 'heldCents' | 'dueDate'>, today: string): BillState {
  if (b.isCredit) return 'credit'
  if (owedCents(b) === 0) return 'paid'
  if (payableCents(b) === 0) return 'held'
  if (b.dueDate && b.dueDate < today) return 'overdue'
  if (b.dueDate && daysBetweenYmd(today, b.dueDate) <= BILL_DUE_SOON_DAYS) return 'due_soon'
  return 'open'
}

/** The one pill on a bill's line. */
export function billPill(b: Parameters<typeof billState>[0], today: string): string {
  const s = billState(b, today)
  if (s === 'credit') return creditLeftCents(b) > 0 ? 'Credit' : 'Credit used'
  if (s === 'paid') return 'Paid'
  if (s === 'held') return 'Paid, less held'
  if (!b.dueDate) return b.settledCents > 0 ? 'Part paid' : 'No due date'
  const days = daysBetweenYmd(today, b.dueDate)
  if (days < 0) return days === -1 ? '1 day late' : `${-days} days late`
  return days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : `Due ${formatDateShort(b.dueDate)}`
}

/** Late first, then by due date, then bills with no date; credits, then what is paid, last. */
export function sortBills<T extends Parameters<typeof billState>[0]>(bills: readonly T[], today: string): T[] {
  const rank: Record<BillState, number> = { overdue: 0, due_soon: 1, open: 1, credit: 2, held: 3, paid: 4 }
  return [...bills].sort((a, b) => rank[billState(a, today)] - rank[billState(b, today)] || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
}

export type BillTotals = { owedCents: number; okCents: number; overdueCents: number; heldCents: number; creditCents: number }
export function billTotals(bills: readonly TradeBill[], today: string): BillTotals {
  const t: BillTotals = { owedCents: 0, okCents: 0, overdueCents: 0, heldCents: 0, creditCents: 0 }
  for (const b of bills) {
    t.owedCents += owedCents(b)
    t.heldCents += owedCents(b) - payableCents(b)
    t.creditCents += creditLeftCents(b)
    if (b.okToPay) t.okCents += payableCents(b)
    if (billState(b, today) === 'overdue') t.overdueCents += payableCents(b)
  }
  return t
}

/* ---- The house: budget, ordered, billed, paid, left ------------------------------------------------------------------------------ */

export type HouseOrder = { id: string; status: string; lines: ReadonlyArray<{ costCode: string | null; costType: string; totalCents: number }> }
export type HouseBill = { orderId: string; costCode: string | null; costType: string; isCredit: boolean; amountCents: number; /** Real money only: a credit used is not money paid. */ paidCents: number }
export type HouseCode = { orderedCents: number; billedCents: number; paidCents: number; /** Ordered and not billed yet. */ toComeCents: number }

const codeOf = (l: { costCode: string | null; costType: string }) => codeForLine({ cost_code: l.costCode, cost_type: l.costType })

/**
 * Per cost code: ordered, billed, paid, and what is still to come. An order and its bills are the SAME money: what is still to come on an
 * order is its total less everything billed on it, never less than zero, so a house never counts the order plus the bill. A bill under
 * another code than its order's still uses up the order. Draft and cancelled orders are not ordered.
 */
export function houseByCode(orders: readonly HouseOrder[], bills: readonly HouseBill[]): Map<string, HouseCode> {
  const out = new Map<string, HouseCode>()
  const at = (code: string) => {
    const hit = out.get(code) ?? { orderedCents: 0, billedCents: 0, paidCents: 0, toComeCents: 0 }
    out.set(code, hit)
    return hit
  }
  for (const b of bills) {
    const c = at(codeOf(b))
    c.billedCents += b.isCredit ? -b.amountCents : b.amountCents
    c.paidCents += b.paidCents
  }
  for (const o of orders) {
    if (o.status === 'draft' || o.status === 'cancelled') continue
    const ordered = new Map<string, number>()
    for (const l of o.lines) ordered.set(codeOf(l), (ordered.get(codeOf(l)) ?? 0) + l.totalCents)
    const mine = bills.filter((b) => b.orderId === o.id)
    const billed = new Map<string, number>()
    for (const b of mine) billed.set(codeOf(b), (billed.get(codeOf(b)) ?? 0) + (b.isCredit ? -b.amountCents : b.amountCents))
    const total = Array.from(ordered.values()).reduce((a, x) => a + x, 0)
    // The whole order was billed (its status says so, a few cents under counts): nothing more is coming.
    const left = o.status === 'billed' ? 0 : Math.max(0, total - Array.from(billed.values()).reduce((a, x) => a + x, 0))
    const open = Array.from(ordered, ([code, cents]) => [code, Math.max(0, cents - Math.max(0, billed.get(code) ?? 0))] as [string, number])
    const openSum = open.reduce((a, [, c]) => a + c, 0)
    let rest = Math.min(left, openSum)
    const share = rest
    open.forEach(([code, cents], i) => {
      const mineCents = i === open.length - 1 ? Math.min(rest, share) : openSum > 0 ? Math.min(rest, Math.round((cents * share) / openSum)) : 0
      at(code).toComeCents += mineCents
      rest -= mineCents
    })
    for (const [code, cents] of Array.from(ordered)) at(code).orderedCents += cents
  }
  return out
}

/** Budget less what was spent less what is still to come. Null = no budget. */
export const leftCents = (budgetCents: number | null, spentCents: number, toComeCents: number): number | null => (budgetCents === null ? null : budgetCents - spentCents - toComeCents)

/* ---- Filling the budget from the approved bid ------------------------------------------------------------------------------------ */

export type BidLine = { section: string; name: string; priceCents: number; /** Our cost from the price book; null = not known (or not this person's to see). */ costCents: number | null }
export type BidSection = { section: string; priceCents: number; costCents: number | null; missing: number; /** The company's cost code this section looks like. */ code: string | null }

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The bid's sections with what they cost us. A section with any line of unknown cost has no cost: the person types it, never the price. */
export function bidSections(lines: readonly BidLine[], codes: ReadonlyArray<{ code: string; label: string; active: boolean }>): BidSection[] {
  const by = new Map<string, BidSection>()
  for (const l of lines) {
    const s = by.get(l.section) ?? { section: l.section, priceCents: 0, costCents: 0, missing: 0, code: codes.find((c) => c.active && words(c.label) === words(l.section))?.code ?? null }
    s.priceCents += l.priceCents
    if (l.costCents === null) s.missing += 1
    else s.costCents = (s.costCents ?? 0) + l.costCents
    by.set(l.section, s)
  }
  return Array.from(by.values()).map((s) => ({ ...s, costCents: s.missing ? null : s.costCents }))
}

/** The budget with the house's orders and bills on it. Spent stays the cost list's own number; `left` also takes off what is still to come. */
export type HouseRow = BudgetRow & HouseCode & { leftCents: number | null }
export function withHouse(view: BudgetView, codes: ReadonlyArray<CostCode>, house: Record<string, HouseCode>): { rows: HouseRow[]; totals: HouseCode & { budgetCents: number; spentCents: number; leftCents: number } } {
  const none: HouseCode = { orderedCents: 0, billedCents: 0, paidCents: 0, toComeCents: 0 }
  const c = (dollars: number) => Math.round(dollars * 100)
  const extra = Object.keys(house).filter((code) => !view.rows.some((r) => r.code === code) && Object.values(house[code]).some((v) => v !== 0))
    .map((code): BudgetRow => ({ code, label: codes.find((x) => x.code === code)?.label ?? code.replace(/_/g, ' '), budget: null, actual: 0, variance: null, state: 'none', active: codes.some((x) => x.code === code && x.active) }))
  const rows = [...view.rows, ...extra].map((r): HouseRow => {
    const h = house[r.code] ?? none
    return { ...r, ...h, leftCents: leftCents(r.budget === null ? null : c(r.budget), c(r.actual), h.toComeCents), state: budgetState(r.budget, r.actual + h.toComeCents / 100) }
  })
  const sum = (k: keyof HouseCode) => rows.reduce((a, r) => a + r[k], 0)
  const t = { orderedCents: sum('orderedCents'), billedCents: sum('billedCents'), paidCents: sum('paidCents'), toComeCents: sum('toComeCents'), budgetCents: c(view.totalBudget), spentCents: c(view.totalActual) }
  return { rows, totals: { ...t, leftCents: t.budgetCents - t.spentCents - t.toComeCents } }
}
