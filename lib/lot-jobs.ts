/**
 * A "lot job" = a job whose property is a builder's lot (properties.community set; Work → Developments). Server only.
 * ONE rule lives here: a lot job of a builder whose "Requires a PO to invoice" setting is on (customers.lot_po_required, default OFF:
 * owner decision 2026-12-15, the PO is optional and never blocks) cannot be invoiced until it carries the builder's PO number
 * (production_jobs.customer_po, the same column every job invoice already copies by trigger). Every invoice door asks `lotPoRefusal`
 * before it makes or sends an invoice; the board chips and the lot job card read `poRequired` from the same context.
 * Nothing here applies to a job without a community, so a roofing company's jobs are untouched.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const LOT_PO_MESSAGE = 'Add the builder’s PO # first'
export const LOT_PO_UNKNOWN_MESSAGE = 'Couldn’t check the builder’s PO # right now. Try again in a moment.'

export class LotPoRequiredError extends Error {
  readonly code = 'lot_po_required'
  constructor(message: string = LOT_PO_MESSAGE) {
    super(message)
  }
}

export type LotContext = {
  jobId: string
  orgId: string
  customerId: string | null
  propertyId: string
  community: string
  po: string | null
  /** The builder (the lot's owner) has "Requires a PO to invoice" on. Off when the setting or its column is missing. */
  poRequired: boolean
}

/**
 * Builders (customer ids) whose "Requires a PO to invoice" setting is on. Before migration 202612160010 the column is missing = nobody
 * (the owner's default). Any other read error THROWS: the invoice doors then refuse ("couldn't check"), the board shows no chip.
 */
export async function loadPoRequiredBuilders(admin: SupabaseClient, orgId: string, customerIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = Array.from(new Set(customerIds.filter(Boolean)))
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await orgDb(admin, orgId).from('customers').select('id, lot_po_required').in('id', ids.slice(i, i + 100))
    if (error) {
      if (isMissingColumn(error, 'lot_po_required')) return new Set()
      throw new Error(`lot PO setting read failed: ${error.message}`)
    }
    for (const c of (data ?? []) as Array<{ id: string; lot_po_required?: boolean | null }>) if (c.lot_po_required === true) out.add(c.id)
  }
  return out
}

/**
 * The builder's "Requires a PO to invoice" for the Customer File's invoice settings: shown only for a customer with lots (active
 * properties in a development). null = not shown (no lots, the column is not there yet, or a read failed: never a 500 for the card).
 */
export async function loadLotPoSetting(admin: SupabaseClient, orgId: string, customerId: string): Promise<{ required: boolean } | null> {
  const db = orgDb(admin, orgId)
  const { count, error: lotsError } = await db.from('properties').select('id', { count: 'exact', head: true }).eq('customer_id', customerId).eq('active', true).not('community', 'is', null).neq('community', '')
  if (lotsError || !count) return null
  const { data, error } = await db.from('customers').select('lot_po_required').eq('id', customerId).maybeSingle()
  if (error || !data) return null
  return { required: (data as { lot_po_required?: boolean | null }).lot_po_required === true }
}

