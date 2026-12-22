import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { loadOrgProfile } from '@/lib/org-profile'
import { activeTrades, dbCrewType, loadOrgTrades, orderedTrades } from '@/lib/org-trades'
import { getUserMfaChecked } from '@/lib/mfa-server'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`
  
  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }
  
  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  return null
}

export async function GET(request: NextRequest) {
  try {
    const sessionData = getSessionFromRequest(request)
    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = createServiceClient()

    // Verify user
    const authClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
    const { data: { user }, error: authError } = await getUserMfaChecked(authClient, sessionData.access_token)
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get profile
    const { data: profile } = await supabase
      .from('users')
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    // Check role
    const adminRoles = ['admin', 'regional_manager', 'operations', 'manager', 'sales_manager', 'owner']
    if (!adminRoles.includes(profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Get crews and users
    const [crewsRes, usersRes] = await Promise.all([
      supabase
        .from('crews')
        .select('*')
        .eq('org_id', profile.org_id)
        .order('name'),
      supabase
        .from('users')
        .select('id, full_name, role')
        .eq('org_id', profile.org_id)
        .order('full_name'),
    ])

    // Crew Type choices: the company's own trades (lawn: Lawn care, Landscaping…) plus General. Roofing keeps its fixed list (null).
    const admin = createServiceClient()
    const orgProfile = await loadOrgProfile(admin, profile.org_id)
    const crewTypes =
      orgProfile.id === 'roofing'
        ? null
        : [...orderedTrades(activeTrades(await loadOrgTrades(admin, profile.org_id))).map((t) => ({ value: t.slug, label: t.label })), { value: 'general', label: 'General' }]

    return NextResponse.json({
      crews: crewsRes.data || [],
      users: usersRes.data || [],
      orgId: profile.org_id,
      crewTypes,
    })
  } catch (error) {
    console.error('Crews API error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const sessionData = getSessionFromRequest(request)
    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = createServiceClient()

    // Verify user
    const authClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
    const { data: { user }, error: authError } = await getUserMfaChecked(authClient, sessionData.access_token)
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get profile
    const { data: profile } = await supabase
      .from('users')
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const adminRoles = ['admin', 'regional_manager', 'operations', 'manager', 'sales_manager', 'owner']
    if (!adminRoles.includes(profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const foreign = await firstForeignRef(supabase, profile.org_id, { foreman_user_id: ['users', body.foreman_user_id] })
    if (foreign) return NextResponse.json({ error: 'Foreman not found' }, { status: 400 })

    const crewData = {
      org_id: profile.org_id,
      name: body.name,
      crew_type: dbCrewType(body.crew_type || 'roofing'),
      foreman_user_id: body.foreman_user_id || null,
      members: body.members || [],
      color: body.color || '#3B82F6',
      phone: body.phone || null,
      daily_capacity: body.daily_capacity || 1,
      notes: body.notes || null,
      active: true,
    }

    const { data, error } = await supabase
      .from('crews')
      .insert(crewData)
      .select()
      .single()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    return NextResponse.json({ crew: data })
  } catch (error) {
    console.error('Crews POST error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const sessionData = getSessionFromRequest(request)
    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = createServiceClient()

    // Verify user
    const authClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
    const { data: { user }, error: authError } = await getUserMfaChecked(authClient, sessionData.access_token)
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get profile
    const { data: profile } = await supabase
      .from('users')
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    const adminRoles = ['admin', 'regional_manager', 'operations', 'manager', 'sales_manager', 'owner']
    if (!adminRoles.includes(profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    // org_id is never client-set (it would move the crew to another company).
    const { id, org_id: _orgId, ...updates } = body
    if (typeof updates.crew_type === 'string') updates.crew_type = dbCrewType(updates.crew_type)

    if (!id) {
      return NextResponse.json({ error: 'Crew ID required' }, { status: 400 })
    }
    const foreign = await firstForeignRef(supabase, profile.org_id, { foreman_user_id: ['users', updates.foreman_user_id] })
    if (foreign) return NextResponse.json({ error: 'Foreman not found' }, { status: 400 })

    const { data, error } = await supabase
      .from('crews')
      .update(updates)
      .eq('id', id)
      .eq('org_id', profile.org_id)
      .select()
      .single()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    return NextResponse.json({ crew: data })
  } catch (error) {
    console.error('Crews PATCH error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const sessionData = getSessionFromRequest(request)
    if (!sessionData?.access_token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = createServiceClient()

    // Verify user
    const authClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
    const { data: { user }, error: authError } = await getUserMfaChecked(authClient, sessionData.access_token)
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get profile
    const { data: profile } = await supabase
      .from('users')
      .select('org_id, role')
      .eq('id', user.id)
      .single()

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    // Only admin can delete
    if (profile.role !== 'admin') {
      return NextResponse.json({ error: 'Only admins can delete crews' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'Crew ID required' }, { status: 400 })
    }

    // Check if crew has any assigned jobs
    const { data: assignedJobs } = await supabase
      .from('production_jobs')
      .select('id')
      .eq('assigned_crew_id', id)
      .eq('org_id', profile.org_id)
      .limit(1)

    if (assignedJobs && assignedJobs.length > 0) {
      return NextResponse.json({ 
        error: 'Cannot delete crew with assigned jobs. Reassign or complete jobs first, or deactivate the crew instead.' 
      }, { status: 400 })
    }

    const { error } = await supabase
      .from('crews')
      .delete()
      .eq('id', id)
      .eq('org_id', profile.org_id)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Crews DELETE error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
