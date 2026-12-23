/**
 * POST /api/calendar/deal-names  { ids: string[] }  ->  { names: Record<id, name> }
 *
 * Deal names for calendar labels, for people on the team / region / company calendar (deriveCalendarAccess != 'none': admins, ops,
 * regional / team managers and anyone granted a scheduling permission; never a field role), limited to the deals that level covers. Their browser token can no longer read other reps' deals
 * when they are a closer (restrictive closer_own_records on opportunities, migration 202612220237), so the label is read here with the
 * service client, pinned to their company. Name only: no amount, owner or status. Everyone else gets 403 and reads their own deals
 * with their token as before.
 */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { readCalendarDealNames } from '@/lib/calendar-deal-names'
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
  const raw: unknown[] = Array.isArray(body?.ids) ? body.ids : []
  const ids: string[] = Array.from(new Set(raw.filter((x): x is string => typeof x === 'string' && UUID.test(x)))).slice(0, 2000)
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
  const access = deriveCalendarAccess({ ...profile, custom_role: customRole })
  if (access === 'none') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Only deals the person's calendar level covers: the company (admin), their region, or their team (lib/calendar-deal-names.ts).
  let names: Record<string, string>
  try {
    names = await readCalendarDealNames(admin, profile, access, ids)
  } catch {
    return NextResponse.json({ error: 'Could not load deal names' }, { status: 500 })
  }
  return NextResponse.json({ names })
}
