import { categoryOrFilter, categoryScopeOf, limitCol } from '@/lib/category-scope'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { settingsForBrowser } from '@/lib/org-settings-browser'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { calendarConnectedUserIds } from '@/lib/calendar/connection'
import {
  fetchOrgAppointmentTypesFromTable,
  getCloseSlotDurationFromTable,
  getInspectionDurationFromTable,
} from '@/lib/org-appointment-types'
import {
  fetchAssignedTerritoriesForMap,
  fetchExteriorRingsForUser,
  leadLngLatInRings,
} from '@/lib/canvass-territories'
import { canManageCanvassTerritories } from '@/lib/canvass-territory-manager-roles'
import { canReceiveCanvassAppointment } from '@/lib/canvass-appointment-eligibility'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { redactLeadsForViewer } from '@/lib/contact-scope'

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
    accessToken: sessionData?.access_token,
  }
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

    // Get user profile - try with visibility setting first, fall back if column doesn't exist
    let profile: any = null
    
    const { data: profileData, error: profileError } = await adminClient
      .from('users')
      .select(`role, org_id, team_id, region_id, canvass_pin_visibility, full_name, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (profileError) {
      console.error('Profile query error:', profileError)
      // If canvass_pin_visibility column doesn't exist, try without it
      const { data: fallbackProfile } = await adminClient
        .from('users')
        .select('role, org_id, team_id, region_id, full_name, custom_role_id, is_super_admin')
        .eq('id', user.id)
        .single()
      
      if (fallbackProfile) {
        profile = { ...fallbackProfile, canvass_pin_visibility: 'org' }
      }
    } else {
      profile = profileData
    }

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    // Get org settings for dispositions
    const { data: org } = await adminClient
      .from('orgs')
      .select('name, settings, timezone')
      .eq('id', profile.org_id)
      .single()

    // Determine which user IDs' leads to show based on visibility setting
    let visibleUserIds: string[] = []
    const visibility = profile.canvass_pin_visibility || 'org'
    const isManager = ['owner', 'admin', 'regional_manager', 'sales_manager', 'operations'].includes(profile.role)
    const territoryMode = !isManager && visibility === 'territory'

    if (isManager || visibility === 'org') {
      // Managers and 'org' visibility see all leads in org
      visibleUserIds = [] // Empty means no filter - get all org leads
    } else if (territoryMode) {
      visibleUserIds = []
    } else if (visibility === 'own') {
      // Only their own leads
      visibleUserIds = [user.id]
    } else if (visibility === 'team') {
      // Get all users in the same team
      if (profile.team_id) {
        const { data: teamUsers } = await adminClient
          .from('users')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('team_id', profile.team_id)
        const teamIds = teamUsers?.map(u => u.id) || []
        // Always include current user's leads
        visibleUserIds = Array.from(new Set([user.id, ...teamIds]))
      } else {
        visibleUserIds = [user.id] // No team, fall back to own
      }
    } else if (visibility === 'region') {
      // Get all users in the same region
      if (profile.region_id) {
        const { data: regionUsers } = await adminClient
          .from('users')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('region_id', profile.region_id)
        const regionIds = regionUsers?.map(u => u.id) || []
        // Always include current user's leads
        visibleUserIds = Array.from(new Set([user.id, ...regionIds]))
      } else if (profile.team_id) {
        // Get region from team
        const { data: team } = await adminClient
          .from('teams')
          .select('region_id')
          .eq('id', profile.team_id)
          .eq('org_id', profile.org_id)
          .single()
        
        if (team?.region_id) {
          const { data: regionUsers } = await adminClient
            .from('users')
            .select('id')
            .eq('org_id', profile.org_id)
            .eq('region_id', team.region_id)
          const regionIds = regionUsers?.map(u => u.id) || []
          // Always include current user's leads
          visibleUserIds = Array.from(new Set([user.id, ...regionIds]))
        } else {
          visibleUserIds = [user.id]
        }
      } else {
        visibleUserIds = [user.id] // No region or team, fall back to own
      }
    }

    // Build leads query with visibility filter
    let leadsQuery = adminClient
      .from('leads')
      .select('*, owner:users!leads_owner_user_id_fkey(id, full_name)')
      .eq('org_id', profile.org_id)
      .not('lat', 'is', null)
      .not('lng', 'is', null)
    
    // Apply user filter (pin_attributed_user_id keeps pins when owner_user_id was cleared on user delete)
    if (visibleUserIds.length > 0) {
      const idList = visibleUserIds.join(',')
      leadsQuery = leadsQuery.or(`owner_user_id.in.(${idList}),pin_attributed_user_id.in.(${idList})`)
    }

    // A person limited to some work categories sees only pins inside them (no limit: the same query).
    const scopeFilter = categoryOrFilter(categoryScopeOf(profile))
    if (scopeFilter) leadsQuery = leadsQuery.or(scopeFilter)
    // Door knocking off: no pins and no areas. The people, teams and lengths stay: office booking screens read them from here too.
    const canvassingOn = await isOrgFeatureOn(profile.org_id, 'canvassing')
    const { data: leadsRaw, error: leadsError } = canvassingOn ? await leadsQuery : { data: [], error: null }

    if (leadsError) {
      console.error('Leads error:', leadsError)
    }

    let leads = leadsRaw || []
    if (territoryMode) {
      const rings = await fetchExteriorRingsForUser(adminClient, profile.org_id, user.id)
      if (rings.length === 0) {
        leads = []
      } else {
        leads = leads.filter((row) => {
          const lng = parseFloat(String(row.lng))
          const lat = parseFloat(String(row.lat))
          if (Number.isNaN(lng) || Number.isNaN(lat)) return false
          return leadLngLatInRings(lng, lat, rings)
        })
      }
    }
    
    // Setters / canvassers keep every pin on the map but only see names, phones, emails and notes on their own work.
    leads = await redactLeadsForViewer(adminClient, { id: user.id, role: profile.role, custom_role_id: profile.custom_role_id, is_super_admin: profile.is_super_admin }, leads)

    console.log('Canvass data: returning', leads?.length || 0, 'leads, visibility:', visibility, 'filter:', visibleUserIds.length > 0 ? visibleUserIds : 'all')

    // Get users for closer selection - only active users who can receive appointments.
    // Explicit can_receive_appointments=true wins for custom roles; otherwise keep legacy sales roles.
    const { data: users, error: usersError } = await adminClient
      .from('users')
      .select('id, full_name, role, can_receive_appointments, active')
      .eq('org_id', profile.org_id)
      .order('full_name', { ascending: true })
    
    console.log('Users query result:', { count: users?.length, usersError, orgId: profile.org_id, users: users?.map(u => ({ name: u.full_name, active: u.active })) })

    // Debug logging
    console.log('All users before filtering:', users?.map(u => ({ 
      name: u.full_name, 
      role: u.role, 
      can_receive: u.can_receive_appointments
    })))
    
    const filteredUsers = (users || []).filter(canReceiveCanvassAppointment)
    
    console.log('Filtered users for closer selection:', filteredUsers.map(u => u.full_name))

    // Check which users have Google Calendar connected
    // Only this company's users (the token table spans every company).
    const candidateIds = filteredUsers.map((u) => u.id)
    const calendarUserIds = await calendarConnectedUserIds(adminClient, candidateIds)
    const usersWithCalendarStatus = filteredUsers
      .filter((user) => calendarUserIds.has(user.id))
      .map(user => ({
        ...user,
        has_calendar: true,
      }))
    
    // Get teams for round-robin option
    const { data: teams, error: teamsError } = await adminClient
      .from('teams')
      .select('id, name')
      .eq('org_id', profile.org_id)
      .order('name', { ascending: true })
    
    console.log('Teams query result:', { teams, teamsError, orgId: profile.org_id })

    // Same rule as /api/canvass/lead: first active inspection-type row by sort_order (Admin → Scheduling)
    const appointmentTypeRows = await fetchOrgAppointmentTypesFromTable(adminClient, profile.org_id)
    const inspectionDuration = getInspectionDurationFromTable(appointmentTypeRows, 60)
    const closeDurationMinutes = getCloseSlotDurationFromTable(
      appointmentTypeRows,
      'close',
      60
    )

    const assignedTerritories = canvassingOn
      ? await fetchAssignedTerritoriesForMap(adminClient, profile.org_id, user.id)
      : []

    console.log('Canvass data response:', {
      leadsCount: leads?.length || 0,
      usersCount: usersWithCalendarStatus?.length || 0,
      teamsCount: teams?.length || 0,
      filteredUsersCount: filteredUsers?.length || 0,
    })

    return NextResponse.json({
      leads: leads || [],
      users: usersWithCalendarStatus,
      teams: teams || [],
      currentUserRole: profile.role,
      currentUserId: user.id,
      currentUserName: profile.full_name || user.email,
      currentUserEmail: user.email ?? null,
      orgId: profile.org_id,
      orgName: org?.name ?? null,
      orgTimeZone: org?.timezone ?? null,
      orgSettings: settingsForBrowser(org?.settings),
      pinVisibility: visibility,
      inspectionDuration,
      closeDurationMinutes,
      canManageCanvassTerritories: canManageCanvassTerritories(profile.role),
      assignedTerritories,
    })
  } catch (err) {
    console.error('Canvass data error:', err)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
