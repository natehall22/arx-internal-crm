/** Lot work lines, server side (rules in lib/lot-work.ts). Everything company-scoped through orgDb. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { lineTotalCents } from '@/lib/invoice-lines'
import { addInvoiceItem, createInvoiceForJob, voidInvoice } from '@/lib/invoices'
import { recordJobChanges } from '@/lib/job-changes'
import { checkLotQty, priceChangeRefusal, workToBillCents, type LotWorkLine } from '@/lib/lot-work'
import { LotPoRequiredError, loadLotContext } from '@/lib/lot-jobs'
import { loadCustomerCatalog } from '@/lib/one-off-invoice'
import { lineNameWithOption, resolveLinePrice } from '@/lib/price-list'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { JobInvoice } from '@/lib/types/invoices'

type Fail = { ok: false; status: number; error: string }
const NOT_READY: Fail = { ok: false, status: 503, error: 'Lot work needs a database update first (migration 202612010070).' }
const COLS = 'id, job_id, item_id, description, unit, qty, unit_price_cents, list_price_cents, taxable, line_date, price_reason, added_by, invoice_id'
const YMD = /^\d{4}-\d{2}-\d{2}$/
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

type Row = { id: string; job_id: string; item_id: string | null; description: string; unit: string | null; qty: number | string; unit_price_cents: number; list_price_cents: number | null; taxable: boolean; line_date: string; price_reason: string | null; added_by: string | null; invoice_id: string | null }

const toLine = (r: Row, names: Map<string, string>, withMoney: boolean): LotWorkLine => {
  const qty = Number(r.qty)
  return {
    id: r.id, jobId: r.job_id, itemId: r.item_id, description: r.description, unit: r.unit, qty,
    unitPriceCents: withMoney ? r.unit_price_cents : null,
    listPriceCents: withMoney ? r.list_price_cents : null,
    totalCents: withMoney ? lineTotalCents(qty, r.unit_price_cents) : null,
    taxable: r.taxable, lineDate: r.line_date, addedBy: r.added_by, addedByName: r.added_by ? names.get(r.added_by) ?? null : null,
    priceReason: withMoney ? r.price_reason : null, invoiceId: r.invoice_id, locked: !!r.invoice_id,
  }
}

async function nameMap(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (ids.length === 0) return out
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', Array.from(new Set(ids)))
  for (const u of asRows<{ id: string; full_name: string | null }>(data)) out.set(u.id, u.full_name ?? 'Someone')
  return out
}

/** A lot job's live lines, oldest first. Money is left null unless `withMoney` (people without money access). */
export async function loadLotWork(admin: SupabaseClient, orgId: string, jobId: string, withMoney: boolean): Promise<{ ok: true; lines: LotWorkLine[]; workToBillCents: number | null } | Fail> {
  const { data, error } = await orgDb(admin, orgId).from('lot_work_lines').select(COLS).eq('job_id', jobId).is('removed_at', null).order('line_date', { ascending: true }).order('created_at', { ascending: true })
  if (error) return isMissingTable(error) ? NOT_READY : { ok: false, status: 500, error: 'Could not load the work' }
  const rows = asRows<Row>(data)
  const lines = rows.map((r) => toLine(r, new Map(), withMoney))
  const names = await nameMap(admin, orgId, rows.map((r) => r.added_by).filter((x): x is string => !!x))
  return { ok: true, lines: lines.map((l) => ({ ...l, addedByName: l.addedBy ? names.get(l.addedBy) ?? null : null })), workToBillCents: withMoney ? workToBillCents(lines) : null }
}

