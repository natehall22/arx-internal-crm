import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import { createServiceClient } from '@/lib/supabase/service'
import { dealHiddenFrom } from '@/lib/category-scope'
import { canRepAccessOpportunity } from '@/lib/deal-scope'
import { saveDealSaleCredit, type SaleCreditChange } from '@/lib/deal-sale-credit'
import { isSuperAdmin } from '@/lib/super-admin'

export const dynamic = 'force-dynamic'

export async function PATCH(request: NextRequest) {
  let profile
  try {
    const ctx = await requireAuthApi()
    profile = ctx.profile
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!(await payrollAdminAllowed(profile)) && !isSuperAdmin(profile)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await request.json().catch(() => ({}))) as {
    opportunity_id?: unknown
    is_self_generated?: unknown
    /** Optional: the setter / closer changed in the SAME save, so the rule "a self-generated deal has no separate setter" is checked on the combined result. */
    setter_user_id?: unknown
    owner_user_id?: unknown
    reason?: unknown
  }
  if (typeof body.opportunity_id !== 'string' || !body.opportunity_id.trim()) {
    return NextResponse.json({ error: 'opportunity_id is required' }, { status: 400 })
  }
  const next: SaleCreditChange = {}
  if (body.is_self_generated !== undefined) {
    if (typeof body.is_self_generated !== 'boolean') {
      return NextResponse.json({ error: 'is_self_generated must be true or false' }, { status: 400 })
    }
    next.isSelfGenerated = body.is_self_generated
  }
  for (const [key, field] of [['setter_user_id', 'setterUserId'], ['owner_user_id', 'closerUserId']] as const) {
    const v = body[key]
    if (v === undefined) continue
    if (v !== null && typeof v !== 'string') return NextResponse.json({ error: `${key} must be a user id or null` }, { status: 400 })
    next[field] = v || null
  }
  if (Object.keys(next).length === 0) {
    return NextResponse.json({ error: 'is_self_generated must be true or false' }, { status: 400 })
  }

  // The same deal gates as the home route (PATCH /api/opportunities/[id]): a deal outside the person's work categories is
  // "not found", and so is one this role may not reach (rep access).
  const supabase = createServiceClient()
  const oppId = body.opportunity_id.trim()
  if (await dealHiddenFrom(supabase, profile, oppId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: existingOpp } = await supabase
    .from('opportunities')
    .select('id, setter_user_id, owner_user_id, lead_id')
    .eq('id', oppId)
    .eq('org_id', profile.org_id)
    .maybeSingle()
  if (!existingOpp || !(await canRepAccessOpportunity(supabase, profile, profile.id, existingOpp))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Self-generated is sale credit (the 6% line): after the contract is signed only an owner
  // may change it, with a reason — enforced in the one sale-credit writer.
  const saved = await saveDealSaleCredit(supabase, {
    orgId: profile.org_id,
    opportunityId: body.opportunity_id.trim(),
    actor: profile,
    next,
    reason: typeof body.reason === 'string' ? body.reason : null,
  })
  if (!saved.ok) {
    if (saved.status >= 500) {
      console.error('self-generated confirmation failed', {
        orgId: profile.org_id,
        opportunityId: body.opportunity_id,
        error: saved.error,
      })
    }
    return NextResponse.json({ error: saved.error }, { status: saved.status })
  }

  return NextResponse.json({
    opportunity_id: body.opportunity_id.trim(),
    is_self_generated: saved.credit.isSelfGenerated,
    setter_user_id: saved.credit.setterUserId,
    owner_user_id: saved.credit.closerUserId,
    self_generated_source: 'isSelfGenerated' in saved.changed ? 'manual' : undefined,
  })
}
