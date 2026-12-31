import { hqJson, requireHqApi } from '@/lib/hq/access'
import { addNote, setAskDone } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const read = async (request: Request) => ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>

/** Write down a call, a note or something they asked for. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { person, error } = await requireHqApi()
  if (error) return error
  const r = await addNote(createServiceClient(), person, params.id, await read(request))
  return r.ok ? hqJson({ ok: true }) : hqJson({ error: r.error }, r.status)
}

/** Something they asked for: done, or open again. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const { person, error } = await requireHqApi()
  if (error) return error
  const body = await read(request)
  const r = await setAskDone(createServiceClient(), person, params.id, body.id, body.done)
  return r.ok ? hqJson({ ok: true }) : hqJson({ error: r.error }, r.status)
}
