import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadSoftWashSubOwed, markSoftWashSubPaid } from '@/lib/soft-wash-money'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** "Soft wash sub owed" (lib/soft-wash-money.ts). Owners only: it is money owed to a sub. */
async function owner(request: Request | null) {
  if (request && crossSiteWrite(request)) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) } as const
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  }
  if (!isSuperAdmin(profile as never)) return { error: NextResponse.json({ error: 'Only owners can see this' }, { status: 403 }) } as const
  return { admin: createServiceClient(), orgId: profile.org_id as string, userId: profile.id as string } as const
}

/** GET → { on, rows } (on = the softWash switch; rows = owed + the last 30 paid) or { notReady: true }. */
export async function GET() {
  const a = await owner(null)
  if ('error' in a) return a.error
  const on = (await loadOrgFeatures(a.admin, a.orgId)).softWash
  try {
    const r = await loadSoftWashSubOwed(a.admin, a.orgId)
    if (r === 'not_ready') return NextResponse.json({ on, notReady: true, rows: [] })
    return NextResponse.json({ on, rows: r.rows })
  } catch (e) {
    console.error('GET /api/admin/soft-wash/sub-owed failed', e)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}

/** POST { visitId } → mark the sub paid for that wash (once). */
export async function POST(request: Request) {
  const a = await owner(request)
  if ('error' in a) return a.error
  const body = (await request.json().catch(() => ({}))) as { visitId?: unknown }
  if (typeof body.visitId !== 'string' || !UUID_RE.test(body.visitId)) return NextResponse.json({ error: 'Pick a wash' }, { status: 400 })
  const r = await markSoftWashSubPaid(a.admin, a.orgId, body.visitId, a.userId)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true })
}
