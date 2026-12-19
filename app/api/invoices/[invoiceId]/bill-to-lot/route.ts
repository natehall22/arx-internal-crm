import { NextRequest, NextResponse } from 'next/server'

import { categoryScopeOf, invoiceInScope, jobHiddenFrom, recordHiddenFrom } from '@/lib/category-scope'
import { billInvoiceToLot, loadBillToLotOptions } from '@/lib/lot-po-billing-db'
import { lotBillingGate } from '@/lib/lot-work-access'

export const dynamic = 'force-dynamic'

/** GET — the lots of the same builder this invoice may be billed on (PO #, Left), or `{ available: false }` (hide the picker). */
export async function GET(_req: NextRequest, { params }: { params: { invoiceId: string } }) {
  const g = await lotBillingGate()
  if (!g.ok) return g.res
  const { c } = g
  if (await recordHiddenFrom(c.admin, c.profile, params.invoiceId, invoiceInScope)) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  return NextResponse.json(await loadBillToLotOptions(c.admin, c.orgId, params.invoiceId, categoryScopeOf(c.profile)))
}

/** POST { targetJobId: string | null } — bill this DRAFT invoice on that lot's PO (null = back on its own PO). Never refused on budget. */
export async function POST(req: NextRequest, { params }: { params: { invoiceId: string } }) {
  const g = await lotBillingGate()
  if (!g.ok) return g.res
  const { c } = g
  if (await recordHiddenFrom(c.admin, c.profile, params.invoiceId, invoiceInScope)) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  const body = (await req.json().catch(() => null)) as { targetJobId?: unknown } | null
  const raw = body?.targetJobId
  if (raw !== null && typeof raw !== 'string') return NextResponse.json({ error: 'Pick a lot' }, { status: 400 })
  const targetJobId = typeof raw === 'string' && raw ? raw : null
  if (targetJobId && (await jobHiddenFrom(c.admin, c.profile, targetJobId))) return NextResponse.json({ error: 'That lot was not found' }, { status: 404 })
  const r = await billInvoiceToLot(c.admin, c.orgId, c.userId, { invoiceId: params.invoiceId, targetJobId })
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status })
}
