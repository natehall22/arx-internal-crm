import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createClient as createAnonClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { getCalendarConnectionStatus } from '@/lib/calendar/connection'
import { microsoftConfigured } from '@/lib/calendar/microsoft-calendar'

export const dynamic = 'force-dynamic'

function getAuthClient(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  
  const authHeader = request.headers.get('authorization')
  const cookieHeader = request.headers.get('cookie')
  
  let accessToken: string | null = null
  
  if (authHeader?.startsWith('Bearer ')) {
    accessToken = authHeader.substring(7)
  } else if (cookieHeader) {
    const cookies = cookieHeader.split(';').reduce((acc, cookie) => {
      const [key, value] = cookie.trim().split('=')
      acc[key] = value
      return acc
    }, {} as Record<string, string>)
    
    const tokenCookie = Object.keys(cookies).find(key => 
      key.includes('auth-token') || key.includes('sb-') && key.includes('-auth-token')
    )
    if (tokenCookie) {
      try {
        const tokenData = JSON.parse(decodeURIComponent(cookies[tokenCookie]))
        accessToken = tokenData.access_token || tokenData
      } catch {
        accessToken = cookies[tokenCookie]
      }
    }
  }
  
  const client = createAnonClient(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    },
  })
  
  return { client, accessToken }
}

export async function GET(request: NextRequest) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile with team
    const { data: profile } = await adminClient
      .from('users')
      .select('*, teams(*)')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 400 })
    }

    // Get Google token for current user
    const { data: googleToken } = await adminClient
      .from('user_google_tokens')
      .select('*')
      .eq('user_id', user.id)
      .single()

    // Get all teams for the org
    const { data: teams } = await adminClient
      .from('teams')
      .select('*')
      .eq('org_id', profile.org_id)
      .order('name')

    return NextResponse.json({
      profile: {
        ...profile,
        google_token: googleToken,
        team: profile.teams,
      },
      teams: teams || [],
      calendarConnection: await getCalendarConnectionStatus(adminClient, user.id),
      microsoftAvailable: microsoftConfigured(),
    })

  } catch (error) {
    console.error('Scheduling API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
