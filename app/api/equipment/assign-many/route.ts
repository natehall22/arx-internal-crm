import { assignManyEquipment } from '@/lib/equipment-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/**
 * POST { ids: uuid[], crewId? | holderId? } — assign several at once (managers; one audited writer call per piece). Answers each
 * piece's previous holder / crew so the screen's Undo sends them back: { ids, perPiece: { <id>: { holderId, crewId } } }.
 */
export async function POST(request: Request) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const target = body?.perPiece && typeof body.perPiece === 'object' ? body.perPiece : { holderId: body?.holderId ?? null, crewId: body?.crewId ?? null }
  return answer(await assignManyEquipment(r.admin, r.actor, body?.ids, target))
}
