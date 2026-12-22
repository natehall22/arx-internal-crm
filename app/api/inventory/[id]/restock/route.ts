import { prepareRestock } from '@/lib/inventory-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * POST /api/inventory/<id>/restock { vendorId?, items: [{ id, quantity }] } — a copyable order list and (Tasks on) one Task to place
 * it. No purchase order is made (see lib/inventory-db.ts prepareRestock). <id> is the item the person tapped; it must be one of the items.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('inventory')
  if (r instanceof Response) return r
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const items = Array.isArray(body.items) ? body.items : []
  if (!items.some((i) => i && typeof i === 'object' && (i as { id?: unknown }).id === params.id)) return answer({ ok: false, status: 400, error: 'Pick at least one item' })
  const tasksOn = await isOrgFeatureOn(r.actor.orgId, 'reminders').catch(() => false)
  return answer(await prepareRestock(r.admin, { ...r.actor, name: r.profile.full_name ?? null }, { vendorId: body.vendorId, items }, { tasksOn }), 201)
}
