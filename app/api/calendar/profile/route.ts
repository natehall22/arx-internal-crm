/**
 * GET /api/calendar/profile
 * Returns the current user's profile for the calendar page.
 * Uses the same cookie-based auth pattern as other working API routes
 * (getSessionFromRequest + auth.getUser(token)) because the browser
 * Supabase client cannot resolve the auth session in this app's setup.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { createServiceClient } from '@/lib/supabase/service'
import { loadCalendarProfile } from '@/lib/calendar-profile'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`

  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      return JSON.parse(decodeURIComponent(singleCookie.value))
    } catch { /* fall through */ }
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
    } catch { /* fall through */ }
  }

  return null
}

export async function GET(request: NextRequest) {
  try {
    const sessionData = getSessionFromRequest(request)
    const accessToken: string | undefined = sessionData?.access_token

    if (!accessToken) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    // Validate the token and get the user
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: authError } = activeSession

    if (authError || !user) {
      return NextResponse.json({ error: 'Invalid or expired session' }, { status: 401 })
    }

    // Never returns the sign-in token (security audit M1): page JavaScript must not hold one. Calendar data comes from
    // /api/calendar/data, which reads the session cookie on the server.
    const result = await loadCalendarProfile(createServiceClient(), user.id)
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: 404 })
    }
    return NextResponse.json(result.profile)
  } catch (err: any) {
    console.error('GET /api/calendar/profile error:', err)
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 })
  }
}
