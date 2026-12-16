import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { saveUserDashboardLayout } from '@/lib/dashboard-cards-server'
import { getOrgFeatures } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type Profile = Parameters<typeof saveUserDashboardLayout>[1]

/** The caller (the layout is ALWAYS their own: no id is taken from the request), their company's settings and features. */
async function context() {
  let profile: Profile
  try {
    profile = (await requireAuthApi()).profile as unknown as Profile
  } catch {
    return null
  }
  const admin = createServiceClient()
  const [{ data: org }, features] = await Promise.all([
    admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle(),
    getOrgFeatures(profile.org_id),
  ])
  return { admin, profile, settings: (org as { settings?: unknown } | null)?.settings, features }
}

/** PUT { cards: string[] } — save MY dashboard layout (only cards I may see right now; anything else is refused). */
export async function PUT(request: Request) {
  const ctx = await context()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const r = await saveUserDashboardLayout(ctx.admin, ctx.profile, ctx.settings, ctx.features, await request.json().catch(() => null))
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}

/** DELETE — back to my role's standard layout. */
export async function DELETE() {
  const ctx = await context()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const r = await saveUserDashboardLayout(ctx.admin, ctx.profile, ctx.settings, ctx.features, null, { reset: true })
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}
