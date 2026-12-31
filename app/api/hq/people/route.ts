import { hqJson, requireHqApi } from '@/lib/hq/access'
import { addRequest } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Add someone to New people by hand. */
export async function POST(request: Request) {
  const { error } = await requireHqApi()
  if (error) return error
  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const r = await addRequest(createServiceClient(), 'by_hand', { id: b.id, name: b.name, company: b.company, email: b.email, phone: b.phone, details: b.details })
  return r.ok ? hqJson({ ok: true }) : hqJson({ error: r.error }, r.status)
}
