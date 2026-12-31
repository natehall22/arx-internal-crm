import { hqJson, requireHqApi } from '@/lib/hq/access'
import { saveCard } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Change HQ's own card for a customer (never the company itself). */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const { person, error } = await requireHqApi()
  if (error) return error
  const body: unknown = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return hqJson({ error: 'Invalid request' }, 400)
  const r = await saveCard(createServiceClient(), person, params.id, body as Record<string, unknown>)
  return r.ok ? hqJson({ ok: true, key: r.key }) : hqJson({ error: r.error }, r.status)
}
