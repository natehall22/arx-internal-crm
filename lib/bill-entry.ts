/**
 * Supplier bills page: the pure rules (client-safe, no I/O). Server: lib/bill-entry-db.ts (enter a bill) and lib/bills-page-db.ts (the list).
 * What a bill IS (owed, late, paid) stays in lib/trade-bills.ts.
 */
import { formatDate, formatDateShort } from '@/lib/format'
import { addDaysYmd } from '@/lib/service-plans'
import { billState, creditLeftCents, owedCents, payableCents, type BillInBooks, type TradeBill } from '@/lib/trade-bills'

/* ---- The list --------------------------------------------------------------------------------------------------------------------- */

export type BillRow = Pick<TradeBill, 'id' | 'vendorId' | 'vendorName' | 'billNumber' | 'billDate' | 'dueDate' | 'isCredit' | 'amountCents' | 'heldCents' | 'settledCents'> & {
  okToPay: boolean
  /** Null = this company does not send its bills to QuickBooks. */
  quickBooks: BillInBooks | null
  waitsOnDraw: boolean
  /** The job it is for, or the visit whose order it is on. Both null = its job was deleted. */
  jobId: string | null
  visitId: string | null
  /** "26-0041", or the visit's number. */
  ref: string | null
  customer: string | null
  address: string | null
}

export type SupplierGroup = { vendorId: string; name: string; bills: BillRow[]; openCents: number; lateCents: number; lateCount: number; creditCents: number; /** The oldest due date with something to pay (it decides the order), and the next one still to come. */ oldestDue: string | null; nextDue: string | null; /** Bills to pay with no due date on them. */ noDue: number }

/** Late suppliers first (the most overdue on top), then by the next due date, then by name. Bills in the order they come (sorted by `sortBills`). */
export function groupBySupplier(bills: readonly BillRow[], today: string): SupplierGroup[] {
  const by = new Map<string, SupplierGroup>()
  for (const b of bills) {
    const g = by.get(b.vendorId) ?? { vendorId: b.vendorId, name: b.vendorName, bills: [], openCents: 0, lateCents: 0, lateCount: 0, creditCents: 0, oldestDue: null, nextDue: null, noDue: 0 }
    g.bills.push(b)
    g.openCents += owedCents(b)
    g.creditCents += creditLeftCents(b)
    if (billState(b, today) === 'overdue') { g.lateCents += payableCents(b); g.lateCount += 1 }
    if (!b.dueDate && payableCents(b) > 0) g.noDue += 1
    if (b.dueDate && payableCents(b) > 0) {
      if (!g.oldestDue || b.dueDate < g.oldestDue) g.oldestDue = b.dueDate
      if (b.dueDate >= today && (!g.nextDue || b.dueDate < g.nextDue)) g.nextDue = b.dueDate
    }
    by.set(b.vendorId, g)
  }
  return Array.from(by.values()).sort((a, b) => Number(b.lateCount > 0) - Number(a.lateCount > 0) || (a.oldestDue ?? '9999').localeCompare(b.oldestDue ?? '9999') || a.name.localeCompare(b.name))
}

/** The four cards on top of the page, each also a filter of the list. */
export const BILL_FILTERS = ['owed', 'late', 'soon', 'ok'] as const
export type BillFilter = (typeof BILL_FILTERS)[number]
export function inFilter(b: BillRow, f: BillFilter, today: string): boolean {
  if (f === 'owed') return true
  return f === 'late' ? billState(b, today) === 'overdue' : f === 'soon' ? billState(b, today) === 'due_soon' : b.okToPay && payableCents(b) > 0
}