/** Un-invoiced work per job (cents), for the Development board. Missing table = nothing. */
export async function loadWorkToBillByJob(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (let i = 0; i < jobIds.length; i += 100) {
    const { data, error } = await orgDb(admin, orgId).from('lot_work_lines').select('job_id, qty, unit_price_cents').in('job_id', jobIds.slice(i, i + 100)).is('removed_at', null).is('invoice_id', null)
    if (error) {
      if (isMissingTable(error)) return out
      throw new Error(`lot work: ${error.message}`)
    }
    for (const r of asRows<{ job_id: string; qty: number | string; unit_price_cents: number }>(data)) out.set(r.job_id, (out.get(r.job_id) ?? 0) + lineTotalCents(Number(r.qty), r.unit_price_cents))
  }
  return out
}

export type AddLotWorkInput = { itemId: string; optionKey: string | null; qty: number; lineDate: string | null; priceCents: number | null; reason: string | null }

export function parseAddLotWork(body: unknown): { ok: true; value: AddLotWorkInput } | Fail {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (typeof b.itemId !== 'string' || !b.itemId) return { ok: false, status: 400, error: 'Pick an item from the price list' }
  if (typeof b.qty !== 'number') return { ok: false, status: 400, error: 'Quantity must be more than zero' }
  if (b.priceCents != null && !(typeof b.priceCents === 'number' && Number.isInteger(b.priceCents) && b.priceCents >= 0 && b.priceCents <= 100_000_000)) return { ok: false, status: 400, error: 'A price is not valid' }
  if (b.lineDate != null && !(typeof b.lineDate === 'string' && YMD.test(b.lineDate))) return { ok: false, status: 400, error: 'The date is not valid' }
  return { ok: true, value: { itemId: b.itemId, optionKey: typeof b.optionKey === 'string' && b.optionKey ? b.optionKey : null, qty: b.qty, lineDate: (b.lineDate as string | null | undefined) ?? null, priceCents: (b.priceCents as number | null | undefined) ?? null, reason: typeof b.reason === 'string' ? b.reason.trim().slice(0, 300) || null : null } }
}

/** Add one line to a lot job. The price comes from the customer's price list HERE; a different price needs `mayChangePrice` and a reason. */
export async function addLotWorkLine(admin: SupabaseClient, orgId: string, userId: string, jobId: string, input: AddLotWorkInput, mayChangePrice: boolean): Promise<{ ok: true; id: string } | Fail> {
  const lot = await loadLotContext(admin, jobId, orgId)
  if (!lot || !lot.customerId) return { ok: false, status: 404, error: 'That is not a lot job' }
  const item = (await loadCustomerCatalog(admin, orgId, lot.customerId)).find((i) => i.id === input.itemId)
  if (!item) return { ok: false, status: 404, error: 'That item is not on this builder’s price list' }
  const q = checkLotQty(input.qty, item.unit)
  if (!q.ok) return { ok: false, status: 400, error: q.error }
  const listed = resolveLinePrice({ item: { unit_price: item.unitPriceCents / 100, price_options: item.options.map((o) => ({ key: o.key, label: o.label, price: o.priceCents / 100 })) }, optionKey: input.optionKey })
  if (!listed.ok) return { ok: false, status: 400, error: listed.error === 'choose_option' ? `Pick a size for ${item.name}` : `That size is not offered for ${item.name}` }
  const listCents = Math.round(listed.line.unitPrice * 100)
  const refusal = priceChangeRefusal({ listCents, priceCents: input.priceCents, mayChangePrice, reason: input.reason })
  if (refusal) return { ok: false, status: mayChangePrice ? 400 : 403, error: refusal }
  const changed = input.priceCents != null && input.priceCents !== listCents
  const lineDate = input.lineDate ?? (await orgTodayYmd(admin, orgId))
  const { data, error } = await orgDb(admin, orgId)
    .from('lot_work_lines')
    .insert({ job_id: jobId, item_id: item.id, description: lineNameWithOption(item.name, listed.line.optionName).slice(0, 200), unit: item.unit || null, qty: q.qty, unit_price_cents: changed ? (input.priceCents as number) : listCents, list_price_cents: listCents, taxable: item.taxable, line_date: lineDate, price_reason: changed ? input.reason : null, added_by: userId })
    .select('id')
    .single()
  if (error || !data) return isMissingTable(error) ? NOT_READY : { ok: false, status: 500, error: 'Could not add the line' }
  // A price different from the list is a money decision: it goes on the job's history with its reason (who, when, old → new).
  if (changed) await recordJobChanges(admin, orgId, jobId, userId, 'billing', [{ field: 'lot_work_price', label: `Lot work price: ${item.name}`, old: dollars(listCents), new: dollars(input.priceCents as number) }], `Price changed on a lot work line: ${input.reason ?? ''}`)
  return { ok: true, id: String((data as { id: string }).id) }
}

