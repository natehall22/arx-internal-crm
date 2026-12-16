export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

import { requireAuth } from '@/lib/auth'
import { getOrgFeatures } from '@/lib/org-features-server'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import Nav from '@/components/Nav'
import DashboardClient from './DashboardClient'
import OpsDashboard from '@/components/dashboard/OpsDashboard'
import { getDateRangeForTimeFrame, getPreviousEqualWeekRange } from '@/lib/date-ranges'
import { classicTickers } from '@/lib/dashboard-tickers'
import { isSetterLikeRole } from '@/lib/dashboard-setter-role'
import { getContactDispositionIdSet } from '@/lib/sales-metrics'
import { fetchPeriodMetricRows, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import { shouldShowUserOnTeamLeaderboard } from '@/lib/dashboard-team-leaderboard'
import { isOrgSuperuserRoleSlug, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import CardDashboard from '@/components/dashboard/CardDashboard'
import RoleDashboard from '@/components/dashboard/RoleDashboard'
import { readDashboardRoleSettings } from '@/lib/dashboard-roles'
import { CLASSIC_SECTIONS, applyDashboardWords, cardsForViewer, dashboardCardByKey, dashboardIsEmpty, resolveDashboard, sayDashboardWords, type ClassicSection } from '@/lib/dashboard-cards'
import { detectOffSeason, loadDashboardCardData, loadRoleDashboard, resolveDashboardViewer } from '@/lib/dashboard-cards-server'
import { resolveOrgProfile } from '@/lib/org-profile'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'

export default async function DashboardPage() {
  const { authUser, profile } = await requireAuth()
  const supabase = createClient()

  // The company's settings: which dashboard it has (role dashboards, cards or the classic one).
  const { data: orgRow } = await createServiceClient().from('orgs').select('settings').eq('id', profile.org_id).single()
  const orgSettings = (orgRow as { settings?: unknown } | null)?.settings

  // Role dashboards (lib/dashboard-roles.ts), once the owner turns them on: owners / admins, operations and sales reps get their
  // role's standard preset or their own layout. This comes before the per-person Ops view and the operations redirect, which it
  // replaces for those people; anyone with no role preset (crew, setters, bookkeepers) falls through to the dashboard they have.
  if (readDashboardRoleSettings(orgSettings).roleDashboards) {
    const admin = createServiceClient()
    const roleFeatures = await getOrgFeatures(profile.org_id)
    const role = await loadRoleDashboard(admin, profile, orgSettings, roleFeatures)
    if (role) {
      const words = resolveOrgProfile(orgSettings).terms
      return (
        <div className="min-h-screen bg-gray-50">
          <Nav />
          <RoleDashboard
            firstName={profile.full_name?.split(' ')[0] || ''}
            role={role.role}
            cards={applyDashboardWords(role.cards, words)}
            layout={role.layout}
            offered={role.offered.map((o) => ({ key: o.key, label: sayDashboardWords(o.label, words), description: sayDashboardWords(o.description, words) }))}
            custom={role.custom}
            userId={profile.id}
            scoreboard={{ role: profile.role, orgProfile: clientOrgProfile(await loadOrgProfile(admin, profile.org_id)), canvassing: roleFeatures.canvassing }}
          />
        </div>
      )
    }
  }

  // Check user's dashboard_view preference
  // If set to 'ops', render the Ops Dashboard
  if (profile.dashboard_view === 'ops') {
    const admin = createServiceClient()
    const { canJobBoard } = await resolveOpsAccess(admin, authUser.id, profile)
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <div className="mb-6">
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Operations Dashboard</h1>
            <p className="text-gray-600 mt-1">Overview of jobs, materials, and work orders</p>
          </div>
          <OpsDashboard profile={profile} canJobBoard={canJobBoard} />
        </div>
      </div>
    )
  }

  // Legacy redirect for operations role (fallback)
  if (profile.role === 'operations' && !isSuperAdmin(profile)) {
    redirect('/ops/dashboard')
  }

  // Which dashboard this company has (lib/dashboard-cards.ts): the classic field-sales one — rendered exactly as it always was
  // when nothing is saved and the profile has no card list (roofing) — or an ordered list of cards.
  const orgProfile = resolveOrgProfile(orgSettings)
  const dashboard = resolveDashboard(orgSettings, orgProfile.dashboard.cards)
  if (dashboard.mode === 'cards') {
    const admin = createServiceClient()
    const resolved = await resolveDashboardViewer(admin, profile)
    // Off-season (weekly work quiet): owner / office see renewals and balances instead of the empty weekly cards.
    // (only probed when the saved list has a season card at all)
    const hasSeasonCards = dashboard.cards.some((c) => dashboardCardByKey(c.key)?.season)
    const viewer = { ...resolved, offSeason: hasSeasonCards ? await detectOffSeason(admin, profile.org_id, resolved, orgProfile.features) : false }
    const visible = cardsForViewer(dashboard.cards, viewer, orgProfile.features)
    const cards = applyDashboardWords(await loadDashboardCardData(admin, { profile, viewer, cards: visible, features: orgProfile.features }), orgProfile.terms)
    // A new company's owner / office sees "what to do next" instead of rows of zeros.
    const emptyStart = (viewer.audiences.has('owner') || viewer.audiences.has('office')) && dashboardIsEmpty(cards)
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <CardDashboard firstName={profile.full_name?.split(' ')[0] || ''} cards={cards} emptyStart={emptyStart} canEdit={isOrgSuperuserRoleSlug(profile.role) || isOwnerProfile(profile)} userId={profile.id} />
      </div>
    )
  }
  // A saved classic list only switches sections off; nothing saved = every section (the same props as before).
  const classicSections: ClassicSection[] | undefined = dashboard.custom
    ? CLASSIC_SECTIONS.filter((section) => dashboard.cards.some((c) => c.key === `classic-${section}`))
    : undefined

  const isAdmin = isOrgSuperuserRoleSlug(profile.role)
  const isRegionalManager = profile.role === 'regional_manager'
  const isSalesManager = profile.role === 'sales_manager'

  let dashboardSettings = null
  
  const { data: userSettings } = await supabase
    .from('dashboard_settings')
    .select('*')
    .eq('org_id', profile.org_id)
    .eq('user_id', profile.id)
    .single()
  
  if (userSettings) {
    dashboardSettings = userSettings.settings
  } else if (profile.team_id) {
    const { data: teamSettings } = await supabase
      .from('dashboard_settings')
      .select('*')
      .eq('org_id', profile.org_id)
      .eq('team_id', profile.team_id)
      .is('user_id', null)
      .single()
    
    if (teamSettings) dashboardSettings = teamSettings.settings
  }
  
  if (!dashboardSettings && profile.region_id) {
    const { data: regionSettings } = await supabase
      .from('dashboard_settings')
      .select('*')
      .eq('org_id', profile.org_id)
      .eq('region_id', profile.region_id)
      .is('team_id', null)
      .is('user_id', null)
      .single()
    
    if (regionSettings) dashboardSettings = regionSettings.settings
  }

  const settings = dashboardSettings || {
    widgets: ['stats', 'progress', 'appointments', 'activity'],
    goals: { doors_knocked: 100, inspections: 20, sales: 5 },
  }
  let teamMemberIds: string[] = [profile.id]
  if (isSalesManager && profile.team_id) {
    const { data: teamMembers } = await supabase
      .from('users')
      .select('id')
      .eq('team_id', profile.team_id)
    teamMemberIds = teamMembers?.map(m => m.id) || [profile.id]
  } else if (isRegionalManager && profile.region_id) {
    const { data: regionTeams } = await supabase
      .from('teams')
      .select('id')
      .eq('region_id', profile.region_id)
    const teamIds = regionTeams?.map(t => t.id) || []
    const { data: regionMembers } = await supabase
      .from('users')
      .select('id')
      .in('team_id', teamIds)
    teamMemberIds = regionMembers?.map(m => m.id) || [profile.id]
  } else if (isAdmin) {
    teamMemberIds = []
  } else if (!isRegionalManager && !isSalesManager && profile.team_id) {
    // Match team-stats / personal-stats: team members see team rollups (incl. closer-set inspections).
    const { data: teamMembers } = await supabase
      .from('users')
      .select('id')
      .eq('team_id', profile.team_id)
    teamMemberIds = teamMembers?.map(m => m.id) || [profile.id]
  }

  // This week (Sunday start) in the company's own zone — the same zone /api/dashboard/team-stats and personal-stats use,
  // so the first paint and the refetch agree.
  const orgTimeZone = await loadOrgTimeZone(createServiceClient(), profile.org_id)
  const { start: weekStart, end: weekEnd } = getDateRangeForTimeFrame('week', orgTimeZone)
  // The ticker row's "vs last week": the same loader over the same wall-clock window one week earlier (never a second definition).
  const prevWeek = getPreviousEqualWeekRange(orgTimeZone)

  // This period's doors, inspections set, sits, sales and calendar appointments come from the reporting
  // views (lib/reporting/period-metrics.ts) — one definition each, shared with /reports and the goals page.
  // Who may see whose numbers stays here: the rows carry the credited people, we filter them below.
  const [{ count: badgeCount }, periodRows, prevPeriodRows] = await Promise.all([
    supabase
      .from('user_badges')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', profile.id),
    fetchPeriodMetricRows(createServiceClient(), {
      orgId: profile.org_id,
      startIso: weekStart.toISOString(),
      endIso: weekEnd.toISOString(),
    }),
    fetchPeriodMetricRows(createServiceClient(), {
      orgId: profile.org_id,
      startIso: prevWeek.start.toISOString(),
      endIso: prevWeek.end.toISOString(),
    }).catch((e) => { console.error('dashboard: last week failed', e); return null }),
  ])

  const contactDispositionIdSet = getContactDispositionIdSet(
    (orgSettings as { canvass_dispositions?: any[] } | null | undefined)?.canvass_dispositions
  )
  const visibleIds = new Set([profile.id, ...teamMemberIds])

  let projectsQuery = supabase
    .from('projects')
    .select('status, created_at, owner_user_id')
    .eq('org_id', profile.org_id)

  // Closers see their own projects only in Account Overview — not the whole team's project count.
  const projectOwnerScopeIds =
    !isAdmin && isRepLikeCustomerRecordRole(profile.role) ? [profile.id] : teamMemberIds

  if (!isAdmin) {
    if (projectOwnerScopeIds.length > 1) {
      projectsQuery = projectsQuery.in('owner_user_id', projectOwnerScopeIds)
    } else {
      projectsQuery = projectsQuery.eq('owner_user_id', profile.id)
    }
  }
  const { data: projects } = await projectsQuery

  // Fetch all-time counts for Account Overview section
  // These are separate from the weekly stats used for progress tracking
  let allTimeLeadsQuery = supabase
    .from('leads')
    .select('id, status, source', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)
    // "Total Leads" = the pipeline rule (public.lead_in_pipeline): contact, booked or inbound. Bare door knocks and Solar pins are out.
    .eq('lead_in_pipeline', true)
  
  if (!isAdmin) {
    if (teamMemberIds.length > 1) {
      allTimeLeadsQuery = allTimeLeadsQuery.in('owner_user_id', teamMemberIds)
    } else {
      allTimeLeadsQuery = allTimeLeadsQuery.eq('owner_user_id', profile.id)
    }
  }
  const { count: totalLeadsCount } = await allTimeLeadsQuery

  // Count new leads (status = 'new')
  let newLeadsQuery = supabase
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)
    .eq('status', 'new')
    .eq('lead_in_pipeline', true)
  
  if (!isAdmin) {
    if (teamMemberIds.length > 1) {
      newLeadsQuery = newLeadsQuery.in('owner_user_id', teamMemberIds)
    } else {
      newLeadsQuery = newLeadsQuery.eq('owner_user_id', profile.id)
    }
  }
  const { count: newLeadsCount } = await newLeadsQuery

  // Count all-time opportunities
  let allTimeOppsQuery = supabase
    .from('opportunities')
    .select('id, status', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)
  
  if (!isAdmin) {
    if (teamMemberIds.length > 1) {
      allTimeOppsQuery = allTimeOppsQuery.in('owner_user_id', teamMemberIds)
    } else {
      allTimeOppsQuery = allTimeOppsQuery.eq('owner_user_id', profile.id)
    }
  }
  const { count: totalOppsCount } = await allTimeOppsQuery

  // Count open opportunities
  let openOppsQuery = supabase
    .from('opportunities')
    .select('id', { count: 'exact', head: true })
    .eq('org_id', profile.org_id)
    .eq('status', 'open')
  
  if (!isAdmin) {
    if (teamMemberIds.length > 1) {
      openOppsQuery = openOppsQuery.in('owner_user_id', teamMemberIds)
    } else {
      openOppsQuery = openOppsQuery.eq('owner_user_id', profile.id)
    }
  }
  const { count: openOppsCount } = await openOppsQuery

  const { data: pendingPrompts } = await supabase
    .from('pending_status_prompts')
    .select(`
      *,
      scheduled_appointments(
        *,
        leads(homeowner_name, address_text)
      )
    `)
    .eq('closer_user_id', profile.id)
    .eq('completed', false)
    .lte('prompt_at', new Date().toISOString())
    .order('prompt_at', { ascending: true })

  // Fetch team member stats for managers/admins and team members
  const orgFeatures = await getOrgFeatures(profile.org_id)
  const canvassingOn = orgFeatures.canvassing
  let teamMemberStats: any[] = []
  let setterTeamStats: any[] = []
  let closerTeamStats: any[] = []
  const canViewTeamLeaderboard =
    isAdmin || isSalesManager || isRegionalManager || !!profile.team_id

  if (canViewTeamLeaderboard) {
    let membersQuery = supabase
      .from('users')
      .select('id, full_name, role, show_in_reports, active')
      .eq('org_id', profile.org_id)

    if (isSalesManager && profile.team_id) {
      membersQuery = membersQuery.eq('team_id', profile.team_id)
    } else if (isRegionalManager && profile.region_id) {
      const { data: regionTeams } = await supabase
        .from('teams')
        .select('id')
        .eq('region_id', profile.region_id)
      const teamIds = regionTeams?.map(t => t.id) || []
      if (teamIds.length > 0) {
        membersQuery = membersQuery.in('team_id', teamIds)
      }
    } else if (!isAdmin && !isSalesManager && !isRegionalManager && profile.team_id) {
      membersQuery = membersQuery.eq('team_id', profile.team_id)
    }

    const { data: allMembers } = await membersQuery
    // Setter stats only exist for door-knocking companies: otherwise setter rows are neither built nor sent to the browser.
    const members = canvassingOn ? allMembers : (allMembers ?? []).filter((m) => !isSetterLikeRole(m.role))
    
    if (members && members.length > 0) {
      const built: any[] = []
      for (const member of members) {
        // Leads attributed to this member (owner or frozen pin id if user was deleted)
        const m = summarizePeriodRows(periodRows, new Set([member.id]), {
          setterLane: isSetterLikeRole(member.role),
          contactDispositionIdSet,
        })
        const { doors: rawDoors, contacts: rawContacts, inspectionsSet, inspectionsReceived, sits, sales: memberSalesCount } = m
        const finalDoors = rawDoors
        const finalContacts = rawContacts

        const memberCloseRate = sits > 0 ? (memberSalesCount / sits * 100) : null
        const memberApptsOnCalendar = m.calendar
        const memberEfficiency =
          memberApptsOnCalendar > 0 ? (memberSalesCount / memberApptsOnCalendar * 100) : null

        const statsRow = {
          id: member.id,
          name: member.full_name || 'Unknown',
          role: member.role,
          doorsKnocked: finalDoors,
          contacts: finalContacts,
          inspectionsSet,
          inspectionsReceived,
          sits,
          sales: memberSalesCount,
          closeRate: memberCloseRate !== null ? memberCloseRate.toFixed(0) : '—',
          efficiency: memberEfficiency !== null ? memberEfficiency.toFixed(0) : '—',
        }

        if (
          shouldShowUserOnTeamLeaderboard(
            { show_in_reports: member.show_in_reports, active: (member as { active?: boolean }).active },
            statsRow
          )
        ) {
          built.push(statsRow)
        }
      }

      teamMemberStats = built

      setterTeamStats = !canvassingOn ? [] : teamMemberStats
        .filter((m) => isSetterLikeRole(m.role))
        .sort((a, b) => {
          if (b.inspectionsSet !== a.inspectionsSet) return b.inspectionsSet - a.inspectionsSet
          if (b.sits !== a.sits) return b.sits - a.sits
          if (b.sales !== a.sales) return b.sales - a.sales
          return b.doorsKnocked - a.doorsKnocked
        })

      closerTeamStats = teamMemberStats
        .filter((m) => !isSetterLikeRole(m.role))
        .sort((a, b) => {
          if (b.sales !== a.sales) return b.sales - a.sales
          if (b.sits !== a.sits) return b.sits - a.sits
          const crA = a.closeRate === '—' ? -1 : parseFloat(a.closeRate)
          const crB = b.closeRate === '—' ? -1 : parseFloat(b.closeRate)
          if (crB !== crA) return crB - crA
          const effA = a.efficiency === '—' ? -1 : parseFloat(a.efficiency)
          const effB = b.efficiency === '—' ? -1 : parseFloat(b.efficiency)
          return effB - effA
        })
    }
  }

  // Data is already filtered by date in queries, so use directly
  const mine = summarizePeriodRows(periodRows, isAdmin ? null : visibleIds, {
    setterLane: isSetterLikeRole(profile.role),
    contactDispositionIdSet,
  })
  const { doors: doorsKnocked, contacts, inspectionsSet, sits: sitsThisWeek, sales: salesThisWeek } = mine
  const minePrev = prevPeriodRows
    ? summarizePeriodRows(prevPeriodRows, isAdmin ? null : visibleIds, { setterLane: isSetterLikeRole(profile.role), contactDispositionIdSet })
    : null

  // Close rate = sales / sits for the selected period
  const closeRate = sitsThisWeek > 0
    ? parseFloat((salesThisWeek / sitsThisWeek * 100).toFixed(1))
    : null

  // Efficiency = sales / appointments on closer's calendar in the selected period
  const appointmentsOnCalendar = mine.calendar
  const efficiency = appointmentsOnCalendar > 0
    ? parseFloat((salesThisWeek / appointmentsOnCalendar * 100).toFixed(1))
    : null

  const goals = settings.goals || { doors_knocked: 100, inspections: 20, sales: 5 }
  const progress = {
    doors_knocked: { current: doorsKnocked, goal: goals.doors_knocked },
    contacts: { current: contacts, goal: Math.round(goals.doors_knocked * 0.3) },
    inspections: { current: inspectionsSet, goal: goals.inspections },
    sales: { current: salesThisWeek, goal: goals.sales },
  }

  const tickers = classicTickers(
    { doors: doorsKnocked, inspectionsSet, sits: sitsThisWeek, sales: salesThisWeek },
    minePrev ? { doors: minePrev.doors, inspectionsSet: minePrev.inspectionsSet, sits: minePrev.sits, sales: minePrev.sales } : null,
    { doors_knocked: progress.doors_knocked, inspections: progress.inspections, sales: progress.sales },
    { canvassing: canvassingOn }
  )

  const stats = {
    // All-time counts for Account Overview
    totalLeads: totalLeadsCount || 0,
    newLeads: newLeadsCount || 0,
    totalOpportunities: totalOppsCount || 0,
    openOpportunities: openOppsCount || 0,
    totalProjects: projects?.length || 0,
    activeProjects: projects?.filter(p => ['open', 'in_progress'].includes(p.status)).length || 0,
    // Weekly stats
    closeRate,
    efficiency,
    doorsKnockedThisWeek: doorsKnocked,
    contactsThisWeek: contacts,
    inspectionsSetThisWeek: inspectionsSet,
    sitsThisWeek,
    salesThisWeek,
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <DashboardClient
        orgFeatures={orgFeatures}
        orgProfile={clientOrgProfile(await loadOrgProfile(createServiceClient(), profile.org_id))}
        profile={profile}
        stats={stats}
        progress={progress}
        pendingPrompts={pendingPrompts || []}
        settings={settings}
        teamMemberStats={teamMemberStats}
        setterTeamStats={setterTeamStats}
        closerTeamStats={closerTeamStats}
        canViewTeamLeaderboard={canViewTeamLeaderboard}
        badgeCount={badgeCount ?? 0}
        sections={classicSections}
        tickers={tickers}
      />
    </div>
  )
}
