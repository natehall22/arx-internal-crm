/**
 * A "lot job" = a job whose property is a builder's lot (properties.community set; Work → Developments). Server only.
 * ONE rule lives here: a lot job cannot be invoiced until it carries the builder's PO number (production_jobs.customer_po, the same
 * column every job invoice already copies by trigger). Every invoice door asks `lotPoRefusal` before it makes or sends an invoice.
 * Nothing here applies to a job without a community, so a roofing company's jobs are untouched.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

export const LOT_PO_MESSAGE = 'Add the builder’s PO # first'

export class LotPoRequiredError extends Error {
  readonly code = 'lot_po_required'
  constructor() {
    super(LOT_PO_MESSAGE)
  }
}

export type LotContext = { jobId: string; orgId: string; customerId: string | null; propertyId: string; community: string; po: string | null }

/**
 * The lot a job sits on, or null when it is not a lot job (no property, no community, or the columns are not there yet).
 * The job id comes from a caller that already checked it belongs to the company; the company used for the property read is the
 * job row's own, so a wrong id can never reach another company's property.
 */
export async function loadLotContext(admin: SupabaseClient, jobId: string, orgId?: string): Promise<LotContext | null> {
  // With an orgId the read is company-scoped; the invoice creators (which only hold a job id the route already checked) pass none.
  const read = (cols: string) => {
    // org-scope-ok: orgId given = scoped below; without it the caller verified jobId in its own company, and the org used for the property read is this row's own
    const q = admin.from('production_jobs').select(cols).eq('id', jobId)
    return (orgId ? q.eq('org_id', orgId) : q).maybeSingle()
  }
  let res: { data: unknown; error: unknown } = await read('id, org_id, customer_id, property_id, customer_po')
  // Before migration 202611300180 there is no customer_po.
  if (res.error) res = await read('id, org_id, customer_id, property_id')
  const job = res.data as { id: string; org_id: string; customer_id: string | null; property_id: string | null; customer_po?: string | null } | null
  if (!job || !job.property_id || (orgId && job.org_id !== orgId)) return null
  const { data: prop, error } = await orgDb(admin, job.org_id).from('properties').select('community').eq('id', job.property_id).maybeSingle()
  const community = ((prop as { community?: string | null } | null)?.community ?? '').trim()
  if (error || !community) return null
  return { jobId: job.id, orgId: job.org_id, customerId: job.customer_id, propertyId: job.property_id, community, po: job.customer_po?.trim() || null }
}

/** Pure: the sentence to show, or null when the job may be invoiced. */
export function lotPoRefusalFor(lot: Pick<LotContext, 'po'> | null): string | null {
  return lot && !lot.po ? LOT_PO_MESSAGE : null
}

export async function lotPoRefusal(admin: SupabaseClient, jobId: string, orgId?: string): Promise<string | null> {
  return lotPoRefusalFor(await loadLotContext(admin, jobId, orgId))
}

/** Throws LotPoRequiredError for a lot job with no PO (the creators in lib/invoices.ts call this first). */
export async function assertLotPo(admin: SupabaseClient, jobId: string | null | undefined): Promise<void> {
  if (!jobId) return
  if (await lotPoRefusal(admin, jobId)) throw new LotPoRequiredError()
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
