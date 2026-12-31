import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { coachPageOf, coachingPeople, mayCoach, MEMBER_COLUMNS, shownMembers, withLanes, type CoachedMember } from '@/lib/coaching-access'
import { seesCoachDollars } from '@/lib/coaching-dollars'
import { loadCoachForecast } from '@/lib/coaching-forecast'
import { withoutTeam } from '@/lib/coaching-step'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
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
    const { data: person, error } = await orgDb(supabase, profile.org_id).from('users').select(MEMBER_COLUMNS).eq('id', userId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!person) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const [perms, people] = await Promise.all([resolveEffectivePermissionNames(supabase, profile.id, profile), coachingPeople(supabase, profile)])
    const dollars = seesCoachDollars(profile, perms, userId)

    // The team's rate is made only of people on this person's own page (active, shown in reports).
    const alone = people?.length === 1 && people[0] === profile.id
    // Someone who sees only themselves gets the answer their manager's page gives, with everything about the others taken out before it is sent.
    const page = alone ? await coachPageOf(supabase, profile) : { members: await shownMembers(supabase, profile, people), whole: people === null }
    const [me, ...rest] = await withLanes(supabase, profile.org_id, [person as CoachedMember, ...page.members.filter((m) => m.id !== userId)])
    const answer = await loadCoachForecast(supabase, profile.org_id, me, { others: rest, dollars, whole: page.whole })
    return NextResponse.json(alone ? withoutTeam(answer) : answer)
  } catch (error) {
    console.error('[coaching/forecast]', error)
    return NextResponse.json({ error: 'The numbers could not be loaded. Try again.' }, { status: 500 })
  }
}