export type LotWorkPatch = { qty?: number; lineDate?: string; priceCents?: number; reason?: string | null }

/** Change a line that is not invoiced yet. Quantity and date: anyone who may edit jobs. Price: money access + a reason. */
export async function updateLotWorkLine(admin: SupabaseClient, orgId: string, userId: string, jobId: string, lineId: string, patch: LotWorkPatch, mayChangePrice: boolean): Promise<{ ok: true } | Fail> {
  const db = orgDb(admin, orgId)
  const { data: cur, error } = await db.from('lot_work_lines').select(COLS).eq('id', lineId).eq('job_id', jobId).is('removed_at', null).maybeSingle()
  if (error) return isMissingTable(error) ? NOT_READY : { ok: false, status: 500, error: 'Could not read the line' }
  const row = cur as Row | null
  if (!row) return { ok: false, status: 404, error: 'Line not found' }
  if (row.invoice_id) return { ok: false, status: 409, error: 'This line is already on an invoice. Void that invoice to change it.' }
  const set: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.qty !== undefined) {
    const q = checkLotQty(patch.qty, row.unit)
    if (!q.ok) return { ok: false, status: 400, error: q.error }
    set.qty = q.qty
  }
  if (patch.lineDate !== undefined) {
    if (!YMD.test(patch.lineDate)) return { ok: false, status: 400, error: 'The date is not valid' }
    set.line_date = patch.lineDate
  }
  // The price is only a change when it differs from what is saved: the same price sent again writes nothing and needs no reason.
  let priceChange: { from: number; to: number } | null = null
  if (patch.priceCents !== undefined) {
    if (!Number.isInteger(patch.priceCents) || patch.priceCents < 0 || patch.priceCents > 100_000_000) return { ok: false, status: 400, error: 'A price is not valid' }
    if (patch.priceCents !== row.unit_price_cents) {
      const refusal = priceChangeRefusal({ listCents: row.unit_price_cents, priceCents: patch.priceCents, mayChangePrice, reason: patch.reason })
      if (refusal) return { ok: false, status: mayChangePrice ? 400 : 403, error: refusal }
      const base = row.list_price_cents ?? row.unit_price_cents
      set.unit_price_cents = patch.priceCents
      set.price_reason = patch.priceCents === base ? null : (patch.reason ?? '').trim().slice(0, 300) || null
      priceChange = { from: row.unit_price_cents, to: patch.priceCents }
    }
  }
  if (patch.qty !== undefined && Number(row.qty) === set.qty) delete set.qty
  if (patch.lineDate !== undefined && row.line_date === set.line_date) delete set.line_date
  if (Object.keys(set).length === 1) return { ok: true } // nothing differs: no write
  // Conditional: a line another tap just invoiced is not changed.
  const { data: done, error: upErr } = await db.from('lot_work_lines').update(set).eq('id', lineId).is('invoice_id', null).is('removed_at', null).select('id')
  if (upErr) return { ok: false, status: 500, error: 'Could not save the line' }
  if (asRows(done).length === 0) return { ok: false, status: 409, error: 'This line is already on an invoice.' }
  if (priceChange) await recordJobChanges(admin, orgId, jobId, userId, 'billing', [{ field: 'lot_work_price', label: `Lot work price: ${row.description}`, old: dollars(priceChange.from), new: dollars(priceChange.to) }], `Price changed on a lot work line: ${(patch.reason ?? '').trim()}`)
  return { ok: true }
}

