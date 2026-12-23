import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { areaSuggestionsOn, GOPHER_SETTINGS_KEY } from '@/lib/gopher/settings'
import { GOPHER_FEATURE } from '@/lib/gopher/suggestions'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { mergeOrgSettings } from '@/lib/org-settings'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Owners of a company that has the paid add-on. */
async function ownerAuth() {
  let profile: Awaited<ReturnType<typeof requireAuthApi>>['profile']
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!(await isOrgFeatureOn(profile.org_id, GOPHER_FEATURE))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can change this' }, { status: 403 })
  return { admin: createServiceClient(), orgId: profile.org_id }
}

/** Are busy-area suggestions on for this company? */
export async function GET() {
  const ctx = await ownerAuth()
  if (ctx instanceof Response) return ctx
  const { data, error } = await ctx.admin.from('orgs').select(`stored:settings->${GOPHER_SETTINGS_KEY}`).eq('id', ctx.orgId).maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  return NextResponse.json({ areas: areaSuggestionsOn((data as { stored?: unknown } | null)?.stored) })
}

/** PATCH { areas: boolean } — off = no new suggestions (what the add-on answers when asked is unchanged). */
export async function PATCH(request: Request) {
  const ctx = await ownerAuth()
  if (ctx instanceof Response) return ctx
  const areas = ((await request.json().catch(() => null)) as { areas?: unknown } | null)?.areas
  if (typeof areas !== 'boolean') return NextResponse.json({ error: 'Turn it on or off' }, { status: 400 })
  const { error } = await mergeOrgSettings(ctx.admin, ctx.orgId, { areas }, { path: [GOPHER_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return NextResponse.json({ areas })
}
