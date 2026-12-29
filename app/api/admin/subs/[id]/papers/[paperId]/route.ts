import { NextResponse } from 'next/server'

import { paperUrl, removePaper } from '@/lib/trade-papers-db'
import { papersAnswer, papersRequest } from '@/lib/trade-papers-route'

export const dynamic = 'force-dynamic'

/** Opens the file (a link that works for five minutes). */
export async function GET(_request: Request, { params }: { params: { id: string; paperId: string } }) {
  const r = await papersRequest()
  if (r instanceof Response) return r
  const res = await paperUrl(r.admin, r.actor, params.id, params.paperId)
  return res.ok ? NextResponse.redirect(res.url) : papersAnswer(res)
}

/** Takes the file off the list. */
export async function DELETE(request: Request, { params }: { params: { id: string; paperId: string } }) {
  const r = await papersRequest(request)
  if (r instanceof Response) return r
  return papersAnswer(await removePaper(r.admin, r.actor, params.id, params.paperId))
}
