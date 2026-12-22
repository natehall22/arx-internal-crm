/**
 * POST /api/calendar/deal-names  { ids: string[] }  ->  { names: Record<id, name> }
 *
 * Deal names for calendar labels, for people who see the company-wide calendar (deriveCalendarAccess != 'none': admins, ops,
 * regional / team managers and anyone granted a scheduling permission). Their browser token can no longer read other reps' deals
 * when they are a closer (restrictive closer_own_records on opportunities, migration 202612220237), so the label is read here with the
 * service client, pinned to their company. Name only: no amount, owner or status. Everyone else gets 403 and reads their own deals
 * with their token as before.
 */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { chunks } from '@/lib/id-chunks'
import { deriveCalendarAccess } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: Request) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = await request.json().catch(() => ({}))
  const ids = Array.from(new Set((Array.isArray(body?.ids) ? body.ids : []).filter((x: unknown): x is string => typeof x === 'string' && UUID.test(x)))).slice(0, 2000)
  if (ids.length === 0) return NextResponse.json({ names: {} })

  const admin = createServiceClient()
  let customRole: unknown = null
  if (profile.custom_role_id) {
    const { data } = await admin
      .from('custom_roles')
      .select('id, name, display_name, role_permissions(permission:permissions(name))')
      .eq('id', profile.custom_role_id)
      .eq('org_id', profile.org_id)
      .maybeSingle()
    customRole = data ?? null
  }
  if (deriveCalendarAccess({ ...profile, custom_role: customRole }) === 'none') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const names: Record<string, string> = {}
  for (const part of chunks(ids)) {
    const { data, error } = await admin.from('opportunities').select('id, name').eq('org_id', profile.org_id).in('id', part)
    if (error) return NextResponse.json({ error: 'Could not load deal names' }, { status: 500 })
    for (const o of (data ?? []) as Array<{ id: string; name: string | null }>) names[o.id] = o.name || ''
  }
  return NextResponse.json({ names })
}