export async function removeLotWorkLine(admin: SupabaseClient, orgId: string, jobId: string, lineId: string): Promise<{ ok: true } | Fail> {
  const { data, error } = await orgDb(admin, orgId).from('lot_work_lines').update({ removed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', lineId).eq('job_id', jobId).is('invoice_id', null).is('removed_at', null).select('id')
  if (error) return isMissingTable(error) ? NOT_READY : { ok: false, status: 500, error: 'Could not remove the line' }
  if (asRows(data).length === 0) return { ok: false, status: 409, error: 'This line is already on an invoice or gone.' }
  return { ok: true }
}

/**
 * Bill a lot: ONE draft job invoice holding every un-invoiced line (and only those). Needs the builder's PO # (the creator asks too).
 * Claim-then-add: the lines are linked to the new invoice with a conditional update (`invoice_id IS NULL`), so a double tap or two
 * people cannot bill the same line twice; the loser voids its empty draft.
 */
export async function invoiceLotWork(admin: SupabaseClient, orgId: string, userId: string, jobId: string): Promise<{ ok: true; invoice: JobInvoice } | Fail> {
  const lot = await loadLotContext(admin, jobId, orgId)
  if (!lot) return { ok: false, status: 404, error: 'That is not a lot job' }
  if (!lot.po) return { ok: false, status: 409, error: 'Add the builder’s PO # first' }
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('lot_work_lines').select(COLS).eq('job_id', jobId).is('removed_at', null).is('invoice_id', null).order('line_date', { ascending: true }).order('created_at', { ascending: true })
  if (error) return isMissingTable(error) ? NOT_READY : { ok: false, status: 500, error: 'Could not read the work' }
  const rows = asRows<Row>(data)
  if (rows.length === 0) return { ok: false, status: 409, error: 'There is no work to bill yet' }
  let invoice: JobInvoice
  try {
    invoice = await createInvoiceForJob(admin, jobId, userId, false)
  } catch (e) {
    if (e instanceof LotPoRequiredError) return { ok: false, status: 409, error: e.message }
    throw e
  }
  const { data: claimed, error: claimErr } = await db.from('lot_work_lines').update({ invoice_id: invoice.id, updated_at: new Date().toISOString() }).in('id', rows.map((r) => r.id)).is('invoice_id', null).is('removed_at', null).select(COLS)
  // The invoice is built from the rows the claim RETURNED (what is really ours now), never from the read before it.
  const mine = asRows<Row>(claimed).sort((a, b) => a.line_date.localeCompare(b.line_date) || a.id.localeCompare(b.id))
  if (claimErr || mine.length !== rows.length) {
    await voidInvoice(admin, invoice.id, 'Lot work was billed by someone else at the same time').catch((e) => console.error('[lot-work] could not void the empty draft', invoice.id, e))
    return { ok: false, status: 409, error: 'That work was just billed. Refresh the lot.' }
  }
  try {
    for (const r of mine) await addInvoiceItem(admin, invoice.id, { description: r.description, qty: Number(r.qty), unit_price_cents: r.unit_price_cents, taxable: r.taxable, lot_work_line_id: r.id })
  } catch (e) {
    // Void frees the lines again; nothing was sent.
    await voidInvoice(admin, invoice.id, 'Could not add the lot work lines').catch((v) => console.error('[lot-work] could not void a half-made draft', invoice.id, v))
    return { ok: false, status: 500, error: `Could not make the invoice: ${(e as Error).message}` }
  }
  const { data: fresh } = await db.from('job_invoices').select('*').eq('id', invoice.id).maybeSingle()
  return { ok: true, invoice: ((fresh as JobInvoice | null) ?? invoice) }
}
