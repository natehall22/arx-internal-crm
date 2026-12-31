import { hqJson, requireHqApi } from '@/lib/hq/access'
import { closeRequest, requestToCustomer } from '@/lib/hq/store'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Someone on New people: make them a customer (HQ's own card; no CRM is made), or take them off the list. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { person, error } = await requireHqApi()
  if (error) return error
  const { action } = ((await request.json().catch(() => null)) ?? {}) as { action?: unknown }
  const admin = createServiceClient()
  if (action === 'customer') {
    const r = await requestToCustomer(admin, person, params.id)
    return r.ok ? hqJson({ ok: true, key: r.key }) : hqJson({ error: r.error }, r.status)
  }
  if (action === 'no') {
    const r = await closeRequest(admin, person, params.id)
    return r.ok ? hqJson({ ok: true }) : hqJson({ error: r.error }, r.status)
  }
  return hqJson({ error: 'Invalid request' }, 400)
}
