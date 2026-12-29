import { NextResponse } from 'next/server'

import { loadPapersView, setPapersBlock } from '@/lib/trade-papers-db'
import { papersAnswer, papersRequest } from '@/lib/trade-papers-route'

export const dynamic = 'force-dynamic'

/** Every trade partner's papers (lib/trade-papers.ts `PapersView`). `{ on: false }` = switched off or not ready. */
export async function GET() {
  const r = await papersRequest()
  if (r instanceof Response) return r
  const res = await loadPapersView(r.admin, r.actor)
  return res.ok ? NextResponse.json(res.view) : papersAnswer(res)
}

/** Owners: { block } — stop scheduling crews with out-of-date papers. */
export async function PUT(request: Request) {
  const r = await papersRequest(request)
  if (r instanceof Response) return r
  return papersAnswer(await setPapersBlock(r.admin, r.actor, r.body?.block))
}
