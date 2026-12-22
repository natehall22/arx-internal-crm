import { listCountHistory } from '@/lib/inventory-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET /api/inventory/<id>/history — the item's count changes, newest first (managers only). */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  return answer(await listCountHistory(r.admin, r.actor, params.id))
}
