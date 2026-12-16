import { customerInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'

import { billingRouteAuth } from '@/lib/service-billing-access'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

/**
 * PATCH { po: string | null } — the customer's default PO number (e.g. a builder's blanket PO). New invoices without a job
 * copy it into their PO field (lib/invoices.ts createServiceInvoiceFromLines); invoices already made keep theirs. Same gate
 * as the customer's other invoice settings (service plans on, money:record).
 * PATCH { lotPoRequired: boolean } — the builder's "Requires a PO to invoice" for its lot jobs (default off), same gate.
 */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const ctx = await billingRouteAuth()
  if (ctx instanceof Response) return ctx
  if (!(await customerInScope(ctx.admin, ctx.orgId, ctx.scope, params.id))) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { po?: unknown; lotPoRequired?: unknown } | null
  // A builder's "Requires a PO to invoice" (lot jobs; lib/lot-jobs.ts). Its own key, saved alone: never touches the default PO.
  if (body && 'lotPoRequired' in body) {
    if (typeof body.lotPoRequired !== 'boolean') return NextResponse.json({ error: 'Bad request' }, { status: 400 })
    const { data, error } = await orgDb(ctx.admin, ctx.orgId).from('customers').update({ lot_po_required: body.lotPoRequired }).eq('id', params.id).select('id').maybeSingle()
    if (error) {
      if (isMissingColumn(error, 'lot_po_required')) return NextResponse.json({ error: 'This setting needs a database update first (migration 202612160010).' }, { status: 409 })
      return NextResponse.json({ error: 'Could not save' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    return NextResponse.json({ ok: true, lotPoRequired: body.lotPoRequired })
  }
  if (!body || !('po' in body) || (body.po !== null && typeof body.po !== 'string')) return NextResponse.json({ error: 'Type the PO number' }, { status: 400 })
  const po = typeof body.po === 'string' ? body.po.trim() : ''
  if (po.length > 60) return NextResponse.json({ error: 'A PO number is at most 60 characters' }, { status: 400 })
  const { data, error } = await orgDb(ctx.admin, ctx.orgId).from('customers').update({ default_po: po || null }).eq('id', params.id).select('id').maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'default_po')) return NextResponse.json({ error: 'A default PO needs a database update first (migration 202611300220).' }, { status: 409 })
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
  if (!data) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
  return NextResponse.json({ ok: true, po: po || null })
}
