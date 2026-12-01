import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { isCrewFieldRole } from '@/lib/permissions'

export const dynamic = 'force-dynamic'

/**
 * Adders for the commission estimator. The estimator used to read pricebook_items with the browser session; that table is closed to
 * setters/canvassers (its rows carry cost), so they get exactly the columns the estimator needs here and nothing else.
 */
export async function GET() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const admin = createServiceClient()
  // The estimator is for people who earn commission on sales; a Field Tech (role or custom role named so) gets no sell prices or commission %.
  let customRole: { name?: string | null; display_name?: string | null } | null = null
  if (profile.custom_role_id) {
    customRole = (await admin.from('custom_roles').select('name, display_name').eq('id', profile.custom_role_id).maybeSingle()).data
  }
  if (isCrewFieldRole({ role: profile.role, customRoleName: customRole?.name ?? null, customRoleDisplayName: customRole?.display_name ?? null })) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { data, error } = await admin
    .from('pricebook_items')
    .select('id, name, unit_price, price_type, is_commissionable, commission_percent, commission_cap, manager_spo_enabled, manager_spo_percent, unit')
    .eq('org_id', profile.org_id)
    .eq('is_adder', true)
    .eq('active', true)
    .order('name')
  if (error) return NextResponse.json({ error: 'Failed to load adders' }, { status: 500 })
  return NextResponse.json({ adders: data ?? [] })
}
