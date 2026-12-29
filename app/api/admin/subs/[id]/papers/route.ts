import { finishPaperUpload, savePapers, startPaperUpload } from '@/lib/trade-papers-db'
import { papersAnswer, papersRequest } from '@/lib/trade-papers-route'

export const dynamic = 'force-dynamic'

/** Save the dates, the license number and the W-9 mark (only what is sent). */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const r = await papersRequest(request)
  if (r instanceof Response) return r
  return papersAnswer(await savePapers(r.admin, r.actor, params.id, r.body))
}

/** Upload a paper: { kind, filename, size } gives an upload slot; { kind, paperId } records the file once it has arrived. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const r = await papersRequest(request)
  if (r instanceof Response) return r
  return papersAnswer(r.body?.paperId ? await finishPaperUpload(r.admin, r.actor, params.id, r.body) : await startPaperUpload(r.admin, r.actor, params.id, r.body))
}
