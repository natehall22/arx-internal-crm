import { NextResponse } from 'next/server'

import { problemPhotoUrl, registerProblemPhoto } from '@/lib/equipment-logs-db'
import { listEquipment } from '@/lib/equipment-db'
import { stockRequest } from '@/lib/stock-route'

export const dynamic = 'force-dynamic'

/** GET ?log=<problem id> — the problem's picture (a short-lived link), for someone who may see the piece. */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const url = await problemPhotoUrl(r.admin, r.actor, params.id, new URL(request.url).searchParams.get('log') ?? '')
  return url ? NextResponse.redirect(url) : NextResponse.json({ error: 'No picture' }, { status: 404 })
}

/** POST { problemId } — a signed upload for a problem's picture (before the problem is sent). Anyone who may report on the piece. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  const list = await listEquipment(r.admin, r.actor, new Date(), { places: false })
  if (!list.ready || !list.rows.some((x) => x.id === params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = (await request.json().catch(() => null)) as { problemId?: unknown } | null
  const res = await registerProblemPhoto(r.admin, r.actor.orgId, params.id, body?.problemId, { crewSubId: null, userId: r.actor.id })
  return 'ok' in res ? NextResponse.json({ error: res.error }, { status: res.status }) : NextResponse.json(res)
}
