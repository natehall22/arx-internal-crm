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
import { dashboardCloseRate, loadCloseRates } from '@/lib/coaching-data'
import { isDashboardPersonalKpiOrgWide } from '@/lib/dashboard-personal-kpi-scope'
import { rankReps, teamScoreboard } from '@/lib/reporting/rankings'
import { canSeeTeamScoreboard } from '@/lib/dashboard-member-scope'
import { isOrgSuperuserRoleSlug, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { pipelineLeadsViewReady, selectPipelineLeads } from '@/lib/pipeline-leads'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import CardDashboard from '@/components/dashboard/CardDashboard'
import RoleDashboard from '@/components/dashboard/RoleDashboard'
import type { ReactNode } from 'react'
import { readDashboardRoleSettings, roleFrameShowsCommission } from '@/lib/dashboard-roles'
import { loadPendingPrompts } from '@/lib/dashboard-prompts'
import { AUDIENCE_LABELS, CLASSIC_SECTIONS, applyDashboardWords, cardFeatureOff, cardsOfferedTo, cardsForViewer, dashboardCardByKey, dashboardIsEmpty, resolveDashboard, sayDashboardWords, type ClassicSection } from '@/lib/dashboard-cards'
import { detectOffSeason, loadDashboardCardData, loadRoleDashboard, onOpsView, resolveDashboardViewer, resolvePageFilters } from '@/lib/dashboard-cards-server'
import { anyCardTakesFilters, hasActiveFilters } from '@/lib/dashboard-filters'
import { withDashboardExtras } from '@/lib/today-cards'
import { loadDashboardShortcuts } from '@/lib/home-server'
import { DashboardShortcuts } from '@/components/dashboard/DashboardShortcuts'
import { resolveOrgProfile } from '@/lib/org-profile'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'
import { settingsOfRow, toneClass, uiToneOf } from '@/lib/company-look'

export default async function DashboardPage({ searchParams }: { searchParams?: Record<string, string | string[] | undefined> }) {
  const { authUser, profile } = await requireAuth()
  const supabase = createClient()

  // The company's settings: which dashboard it has (role dashboards, cards or the classic one).
  const { data: orgRow } = await createServiceClient().from('orgs').select('settings').eq('id', profile.org_id).single()
  const orgSettings = (orgRow as { settings?: unknown } | null)?.settings
  // The company's look (owner setting, lib/company-look.ts). Plain = the gray page and white cards as before.
  const uiTone = uiToneOf(settingsOfRow(orgRow))

  // Role dashboards (lib/dashboard-roles.ts), once the owner turns them on: owners / admins, operations (with the job board) and
  // sales reps get their role's standard preset or their own layout. For them it replaces the per-person Ops view and the
  // operations redirect (the operations dashboard is a card, first for anyone who chose the Ops view). Anyone with no role preset
  // (crew, setters, bookkeepers, operations without the job board) falls through to the dashboard they have today.
  // A company on the classic dashboard keeps every classic section as a card: the classic data below is then loaded as always and
  // the classic dashboard is drawn INSIDE the role dashboard (`embedded`), so nobody loses a widget.
  // Role dashboards off (2026-12-23, Nathan): the numbers that moved off Today sit on top of the dashboard each person already has
  // (every classic section, or the Ops view), drawn by the same component. A card company's own list carries them instead (below).
  const roleDashboardsOn = readDashboardRoleSettings(orgSettings).roleDashboards
  const opsOnly = profile.role === 'operations' && !isSuperAdmin(profile)
  const classicCompany = resolveDashboard(orgSettings, resolveOrgProfile(orgSettings).dashboard.cards).mode === 'classic'
  const shortcutsPromise = loadDashboardShortcuts(createServiceClient(), authUser.id, profile)
  let roleView: { render: (classicNode: ReactNode) => JSX.Element; sections: ClassicSection[] } | null = null
  if (roleDashboardsOn || classicCompany || profile.dashboard_view === 'ops' || opsOnly) {
    const admin = createServiceClient()
    // The page filters (Division, dates; lib/dashboard-filters.ts) from the URL, checked against the company's own trades.
    const [roleFeatures, page] = await Promise.all([getOrgFeatures(profile.org_id), resolvePageFilters(admin, profile.org_id, searchParams)])
    const role = await loadRoleDashboard(admin, profile, orgSettings, roleFeatures, undefined, { filters: page.active, timeZone: page.timeZone, standing: !roleDashboardsOn })
    if (role) {
      const words = resolveOrgProfile(orgSettings).terms
      const ops = role.layout.includes('ops-overview') ? { profile, canJobBoard: (await resolveOpsAccess(admin, authUser.id, profile)).canJobBoard } : undefined
      const scoreboardProfile = clientOrgProfile(await loadOrgProfile(admin, profile.org_id))
      // What the classic dashboard draws OUTSIDE its sections, for every role-dashboard viewer (outcome prompts, Unpaid referrals,
      // My Partners, the commission widget, badges): only the prompts and the badge count are read here, the rest load themselves.
      const [rolePrompts, { count: roleBadges }, shortcutsOf] = await Promise.all([
        loadPendingPrompts(supabase, profile),
        supabase.from('user_badges').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id).eq('user_id', profile.id),
        shortcutsPromise,
      ])
      const roleCards = applyDashboardWords(role.cards, words)
      // The commission widget stays for everyone who had it on the classic dashboard, and only them (roleFrameShowsCommission).
      const frame = { pendingPrompts: rolePrompts, badgeCount: roleBadges ?? 0, role: profile.role, incentives: roleFeatures.incentives, commission: roleFeatures.payroll && roleFrameShowsCommission(profile) }
      const render = (classicNode: ReactNode) => (
        <div className={`min-h-screen ${toneClass(uiTone, 'page', 'bg-gray-50')}`}>
          {/* Focus mode: no menu, only the cards (a wall screen or a meeting). */}
          {page.filters.focus ? null : <Nav />}
            <RoleDashboard
              firstName={profile.full_name?.split(' ')[0] || ''}
              role={role.role}
              cards={roleCards}
              layout={role.layout}
              offered={role.offered.map((o) => ({ key: o.key, label: sayDashboardWords(o.label, words), description: sayDashboardWords(o.description, words) }))}
              custom={role.custom}
              userId={profile.id}
              scoreboard={{ role: profile.role, orgProfile: scoreboardProfile, canvassing: roleFeatures.canvassing }}
              classicNode={classicNode}
              ops={ops}
              // The Ops view never drew the outcome prompts, referrals or commission around it.
              frame={role.standing?.opsView ? undefined : frame}
              filters={page.filters}
              divisions={page.divisions}
              spanLabel={page.spanLabel}
              showFilters={anyCardTakesFilters(role.layout.map((k) => dashboardCardByKey(k)))}
              shortcuts={shortcutsOf(roleCards)}
              settingsHref={role.standing ? (profile.role === 'admin' || profile.role === 'regional_manager' ? '/admin/dashboard-settings' : null) : undefined}
            />
        </div>
      )
      // A card company has no classic dashboard to keep, and a person who keeps no classic section needs none of its data: draw now.
      if (role.classicSections.length === 0 || !classicCompany) return render(null)
      roleView = { render, sections: role.classicSections }
    }
  }

  // Check user's dashboard_view preference
  // If set to 'ops', render the Ops Dashboard
  if (!roleView && onOpsView(profile)) {
    const admin = createServiceClient()
    const { canJobBoard } = await resolveOpsAccess(admin, authUser.id, profile)
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <div className="mb-6">
            <h1 className="look-h1 text-ui-title text-ink">Operations Dashboard</h1>
            <p className="text-gray-600 mt-1">Overview of jobs, materials, and work orders</p>
          </div>
            <OpsDashboard profile={profile} canJobBoard={canJobBoard} />
        </div>
      </div>
    )
  }

  // Legacy redirect for operations role (fallback)
  if (!roleView && profile.role === 'operations' && !isSuperAdmin(profile)) {
    redirect('/ops/dashboard')
  }

  // Which dashboard this company has (lib/dashboard-cards.ts): the classic field-sales one — rendered exactly as it always was
  // when nothing is saved and the profile has no card list (roofing) — or an ordered list of cards.
  const orgProfile = resolveOrgProfile(orgSettings)
  // …plus the charts and what moved off Today, when the saved list is from before that (drawn, never written over it).
  const dashboard = withDashboardExtras(resolveDashboard(orgSettings, orgProfile.dashboard.cards), orgSettings, orgProfile.today.ownerTiles, orgProfile.features)
  if (dashboard.mode === 'cards' && !roleView) {
    const admin = createServiceClient()
    const resolved = await resolveDashboardViewer(admin, profile)
    // Off-season (weekly work quiet): owner / office see renewals and balances instead of the empty weekly cards.
    // (only probed when the saved list has a season card at all)
    const hasSeasonCards = dashboard.cards.some((c) => dashboardCardByKey(c.key)?.season)
    const viewer = { ...resolved, offSeason: hasSeasonCards ? await detectOffSeason(admin, profile.org_id, resolved, orgProfile.features) : false }
    const visible = cardsForViewer(dashboard.cards, viewer, orgProfile.features)
    const page = await resolvePageFilters(admin, profile.org_id, searchParams)
    const cards = applyDashboardWords(await loadDashboardCardData(admin, { profile, viewer, cards: visible, features: orgProfile.features, compare: true, charts: true, filters: page.active, timeZone: page.timeZone }), orgProfile.terms)
    const canEdit = isOrgSuperuserRoleSlug(profile.role) || isOwnerProfile(profile)
    // Customize dashboard on the page edits the company's WHOLE list (every role's cards), the same data as Settings → Dashboard settings.
    const offered = cardsOfferedTo(orgProfile.features, 'cards')
    const tag = (c: { audience: readonly string[] }) => c.audience.map((a) => AUDIENCE_LABELS[a as keyof typeof AUDIENCE_LABELS]).join(', ')
    const editor = canEdit ? {
      layout: dashboard.cards.map((c) => c.key),
      goals: Object.fromEntries(dashboard.cards.map((c) => [c.key, c.goal])),
      offered: offered.map((c) => ({ key: c.key, label: sayDashboardWords(c.label, orgProfile.terms), description: sayDashboardWords(c.description, orgProfile.terms), tag: tag(c) })),
      custom: dashboard.custom,
    } : null
    // A new company's owner / office sees "what to do next" instead of rows of zeros.
    const emptyStart = (viewer.audiences.has('owner') || viewer.audiences.has('office')) && !hasActiveFilters(page.filters) && dashboardIsEmpty(cards)
    return (
      <div className={`min-h-screen ${toneClass(uiTone, 'page', 'bg-gray-50')}`}>
        {page.filters.focus ? null : <Nav />}
          <CardDashboard firstName={profile.full_name?.split(' ')[0] || ''} cards={cards} emptyStart={emptyStart} canEdit={canEdit}
            filters={page.filters} divisions={page.divisions} spanLabel={page.spanLabel} showFilters={anyCardTakesFilters(visible.map((v) => v.card))} editor={editor} shortcuts={(await shortcutsPromise)(cards)} />
      </div>
    )
  }
  // A saved classic list only switches sections off; nothing saved = every section (the same props as before).
  // A section of a feature the company does not have (My pay without payroll) is never drawn.
  const sectionOff = (section: ClassicSection) => cardFeatureOff(dashboardCardByKey(`classic-${section}`)!, orgProfile.features)
  const classicSections: ClassicSection[] | undefined = dashboard.custom || CLASSIC_SECTIONS.some(sectionOff)
    ? CLASSIC_SECTIONS.filter((section) => !sectionOff(section) && (!dashboard.custom || dashboard.cards.some((c) => c.key === `classic-${section}`)))
    : undefined

  const isAdmin = isOrgSuperuserRoleSlug(profile.role)
  const isRegionalManager = profile.role === 'regional_manager'
  const isSalesManager = profile.role === 'sales_manager'

  // The classic dashboard's reads, started together and waited for once (they used to run one after another). Each keeps its own
  // query, scope and fallback; only reads that need another's answer wait for it (the week needs the zone, the scoped counts need
  // the member ids).
  // Dashboard layout: the person's own, else their team's, else their region's (the first one that exists, in that order).
  const settingsPromise = (async () => {
    const [userRes, teamRes, regionRes] = await Promise.all([
      supabase
        .from('dashboard_settings')
        .select('*')
        .eq('org_id', profile.org_id)
        .eq('user_id', profile.id)
        .single(),
      profile.team_id
        ? supabase
            .from('dashboard_settings')
            .select('*')
            .eq('org_id', profile.org_id)
            .eq('team_id', profile.team_id)
            .is('user_id', null)
            .single()
        : Promise.resolve({ data: null }),
      profile.region_id
        ? supabase
            .from('dashboard_settings')
            .select('*')
            .eq('org_id', profile.org_id)
            .eq('region_id', profile.region_id)
            .is('team_id', null)
            .is('user_id', null)
            .single()
        : Promise.resolve({ data: null }),
    ])
    let found = null
    if (userRes.data) found = userRes.data.settings
    else if (teamRes.data) found = teamRes.data.settings
    if (!found && regionRes.data) found = regionRes.data.settings
    return found
  })()

  const teamMemberIdsPromise = (async (): Promise<string[]> => {
    if (isSalesManager && profile.team_id) {
      const { data: teamMembers } = await supabase
        .from('users')
        .select('id')
        .eq('team_id', profile.team_id)
      return teamMembers?.map(m => m.id) || [profile.id]
    }
    if (isRegionalManager && profile.region_id) {
      const { data: regionTeams } = await supabase
        .from('teams')
        .select('id')
        .eq('region_id', profile.region_id)
      const teamIds = regionTeams?.map(t => t.id) || []
      const { data: regionMembers } = await supabase
        .from('users')
        .select('id')
        .in('team_id', teamIds)
      return regionMembers?.map(m => m.id) || [profile.id]
    }
    if (isAdmin) return []
    if (!isRegionalManager && !isSalesManager && profile.team_id) {
      // Match team-stats / personal-stats: team members see team rollups (incl. closer-set inspections).
      const { data: teamMembers } = await supabase
        .from('users')
        .select('id')
        .eq('team_id', profile.team_id)
      return teamMembers?.map(m => m.id) || [profile.id]
    }
    return [profile.id]
  })()

  // This week (Sunday start) in the company's own zone — the same zone /api/dashboard/team-stats and personal-stats use,
  // so the first paint and the refetch agree.
  const timePromise = loadOrgTimeZone(createServiceClient(), profile.org_id).then((orgTimeZone) => {
    const { start: weekStart, end: weekEnd } = getDateRangeForTimeFrame('week', orgTimeZone)
    // The ticker row's "vs last week": the same loader over the same wall-clock window one week earlier (never a second definition).
    return { orgTimeZone, weekStart, weekEnd, prevWeek: getPreviousEqualWeekRange(orgTimeZone) }
  })

  // This period's doors, inspections set, sits, sales and calendar appointments come from the reporting
  // views (lib/reporting/period-metrics.ts) — one definition each, shared with /reports and the goals page.
  // Who may see whose numbers stays here: the rows carry the credited people, we filter them below.
  const periodRowsPromise = timePromise.then(({ weekStart, weekEnd }) =>
    fetchPeriodMetricRows(createServiceClient(), {
      orgId: profile.org_id,
      startIso: weekStart.toISOString(),
      endIso: weekEnd.toISOString(),
    })
  )
  const closeRatesPromise = loadCloseRates(createServiceClient(), profile.org_id)
  const prevPeriodRowsPromise = timePromise.then(({ prevWeek }) =>
    fetchPeriodMetricRows(createServiceClient(), {
      orgId: profile.org_id,
      startIso: prevWeek.start.toISOString(),
      endIso: prevWeek.end.toISOString(),
    }).catch((e) => { console.error('dashboard: last week failed', e); return null })
  )

  // Owner / admin all-time lead counts: the company's whole pipeline (no owner filter, and their row security is the company
  // itself), read from public.pipeline_leads — the same rule as lead_in_pipeline inline (parity-tested), ~60 ms instead of ~770 ms
  // per count for the original company. Everyone else keeps the row-security read below, unchanged.
  const adminLeadCount = isAdmin
    ? (status?: string) => {
        const admin = createServiceClient()
        return pipelineLeadsViewReady(admin, profile.org_id).then((viewReady) => {
          let q = selectPipelineLeads(admin, viewReady, profile.org_id, 'id', { count: 'exact', head: true })
          if (status) q = q.eq('status', status)
          return q as Promise<{ count: number | null }>
        })
      }
    : null

  const scopedCountsPromise = teamMemberIdsPromise.then(async (teamMemberIds) => {
    // Closers see their own projects only in Account Overview — not the whole team's project count.
    const projectOwnerScopeIds =
      !isAdmin && isRepLikeCustomerRecordRole(profile.role) ? [profile.id] : teamMemberIds

    // Counted by the database, not by reading the rows: a read stops at 1,000 and the card said 1,000.
    const projectCount = () => {
      const q = supabase.from('projects').select('id', { count: 'exact', head: true }).eq('org_id', profile.org_id)
      if (isAdmin) return q
      return projectOwnerScopeIds.length > 1 ? q.in('owner_user_id', projectOwnerScopeIds) : q.eq('owner_user_id', profile.id)
    }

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

    // Deal counts on the service client: they are already pinned to the company and to the person / their team's owner ids below.
    // A closer's token now only reads their own deals (closer_own_records, 202612220237), which would shrink a team count.
    const countClient = createServiceClient()
    // Count all-time opportunities
    let allTimeOppsQuery = countClient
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

    // Count open opportunities
    let openOppsQuery = countClient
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

    const [{ count: totalProjectsCount }, { count: activeProjectsCount }, { count: totalLeadsCount }, { count: newLeadsCount }, { count: totalOppsCount }, { count: openOppsCount }] = await Promise.all([
      projectCount(),
      projectCount().in('status', ['open', 'in_progress']),
      adminLeadCount ? adminLeadCount() : allTimeLeadsQuery,
      adminLeadCount ? adminLeadCount('new') : newLeadsQuery,
      allTimeOppsQuery,
      openOppsQuery,
    ])
    return { totalProjectsCount, activeProjectsCount, totalLeadsCount, newLeadsCount, totalOppsCount, openOppsCount }
  })

  const [
    dashboardSettings,
    teamMemberIds,
    { orgTimeZone, weekStart, weekEnd },
    { count: badgeCount },
    periodRows,
    prevPeriodRows,
    { totalProjectsCount, activeProjectsCount, totalLeadsCount, newLeadsCount, totalOppsCount, openOppsCount },
    // Inside a role dashboard the prompts are already read (RoleFrame draws them; the embedded classic dashboard does not): read once.
    pendingPrompts,
    orgFeatures,
    classicOrgProfile,
  ] = await Promise.all([
    settingsPromise,
    teamMemberIdsPromise,
    timePromise,
    supabase
      .from('user_badges')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', profile.id),
    periodRowsPromise,
    prevPeriodRowsPromise,
    scopedCountsPromise,
    roleView ? Promise.resolve([]) : loadPendingPrompts(supabase, profile),
    getOrgFeatures(profile.org_id),
    loadOrgProfile(createServiceClient(), profile.org_id),
  ])

  const settings = dashboardSettings || {
    widgets: ['stats', 'progress', 'appointments', 'activity'],
    goals: { doors_knocked: 100, inspections: 20, sales: 5 },
  }

  const closeRateOf = await closeRatesPromise
  const contactDispositionIdSet = getContactDispositionIdSet(
    (orgSettings as { canvass_dispositions?: any[] } | null | undefined)?.canvass_dispositions
  )
  const visibleIds = new Set([profile.id, ...teamMemberIds])

  // Fetch team member stats for managers/admins and team members
  const canvassingOn = orgFeatures.canvassing
  // Team scoreboard: THE ranking function (lib/reporting/rankings.ts), the same one /api/dashboard/team-stats and the Sisu
  // leaderboard read, over the rows already loaded above. Scope = the viewer's default (owners/admins the company,
  // regional managers their region, everyone else their team in the manager chain). Who sees the card is unchanged.
  const canViewTeamLeaderboard = canSeeTeamScoreboard(profile)
  const board = canViewTeamLeaderboard
    ? teamScoreboard(
    await rankReps(createServiceClient(), {
      orgId: profile.org_id,
      viewer: { id: profile.id, role: profile.role },
      period: { start: weekStart, end: weekEnd },
      timeZone: orgTimeZone,
      roster: 'everyone',
      rows: periodRows,
    }),
    closeRateOf
  )
    : null
  // Setter stats only exist for door-knocking companies: otherwise setter rows are neither built nor sent to the browser.
  const setterTeamStats = board && canvassingOn ? board.setterStats : []
  const closerTeamStats = board ? board.closerStats : []
  const teamMemberStats = [...setterTeamStats, ...closerTeamStats]

  // Data is already filtered by date in queries, so use directly
  const mine = summarizePeriodRows(periodRows, isAdmin ? null : visibleIds, {
    setterLane: isSetterLikeRole(profile.role),
    contactDispositionIdSet,
  })
  const { doors: doorsKnocked, contacts, inspectionsSet, sits: sitsThisWeek, sales: salesThisWeek } = mine
  const minePrev = prevPeriodRows
    ? summarizePeriodRows(prevPeriodRows, isAdmin ? null : visibleIds, { setterLane: isSetterLikeRole(profile.role), contactDispositionIdSet })
    : null

  // Team Coaching's own rate, sit by sit; it looks back up to a year, whatever the period. The same people as /api/dashboard/personal-stats.
  const close = await dashboardCloseRate(createServiceClient(), profile, isDashboardPersonalKpiOrgWide(profile.role), closeRatesPromise)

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
    totalProjects: totalProjectsCount || 0,
    activeProjects: activeProjectsCount || 0,
    // Weekly stats
    ...close,
    efficiency,
    doorsKnockedThisWeek: doorsKnocked,
    contactsThisWeek: contacts,
    inspectionsSetThisWeek: inspectionsSet,
    sitsThisWeek,
    salesThisWeek,
  }

  if (roleView) {
    // The classic dashboard inside the role dashboard: the same component and the same data, only the sections this person keeps.
    return roleView.render(
      <DashboardClient
        orgFeatures={orgFeatures}
        orgProfile={clientOrgProfile(classicOrgProfile)}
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
        sections={roleView.sections}
        tickers={tickers}
        embedded
      />
    )
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
        <DashboardClient
          orgFeatures={orgFeatures}
          orgProfile={clientOrgProfile(classicOrgProfile)}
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
        <div className="mx-auto max-w-7xl px-3 pb-6 sm:px-6 lg:px-8"><DashboardShortcuts items={(await shortcutsPromise)([])} /></div>
    </div>
  )
}
