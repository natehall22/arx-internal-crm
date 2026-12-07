/**
 * Manager override (management comp overlay) assignment writes.
 *
 * An override line is not an org rate — payroll resolves it per manager, per production
 * lane, from the assignment created here plus the effective-dated plan version the RPC
 * writes alongside it. See lib/management-override-admin.ts for the read model.
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { payrollAdminAllowed } from '@/lib/payroll-admin-api'
import { createServiceClient } from '@/lib/supabase/service'
import { compPlanWriteError, isYmd, resolveOverrideRate, setTeamOverrideRate, undoTeamOverrideRate, type OverlayLane } from '@/lib/comp-plan-team-override'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    let auth
    try {
      auth = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!(await payrollAdminAllowed(auth.profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = (await request.json()) as Record<string, unknown>
    const userId = typeof body.user_id === 'string' ? body.user_id : ''
    const compPlanId = typeof body.comp_plan_id === 'string' ? body.comp_plan_id : ''
    const lane: OverlayLane | null =
      body.lane === 'setter' || body.lane === 'closer' ? body.lane : null
    const effectiveFrom = body.effective_from
    const reason = typeof body.change_reason === 'string' ? body.change_reason.trim() : ''

    if (!userId || !compPlanId || !lane || !isYmd(effectiveFrom)) {
      return NextResponse.json({ error: 'User, overlay plan, lane, and effective date are required.' }, { status: 400 })
    }
    if (!reason) {
      return NextResponse.json({ error: 'A change reason is required for payroll history.' }, { status: 400 })
    }

    const supabase = createServiceClient()
    const { data: plan, error: planError } = await supabase
      .from('comp_plans')
      .select('base_percentage, plan_purpose')
      .eq('id', compPlanId)
      .eq('org_id', auth.profile.org_id)
      .in('plan_purpose', ['management_overlay', 'primary'])
      .eq('is_active', true)
      .maybeSingle()
    if (planError || !plan) {
      return NextResponse.json({ error: planError?.message || 'Active plan not found.' }, { status: 400 })
    }

    // The rate may be set on the assignment itself. `assign_management_comp_overlay`
    // records it as a new effective-dated plan version, which is the only way to change
    // an overlay's percent at all: PUT /api/admin/data?resource=comp_plan 409s once a
    // plan carries any assignment, so the plan's own base_percentage is frozen from the
    // first assignment onward and can only ever be the STARTING default.
    //
    // So an omitted rate must fall back to the version in force on the effective date,
    // not to base_percentage. Falling back to the frozen plan value would let "leave it
    // blank to keep the current rate" quietly rewrite the rate for everyone on this
    // overlay plan and lane, back to whatever the plan was first created with.
    const { data: liveVersion, error: versionError } = await supabase
      .from('management_comp_overlay_plan_versions')
      .select('override_percent')
      .eq('org_id', auth.profile.org_id)
      .eq('comp_plan_id', compPlanId)
      .eq('lane', lane)
      .lte('effective_from', effectiveFrom)
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (versionError) {
      console.error('management comp overlay (current version lookup)', versionError)
      return NextResponse.json({ error: 'Failed to read the current override rate.' }, { status: 500 })
    }

    // A primary plan's base_percentage is its OWN sales rate, never a team override starting point.
    const rateResult = resolveOverrideRate(
      body.override_percent,
      liveVersion?.override_percent ?? (plan.plan_purpose === 'management_overlay' ? plan.base_percentage : null)
    )
    if ('error' in rateResult) {
      return NextResponse.json({ error: rateResult.error }, { status: 400 })
    }
    const rate = rateResult.rate
    const { data, error } = await supabase.rpc('assign_management_comp_overlay', {
      p_org_id: auth.profile.org_id,
      p_user_id: userId,
      p_comp_plan_id: compPlanId,
      p_lane: lane,
      p_override_percent: rate,
      p_effective_from: effectiveFrom,
      p_created_by_user_id: auth.authUser.id,
      p_change_reason: reason,
    })

    if (error) {
      const plain = compPlanWriteError(error, { planPurpose: plan.plan_purpose })
      return NextResponse.json({ error: plain.message, code: plain.needsUpdate ? 'needs_migration' : undefined }, { status: plain.needsUpdate ? 409 : 400 })
    }

    return NextResponse.json({ assignmentId: data }, { status: 201 })
  } catch (error) {
    console.error('management comp overlay assignment failed', error)
    return NextResponse.json({ error: 'Failed to assign management overlay.' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAuthApi().catch(() => null)
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!(await payrollAdminAllowed(auth.profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const body = (await request.json()) as Record<string, unknown>
    const assignmentId = typeof body.assignment_id === 'string' ? body.assignment_id : ''
    const effectiveTo = body.effective_to
    const reason = typeof body.change_reason === 'string' ? body.change_reason.trim() : ''
    if (!assignmentId || !isYmd(effectiveTo) || !reason) {
      return NextResponse.json({ error: 'Assignment, end date, and reason are required.' }, { status: 400 })
    }
    const supabase = createServiceClient()
    const { error } = await supabase.rpc('end_management_comp_overlay', {
      p_org_id: auth.profile.org_id,
      p_assignment_id: assignmentId,
      p_effective_to: effectiveTo,
      p_created_by_user_id: auth.authUser.id,
      p_change_reason: reason,
    })
    if (error) return NextResponse.json({ error: compPlanWriteError(error.message).message }, { status: 400 })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('management comp overlay end failed', error)
    return NextResponse.json({ error: 'Failed to end management overlay.' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAuthApi().catch(() => null)
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!(await payrollAdminAllowed(auth.profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const body = (await request.json()) as Record<string, unknown>
    // { version_id } = undo a team override RATE change (scheduled, or today's made today).
    if (typeof body.version_id === 'string') {
      const result = await undoTeamOverrideRate(createServiceClient(), { orgId: auth.profile.org_id, versionId: body.version_id, byUserId: auth.authUser.id, reason: body.change_reason })
      if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
      return NextResponse.json({ success: true })
    }
    const assignmentId = typeof body.assignment_id === 'string' ? body.assignment_id : ''
    const reason = typeof body.change_reason === 'string' ? body.change_reason.trim() : ''
    if (!assignmentId || !reason) {
      return NextResponse.json({ error: 'Assignment and cancellation reason are required.' }, { status: 400 })
    }
    const supabase = createServiceClient()
    // Cancels a scheduled override, or (migration 202612070040) one that starts today and was made today.
    const { error } = await supabase.rpc('cancel_management_comp_overlay', {
      p_org_id: auth.profile.org_id,
      p_assignment_id: assignmentId,
      p_created_by_user_id: auth.authUser.id,
      p_change_reason: reason,
    })
    if (error) {
      const plain = compPlanWriteError(error, { undo: body.undo === true })
      return NextResponse.json({ error: plain.message, code: plain.needsUpdate ? 'needs_migration' : undefined }, { status: plain.needsUpdate ? 409 : 400 })
    }
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('management comp overlay cancellation failed', error)
    return NextResponse.json({ error: 'Failed to cancel management overlay.' }, { status: 500 })
  }
}

/**
 * Change a plan's team override % for one lane from a date, for everyone on it (lib/comp-plan-team-override.ts).
 * Body: { comp_plan_id, lane, override_percent, effective_from, change_reason }.
 */
export async function PUT(request: NextRequest) {
  try {
    const auth = await requireAuthApi().catch(() => null)
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!(await payrollAdminAllowed(auth.profile))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const planId = typeof body.comp_plan_id === 'string' ? body.comp_plan_id : ''
    if (!planId) return NextResponse.json({ error: 'Pick a plan.' }, { status: 400 })
    const result = await setTeamOverrideRate(createServiceClient(), {
      orgId: auth.profile.org_id,
      planId,
      lane: body.lane as OverlayLane,
      rate: body.override_percent,
      effectiveFrom: body.effective_from,
      byUserId: auth.authUser.id,
      reason: body.change_reason,
    })
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
    return NextResponse.json({ success: true, changed: result.changed })
  } catch (error) {
    console.error('team override rate change failed', error)
    return NextResponse.json({ error: 'Failed to change the team override.' }, { status: 500 })
  }
}
