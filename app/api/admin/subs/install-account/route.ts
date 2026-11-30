import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { loadInstallAccountState, saveInstallAccount } from '@/lib/install-account-db'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

// Same people who may open the crews page (app/api/admin/subs/route.ts).
const VIEW_ROLES = ['admin', 'regional_manager', 'operations', 'manager', 'sales_manager', 'owner']

/** Who crews share their calendar with. Everyone who sees the page reads the current account; only owners get the list. */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!VIEW_ROLES.includes(profile.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  try {
    const canChange = isSuperAdmin(profile)
    const state = await loadInstallAccountState(createServiceClient(), profile.org_id, canChange)
    return NextResponse.json({ canChange, ...state })
  } catch (e) {
    console.error('install-account GET failed', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Owners only: choose the account. Body: { userId }. */
export async function PUT(request: NextRequest) {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change this.' }, { status: 403 })
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  let body: { userId?: unknown } = {}
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  try {
    const result = await saveInstallAccount(createServiceClient(), profile.org_id, String(body.userId ?? ''))
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('install-account PUT failed', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
