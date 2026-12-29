import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createClient } from '@supabase/supabase-js'
import { loadSchedulingPeople } from '@/lib/scheduling-people'
import {
  fetchOrgAppointmentTypesFromTable,
  getInspectionDurationFromTable,
} from '@/lib/org-appointment-types'
import { userHasSchedulingCreate } from '@/lib/scheduling-create-permission'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`

  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      return JSON.parse(decodeURIComponent(singleCookie.value))
    } catch {
      return null
    }
  }

  const chunks: string[] = []
  for (let i = 0; ; i++) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
  }
  if (chunks.length > 0) {
    try {
      return JSON.parse(decodeURIComponent(chunks.join('')))
    } catch {
      return null
    }
  }
  return null
}

function getAuthClient(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const sessionData = getSessionFromRequest(req)

  return {
    client: createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: sessionData?.access_token
        ? { headers: { Authorization: `Bearer ${sessionData.access_token}` } }
        : undefined,
    }),
    accessToken: sessionData?.access_token as string | undefined,
  }
}

/** Teams, closers, and duration for the lead inspection scheduling modal (no heavy canvass payload). */
export async function GET(request: NextRequest) {
  try {
    const { accessToken } = getAuthClient(request)
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const {
      data: { user },
      error: userError,
    } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const admin = createServiceClient()
    const { data: profile, error: profileError } = await admin
      .from('users')
      .select('id, org_id, role, custom_role_id')
      .eq('id', user.id)
      .single()

    if (profileError || !profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const allowed = await userHasSchedulingCreate(admin, user.id, profile)
    if (!allowed) {
      return NextResponse.json({
        allowed: false,
        teams: [],
        users: [],
        inspectionDurationMinutes: 60,
      })
    }

    const { users, teams } = await loadSchedulingPeople(admin, profile.org_id)

    const appointmentTypeRows = await fetchOrgAppointmentTypesFromTable(admin, profile.org_id)
    const inspectionDurationMinutes = getInspectionDurationFromTable(appointmentTypeRows, 60)

    return NextResponse.json({
      allowed: true,
      teams,
      users,
      inspectionDurationMinutes,
    })
  } catch (e) {
    console.error('GET /api/leads/scheduling-resources', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
