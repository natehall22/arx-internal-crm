import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { loadPersonBadges } from '@/lib/sisu-person'
import { refuseSubLogin } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

type UserProfile = {
  id: string
  org_id: string
}

// UUID v4 regex — rejects non-UUID userId before hitting the DB (prevents timing oracle
// and schema-leak via distinguishable error responses).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest) {
  try {
    let authContext: Awaited<ReturnType<typeof requireAuthApi>>
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const sub = refuseSubLogin(authContext.profile)
    if (sub) return sub
    const featureOff = await orgFeatureOffResponse(authContext.profile.org_id, 'incentives')
    if (featureOff) return featureOff

    const userId = request.nextUrl.searchParams.get('userId')
    // Validate format before any DB access — prevents UUID cast errors leaking schema info.
    if (!userId || !UUID_RE.test(userId)) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 })
    }

    const admin = createServiceClient()

    const caller: UserProfile = {
      id: authContext.authUser.id,
      org_id: authContext.profile.org_id,
    }

    const { data: targetProfile } = await admin
      .from('users')
      .select('org_id')
      .eq('id', userId)
      .single()

    // Return the same 404 whether the user doesn't exist or belongs to another org.
    // A distinct 403 would leak whether a UUID is a valid user in a different org.
    if (!targetProfile || targetProfile.org_id !== caller.org_id) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    // The primary org gate is the targetProfile check above; the reader is company-scoped as well.
    const badges = await loadPersonBadges(admin, caller.org_id, userId, { id: caller.id, role: authContext.profile.role })

    return NextResponse.json({ badges })
  } catch (error) {
    console.error('GET /api/sisu/badges — unhandled error', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
