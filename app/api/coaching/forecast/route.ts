import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { categoryScopeOf } from '@/lib/category-scope'
import { coachingPeople, mayCoach, shownMembers, withLanes } from '@/lib/coaching-access'
import { loadCoachForecast } from '@/lib/coaching-forecast'
import { isCloserScoped } from '@/lib/deal-scope'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { isFieldRoleLike } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Team Coaching, one person: this month so far, the likely finish when it is earned, and the one step to coach. */
export async function GET(request: NextRequest) {
  try {
    const { profile } = await requireAuthApi()
    const planOff = await orgFeatureOffResponse(profile.org_id, 'fullReports')
    if (planOff) return planOff
    const supabase = createServiceClient()
    const userId = request.nextUrl.searchParams.get('userId') || profile.id

    // Whose: the page's own rule (lib/coaching-access.ts). Their own always, or someone they manage.
    if (!(await mayCoach(supabase, profile, userId))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { data: person, error } = await orgDb(supabase, profile.org_id).from('users').select('id, role, custom_role_id').eq('id', userId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!person) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const [perms, people] = await Promise.all([resolveEffectivePermissionNames(supabase, profile.id, profile), coachingPeople(supabase, profile)])
    // Dollars, as Reports: reports:financials, or a closer's own sales. Never a field role, whatever they were granted, nor a person
    // limited to some work categories (these totals are not cut by category).
    const fieldRole = !profile.is_super_admin && isFieldRoleLike({ role: profile.role, customRoleName: perms.customRoleName, customRoleDisplayName: perms.customRoleDisplayName })
    const own = userId === profile.id && isCloserScoped(profile)
    const dollars = !fieldRole && !categoryScopeOf(profile).limited && (own || (!isCloserScoped(profile) && hasFinancials(perms)))

    // The team's rate is made only of people on this person's own page (active, shown in reports). Someone who sees only themselves gets none.
    const alone = people?.length === 1 && people[0] === profile.id
    const others = alone ? [] : (await shownMembers(supabase, profile, people)).filter((m) => m.id !== userId)
    const [me, ...rest] = await withLanes(supabase, profile.org_id, [person as { id: string; role: string; custom_role_id: string | null }, ...others])
    return NextResponse.json(await loadCoachForecast(supabase, profile.org_id, me, { others: rest, dollars }))
  } catch (error) {
    console.error('[coaching/forecast]', error)
    return NextResponse.json({ error: 'The numbers could not be loaded. Try again.' }, { status: 500 })
  }
}