/** `failed` = a read errored: "is this a lot?" (lot null) or its builder's PO setting (lot set) is unknown. The PO rule refuses on it; other readers take `lot`. */
async function readLotContext(admin: SupabaseClient, jobId: string, orgId?: string): Promise<{ lot: LotContext | null; failed: boolean }> {
  // With an orgId the read is company-scoped; the invoice creators (which only hold a job id the route already checked) pass none.
  const read = (cols: string) => {
    // org-scope-ok: orgId given = scoped below; without it the caller verified jobId in its own company, and the org used for the property read is this row's own
    const q = admin.from('production_jobs').select(cols).eq('id', jobId)
    return (orgId ? q.eq('org_id', orgId) : q).maybeSingle()
  }
  let res: { data: unknown; error: { code?: string; message?: string } | null } = await read('id, org_id, customer_id, property_id, customer_po')
  // Before migration 202611300180 there is no customer_po.
  if (res.error && isMissingColumn(res.error, 'customer_po')) res = await read('id, org_id, customer_id, property_id')
  if (res.error) return { lot: null, failed: true }
  const job = res.data as { id: string; org_id: string; customer_id: string | null; property_id: string | null; customer_po?: string | null } | null
  if (!job || !job.property_id || (orgId && job.org_id !== orgId)) return { lot: null, failed: false }
  const { data: prop, error } = await orgDb(admin, job.org_id).from('properties').select('community, customer_id').eq('id', job.property_id).maybeSingle()
  if (error) return { lot: null, failed: !isMissingColumn(error, 'community') && !isMissingTable(error) } // no properties / community yet = no lots exist
  const p = prop as { community?: string | null; customer_id?: string | null } | null
  const community = (p?.community ?? '').trim()
  if (!community) return { lot: null, failed: false }
  // The builder = the lot's owner (what the board groups by); the job's own customer when the property has none.
  const builderId = p?.customer_id ?? job.customer_id
  const lot = { jobId: job.id, orgId: job.org_id, customerId: job.customer_id, propertyId: job.property_id, community, po: job.customer_po?.trim() || null, poRequired: false }
  try {
    lot.poRequired = builderId ? (await loadPoRequiredBuilders(admin, job.org_id, [builderId])).has(builderId) : false
  } catch (e) {
    // The lot is known; only its PO setting is not. The PO rule refuses ("couldn't check"); every other reader still gets the lot.
    console.error('[lot-po] setting read failed', e)
    return { lot: { ...lot, poRequired: true }, failed: true }
  }
  return { lot, failed: false }
}

/** The lot a job sits on, or null when it is not a lot job (no property, no community, or the columns are not there yet). */
export async function loadLotContext(admin: SupabaseClient, jobId: string, orgId?: string): Promise<LotContext | null> {
  return (await readLotContext(admin, jobId, orgId)).lot
}

/** Pure: the sentence to show, or null when the job may be invoiced. Only a builder that requires a PO is ever refused. */
export function lotPoRefusalFor(lot: Pick<LotContext, 'po' | 'poRequired'> | null): string | null {
  return lot && lot.poRequired && !lot.po ? LOT_PO_MESSAGE : null
}

/** The PO rule FAILS CLOSED: a read that errors refuses ("couldn't check"), it never lets a lot through unchecked. */
export async function lotPoRefusal(admin: SupabaseClient, jobId: string, orgId?: string): Promise<string | null> {
  const r = await readLotContext(admin, jobId, orgId)
  if (r.failed) return LOT_PO_UNKNOWN_MESSAGE
  return lotPoRefusalFor(r.lot)
}

/** Throws LotPoRequiredError for a lot job with no PO whose builder requires one, or when that could not be checked (the creators in lib/invoices.ts call this first). */
export async function assertLotPo(admin: SupabaseClient, jobId: string | null | undefined): Promise<void> {
  if (!jobId) return
  const refusal = await lotPoRefusal(admin, jobId)
  if (refusal) throw new LotPoRequiredError(refusal)
}

/**
 * A void invoice frees the lot work lines it billed: they are un-invoiced again and the next invoice picks them up.
 * Best effort and never blocks a void (a database without migration 202612010070 has no such table).
 */
export async function freeLotWorkLines(admin: SupabaseClient, invoiceId: string): Promise<void> {
  // org-scope-ok: invoiceId was verified in the caller's company (voidInvoice callers use findOrgInvoice); a line points at ONE invoice
  const { error } = await admin.from('lot_work_lines').update({ invoice_id: null, updated_at: new Date().toISOString() }).eq('invoice_id', invoiceId)
  if (error && (error as { code?: string }).code !== '42P01' && (error as { code?: string }).code !== 'PGRST205') console.error('[lot-work] could not free the lines of a void invoice', invoiceId, error)
}
