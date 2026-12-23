import { NextResponse } from 'next/server'

import { dbRateGate } from '@/lib/ai-connector/rate-limit'
import { resetTwoStep } from '@/lib/mfa-server'
import { createServiceClient } from '@/lib/supabase/service'
import { requirePlatformStaffApi } from '@/lib/support/staff'

export const dynamic = 'force-dynamic'

/**
 * Break-glass two-step reset (docs/rules/access-and-permissions.md → Two-step sign-in): for a company whose ONLY owner lost their
 * phone AND their backup codes. Product platform staff only (anyone else: 404), who must have passed their own two-step sign-in,
 * after verifying the person's identity outside the CRM. POST { userId, reason } — reason (what was checked) is required and
 * goes into the company's own audit row (permission_audit, written first: no row, no reset). Same reset as an owner's
 * (lib/mfa-server.ts resetTwoStep): apps + backup codes removed, sessions ended, the person emailed. Rate-limited per staff member.
 */
export async function POST(request: Request) {
  const staff = await requirePlatformStaffApi(request)
  if ('error' in staff) return staff.error
  if (staff.ctx.mfa?.aal !== 'aal2') return NextResponse.json({ error: 'Sign in with your own two-step sign-in first.' }, { status: 403 })
  const body = (await request.json().catch(() => null)) as { userId?: unknown; reason?: unknown } | null
  const userId = typeof body?.userId === 'string' ? body.userId : ''
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
  if (!userId || reason.length < 10) return NextResponse.json({ error: 'userId and reason (how identity was verified) are required' }, { status: 400 })
  const admin = createServiceClient()
  const gate = await dbRateGate(admin)(`mfa:support-reset:${staff.ctx.authUser.id}`, 5, 3600)
  if (!gate.ok) return NextResponse.json({ error: 'Too many resets. Try again later.' }, { status: 429 })
  // org-scope-ok: platform staff act across companies on purpose; the target's own company is read from their row and the reset is scoped to it
  const { data: target } = await admin.from('users').select('id, org_id').eq('id', userId).maybeSingle()
  const orgId = (target as { org_id?: string | null } | null)?.org_id
  if (!target || !orgId) return NextResponse.json({ error: 'Person not found' }, { status: 404 })
  const r = await resetTwoStep(admin, { orgId, actorUserId: staff.ctx.authUser.id, targetUserId: userId, by: 'support', reason })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, removed: r.removed, signedOut: r.sessionsEnded })
}
