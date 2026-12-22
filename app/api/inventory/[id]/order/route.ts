import { draftRestockOrder } from '@/lib/inventory-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * POST /api/inventory/<id>/order { jobId, vendorId, items: [{ id, quantity }] } — starts a DRAFT purchase order (never sent) through
 * the existing PO writer. <id> is the item the person tapped; it must be one of the items.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const items = Array.isArray(body.items) ? body.items : []
  if (!items.some((i) => i && typeof i === 'object' && (i as { id?: unknown }).id === params.id)) return answer({ ok: false, status: 400, error: 'Pick at least one item' })
  return answer(await draftRestockOrder(r.admin, r.actor, r.profile, { jobId: body.jobId, vendorId: body.vendorId, items }), 201)
}
