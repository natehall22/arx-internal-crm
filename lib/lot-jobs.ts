/**
 * A "lot job" = a job whose property is a builder's lot (properties.community set; Work → Developments). Server only.
 * ONE rule lives here: a lot job cannot be invoiced until it carries the builder's PO number (production_jobs.customer_po, the same
 * column every job invoice already copies by trigger). Every invoice door asks `lotPoRefusal` before it makes or sends an invoice.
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

export type LotContext = { jobId: string; orgId: string; customerId: string | null; propertyId: string; community: string; po: string | null }

/** `failed` = a read errored, so "is this a lot?" is unknown (the PO rule treats unknown as refuse; everything else treats it as not a lot). */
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
  const { data: prop, error } = await orgDb(admin, job.org_id).from('properties').select('community').eq('id', job.property_id).maybeSingle()
  if (error) return { lot: null, failed: !isMissingColumn(error, 'community') && !isMissingTable(error) } // no properties / community yet = no lots exist
  const community = ((prop as { community?: string | null } | null)?.community ?? '').trim()
  if (!community) return { lot: null, failed: false }
  return { lot: { jobId: job.id, orgId: job.org_id, customerId: job.customer_id, propertyId: job.property_id, community, po: job.customer_po?.trim() || null }, failed: false }
}

/** The lot a job sits on, or null when it is not a lot job (no property, no community, or the columns are not there yet). */
export async function loadLotContext(admin: SupabaseClient, jobId: string, orgId?: string): Promise<LotContext | null> {
  return (await readLotContext(admin, jobId, orgId)).lot
}

/** Pure: the sentence to show, or null when the job may be invoiced. */
export function lotPoRefusalFor(lot: Pick<LotContext, 'po'> | null): string | null {
  return lot && !lot.po ? LOT_PO_MESSAGE : null
}

/** The PO rule FAILS CLOSED: a read that errors refuses ("couldn't check"), it never lets a lot through unchecked. */
export async function lotPoRefusal(admin: SupabaseClient, jobId: string, orgId?: string): Promise<string | null> {
  const r = await readLotContext(admin, jobId, orgId)
  if (r.failed) return LOT_PO_UNKNOWN_MESSAGE
  return lotPoRefusalFor(r.lot)
}

/** Throws LotPoRequiredError for a lot job with no PO, or when that could not be checked (the creators in lib/invoices.ts call this first). */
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
