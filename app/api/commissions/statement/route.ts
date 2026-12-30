import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { buildPayrollStatement, redactStatementReasons, withoutPaidAs } from '@/lib/payroll-statement'
import { PAYROLL_ADMIN_ROLE_SET } from '@/lib/payroll-admin-access'
import { readPaySheetSettings } from '@/lib/payroll-pay-sheet'
import {
  canViewPayrollStatement,
  resolvePayrollStatementTargetUserId,
} from '@/lib/payroll-statement-access'

export const dynamic = 'force-dynamic'

/**
 * GET ?period_id=&user_id=
 * Rep, manager (team hierarchy), or payroll admin. All pay reads via service client.
 */
export async function GET(request: NextRequest) {
  try {
    let profile
    try {
      const ctx = await requireAuthApi()
      profile = ctx.profile
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const planOff = await orgFeatureOffResponse(profile.org_id, 'payroll')
    if (planOff) return planOff

    const { searchParams } = new URL(request.url)
    const periodId = searchParams.get('period_id')

    if (!periodId) {
      return NextResponse.json({ error: 'period_id is required' }, { status: 400 })
    }

    const target = resolvePayrollStatementTargetUserId(profile, searchParams.get('user_id'))
    if ('error' in target) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const supabase = createServiceClient()

    if (target.viewingOtherUser) {
      const allowed = await canViewPayrollStatement(supabase, profile, target.userId)
      if (!allowed) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    const { data: targetUser } = await supabase
      .from('users')
      .select('id')
      .eq('id', target.userId)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const statement = await buildPayrollStatement(supabase, profile.org_id, periodId, target.userId)
    if (!statement) {
      return NextResponse.json({ error: 'Period not found' }, { status: 404 })
    }

    // The office sees everything; anyone else gets no typed reasons unless the company turned show math on (same rule as the pay sheet).
    // The company's own pay-sheet words ride along so the screen says what the PDF and email say (payWord).
    const { data: org } = await supabase.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
    const sheet = readPaySheetSettings(org?.settings)
    const office = PAYROLL_ADMIN_ROLE_SET.has(String(profile.role || '').toLowerCase())
    const seen = office || target.userId === profile.id ? statement : withoutPaidAs(statement)
    const out = office ? seen : redactStatementReasons(seen, sheet.showMath)
    return NextResponse.json({ ...out, payLabels: sheet.labels })
  } catch (e) {
    console.error('commissions/statement', e)
    return NextResponse.json({ error: 'Your statement could not be loaded. Refresh to try again.' }, { status: 500 })
  }
}