/** Every word typed must be somewhere on the bill: supplier, number, job, customer, address, or the amount. */
export function billMatches(b: BillRow, typed: string): boolean {
  const dollars = (b.amountCents / 100).toFixed(2)
  const hay = [b.vendorName, b.billNumber, b.ref, b.customer, b.address, dollars, Number(dollars).toLocaleString('en-US', { minimumFractionDigits: 2 })].filter(Boolean).join(' ').toLowerCase()
  return typed.toLowerCase().replace(/[$#]/g, '').split(/\s+/).filter(Boolean).every((w) => hay.includes(w))
}

/* ---- Suppliers -------------------------------------------------------------------------------------------------------------------- */

/** At most one is set: so many days after the bill, or a day of the month after it (31 = the last day). */
export type BillTerms = { days: number | null; day: number | null }
export type EntrySupplier = { id: string; name: string; type: 'supplier' | 'sub' | 'both'; terms: BillTerms }

export function dueFromTerms(billDate: string, t: BillTerms): string | null {
  if (t.days !== null) return addDaysYmd(billDate, t.days)
  if (t.day === null) return null
  const [y, m] = billDate.split('-').map(Number)
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate() // the month after the bill's
  const two = (n: number) => String(n).padStart(2, '0')
  return `${m === 12 ? y + 1 : y}-${two(m === 12 ? 1 : m + 1)}-${two(Math.min(t.day, last))}`
}

const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
export function termsText(t: BillTerms): string | null {
  if (t.days !== null) return t.days === 0 ? 'due the day of the bill' : `due ${t.days} ${t.days === 1 ? 'day' : 'days'} after the bill`
  return t.day === null ? null : t.day === 31 ? 'due the last day of the next month' : `due the ${nth(t.day)} of the next month`
}

const ENDINGS = new Set(['inc', 'incorporated', 'llc', 'ltd', 'co', 'company', 'corp', 'corporation', 'the'])
const nameKey = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').split(/[^a-z0-9]+/).filter((w) => w && !ENDINGS.has(w)).join('')

/** One letter more, less or different, or two swapped. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  let j = 0
  while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  const [x, y] = [a.slice(i, a.length - j), b.slice(i, b.length - j)]
  return x.length <= 1 && y.length <= 1 ? true : x.length === 2 && y.length === 2 && x[0] === y[1] && x[1] === y[0]
}

/** "ABC Supply Co." and "ABC Suply" are most likely one supplier; "ABC Supply" and "ABC Roofing" are not. */
export function nearlySameName(a: string, b: string): boolean {
  const [x, y] = [nameKey(a), nameKey(b)]
  if (!x || !y) return false
  return x === y || (Math.min(x.length, y.length) >= 5 && (oneOff(x, y) || x.startsWith(y) || y.startsWith(x)))
}

/* ---- Where a bill goes ------------------------------------------------------------------------------------------------------------- */

/** `none` nothing is sent yet, and may be later · `off` sending bills is turned off: the sender's next run settles it · `reconnect` / `setup` it waits in line · `on` it goes. */
export type BillsGoTo = { state: 'none' | 'off' | 'reconnect' | 'setup' | 'on'; startDate: string | null }

/** Does this company send its supplier bills to QuickBooks (now, or as soon as it is connected and set up)? */
export const sendsBills = (to: BillsGoTo): boolean => to.state === 'on' || to.state === 'reconnect' || to.state === 'setup'

/** Said on the form, always, and it must be true: the same facts the QuickBooks sender goes by (lib/quickbooks/worker.ts, handlers.ts). */
export function whereBillGoes(to: BillsGoTo, billDate: string | null): { sent: boolean; text: string } {
  if (to.state === 'none') return { sent: false, text: 'Not sent to QuickBooks for now. If sending is turned on later, bills dated after the start date go too.' }
  if (to.state === 'off') return { sent: false, text: 'Not sent to QuickBooks for now: sending bills is turned off.' }
  if (to.startDate && billDate && billDate < to.startDate) return { sent: false, text: `Stays here. It is dated before ${formatDate(to.startDate)}, the day sending to QuickBooks starts.` }
  if (to.state === 'reconnect') return { sent: true, text: 'Goes to QuickBooks once an owner connects it again. Don’t type it there.' }
  if (to.state === 'setup') return { sent: true, text: 'Goes to QuickBooks once an owner finishes the QuickBooks setup.' }
  return { sent: true, text: 'Goes to QuickBooks within about 10 minutes. Don’t type it there.' }
}

/* ---- Is it already here? ----------------------------------------------------------------------------------------------------------- */

/** Something on the job that may be this bill: a cost with no bill, or a bill saved without its number. */
export type CostChoice = { kind: 'cost' | 'bill'; id: string; label: string; /** The purchase order it is on. */ order?: string | null; amountCents: number; supplier: string | null; /** The day it is dated, on the company's calendar. */ day: string | null; /** Payroll approved it: its amount can't change. */ approved: boolean }
export type EnteredBill = { id: string | null; /** Null id = on a job this person can't see. */ number: string | null; amountCents: number; dueDate: string | null; job: string | null; credit: boolean }

export type EntryAsk =
  | { kind: 'entered'; bill: EnteredBill }
  /** Nearly the same number: it may be this one. `notId` = what "no, it's another bill" sends. */
  | { kind: 'near'; bill: EnteredBill; notId: string }
  | { kind: 'cost'; choices: CostChoice[] }
  | { kind: 'approved'; costCents: number }
  | { kind: 'over'; message: string; billedCents: number }

type Line = { id: string; description: string; amountCents: number; vendorId: string | null; vendorName: string | null; source: string | null; approved: boolean; day: string | null }
type LiveBill = { id: string; vendorId: string; vendorName: string; billNumber: string | null; amountCents: number; isCredit: boolean; billDate: string | null; costLineId: string | null; /** Its purchase order's number. */ order?: string | null }

/**
 * What to ask about before this bill adds a cost: the job's costs for this supplier (or one whose name is nearly the same, at the same amount),
 * the same amount with no supplier, and a bill of the same amount where one of the two has no number. The same amount first, then the nearest.
 * Never a cost that has its bill, crew time, or a lender fee.
 */
export function alreadyOnJob(bill: { vendorId: string | null; vendorName: string; billNumber: string | null; amountCents: number }, lines: readonly Line[], bills: readonly LiveBill[]): CostChoice[] {
  const taken = new Set(bills.map((b) => b.costLineId).filter(Boolean))
  const same = (cents: number) => cents === bill.amountCents
  const costs = lines
    .filter((l) => l.amountCents > 0 && !taken.has(l.id) && l.source !== 'vendor_bill' && l.source !== 'time_entries' && l.source !== 'dealer_fee_sync')
    .filter((l) => (l.vendorId ? l.vendorId === bill.vendorId || (same(l.amountCents) && nearlySameName(l.vendorName ?? '', bill.vendorName)) : same(l.amountCents)))
    .map((l): CostChoice => ({ kind: 'cost', id: l.id, label: l.description, amountCents: l.amountCents, supplier: l.vendorName, day: l.day, approved: l.approved }))
  const noNumber = bills
    .filter((b) => !b.isCredit && b.vendorId === bill.vendorId && same(b.amountCents) && (!b.billNumber || !bill.billNumber))
    .map((b): CostChoice => ({ kind: 'bill', id: b.id, label: b.billNumber ? `Bill #${b.billNumber}` : 'Bill with no invoice number', order: b.order ?? null, amountCents: b.amountCents, supplier: b.vendorName, day: b.billDate, approved: false }))
  return [...noNumber, ...costs.sort((a, b) => Math.abs(a.amountCents - bill.amountCents) - Math.abs(b.amountCents - bill.amountCents))]
}

export const shortDay = (ymd: string | null): string | null => (ymd ? formatDateShort(ymd) : null)
