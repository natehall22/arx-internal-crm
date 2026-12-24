/**
 * The priced work on a builder's lot job (pure, client-safe; the database side is lib/lot-work-db.ts).
 *
 * Why a small table and not the existing line stores: a lot has no quote or contract (the development agreement covers it), so
 * `proposal_line_items` (Sold Scope) would need a fake proposal; a draft job invoice would hide ops's work behind billing access and
 * cannot say "added by / on which day" or "price changed because…". `lot_work_lines` is the lot's running list; invoicing a lot
 * turns its un-invoiced lines into ONE ordinary job invoice (createInvoiceForJob + addInvoiceItem), so tax, PO copy, payments,
 * QuickBooks and paid-in-full all run through the writers that already exist.
 */
import { lineTotalCents } from '@/lib/invoice-lines'
import { unitAllowsFraction } from '@/lib/price-list'

export type LotWorkLine = {
  id: string
  jobId: string
  itemId: string | null
  description: string
  unit: string | null
  qty: number
  /** Money fields are null for a person without money access. */
  unitPriceCents: number | null
  listPriceCents: number | null
  totalCents: number | null
  taxable: boolean
  lineDate: string
  addedBy: string | null
  addedByName: string | null
  priceReason: string | null
  invoiceId: string | null
  /** An invoiced line is locked (void its invoice to free it). */
  locked: boolean
  /** An automatic small-order charge: not edited or removed by hand, it follows the item's quantity. */
  auto?: boolean
  /** Added on a crew phone link: the crew's name ("Added by crew · <name>"); null = added in the office (or the migration is not applied). */
  crewLabel?: string | null
  /** The crew that added it (who may still change it today). Never sent to anyone but the office. */
  crewSubId?: string | null
  /** The crew's short note, if any. */
  note?: string | null
  /** When the line was added (ISO instant; the screen formats it in the company zone). */
  createdAt?: string | null
}

/** The crew phone link that adds / changes a line: which crew, its name, and the company's today. */
export type LotCrewActor = { subId: string; label: string; today: string }

export const MAX_LOT_NOTE = 300
/** A crew line holds at most this many (a typo guard for the field; the office keeps MAX_LOT_LINE_QTY). */
export const MAX_CREW_LINE_QTY = 999

/** The phone's key for one add attempt (a uuid; reused on a retry so a lost answer never makes a second line). Anything else = no key. */
export function cleanClientKey(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null
}

/** "Crew leads can add items in the field": the owner's switch when set, else ON for lawn & landscape and service trades, OFF for every other company. */
export const CREW_ADD_ITEMS_DEFAULT_PROFILES: readonly string[] = ['lawn_landscape', 'service_trades']
export function crewAddsLotItemsOn(setting: boolean | null | undefined, profileId: string | null | undefined): boolean {
  return typeof setting === 'boolean' ? setting : CREW_ADD_ITEMS_DEFAULT_PROFILES.includes(profileId ?? '')
}

/**
 * Pure: may THIS crew still change / remove a line? Only its own line, added on the company's today, not on an invoice and not an
 * automatic charge. Office-added lines (no crew) and billed lines never.
 */
export function crewMayChangeLine(line: { crewSubId?: string | null; invoiceId: string | null; lineDate: string; auto?: boolean }, crew: { subId: string; today: string }): boolean {
  return !!line.crewSubId && line.crewSubId === crew.subId && !line.invoiceId && !line.auto && line.lineDate === crew.today
}

/** A crew's note: trimmed, at most MAX_LOT_NOTE letters; '' = none. */
export function cleanLotNote(v: unknown): { ok: true; note: string | null } | { ok: false; error: string } {
  if (v == null) return { ok: true, note: null }
  if (typeof v !== 'string') return { ok: false, error: 'The note is not valid' }
  const t = v.trim()
  if (t.length > MAX_LOT_NOTE) return { ok: false, error: `Keep the note under ${MAX_LOT_NOTE} letters` }
  return { ok: true, note: t || null }
}

/** What the crew phone page gets for one lot stop: names, units and sizes to pick from, and the lines THIS crew added. Never a price. */
export type CrewLotItems = {
  catalog: Array<{ id: string; name: string; unit: string; fraction: boolean; options: Array<{ key: string; label: string }> }>
  mine: Array<{ id: string; description: string; unit: string | null; qty: number; note: string | null; fraction: boolean; canChange: boolean }>
}

export const MAX_LOT_LINE_QTY = 100_000

/** The quantity rule: more than zero, two decimals at most, and a whole number unless the unit is sold in part-amounts (lengths, areas, volumes, hours). */
export function checkLotQty(qty: unknown, unit: string | null | undefined): { ok: true; qty: number } | { ok: false; error: string } {
  if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0 || qty > MAX_LOT_LINE_QTY) return { ok: false, error: 'Quantity must be more than zero' }
  const hundredths = Math.round(qty * 100)
  if (Math.abs(hundredths - qty * 100) > 1e-6) return { ok: false, error: 'Quantity can have two decimals at most' }
  if (!unitAllowsFraction(unit) && !Number.isInteger(qty)) return { ok: false, error: 'This item is sold in whole units' }
  return { ok: true, qty: hundredths / 100 }
}

/** Pure: what a line is worth. */
export const lotLineTotalCents = (l: { qty: number; unitPriceCents: number }): number => lineTotalCents(l.qty, l.unitPriceCents)

/** Pure: the running "Work to bill" = every live line not yet on an invoice. */
export function workToBillCents(lines: ReadonlyArray<{ qty: number; unitPriceCents: number | null; invoiceId: string | null }>): number {
  return lines.reduce((t, l) => (l.invoiceId || l.unitPriceCents == null ? t : t + lineTotalCents(l.qty, l.unitPriceCents)), 0)
}

// The ONE price-change refusal lives in lib/price-list.ts (quotes use it too); re-exported so lot work keeps its import.
export { priceChangeRefusal } from '@/lib/price-list'
