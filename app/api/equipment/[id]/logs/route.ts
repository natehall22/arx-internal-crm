import { NextResponse } from 'next/server'

import { addEquipmentLog, listEquipmentLogs } from '@/lib/equipment-logs-db'
import { answer, stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET — the piece's history, newest first (same visibility as the list). No money. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const res = await listEquipmentLogs(r.admin, r.actor, params.id)
  return res.ok ? NextResponse.json(res) : answer(res)
}

/** POST { id?, kind: 'service' | 'repair' | 'inspection', loggedOn?, meter?, note?, resolves?: problemIds } — managers only. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  return answer(await addEquipmentLog(r.admin, r.actor, params.id, await request.json().catch(() => null)), 201)
}
