export const dynamic = 'force-dynamic'

import { ymdInZone } from '@/lib/service-plans'
import { redirect } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import { requireAuth } from '@/lib/auth'
import { resolveJobMoneyGates, resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import InstallScheduleClient from './InstallScheduleClient'
import DispatchDay from '@/components/schedule/DispatchDay'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'
import { ScheduleShell } from '@/components/schedule/ScheduleToolbar'
import { resolveStockActor } from '@/lib/equipment-db'
import { dispatchDay } from '@/lib/dispatch'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import VisitsBoard from '@/components/service-plans/VisitsBoard'
import AllWorkCalendar from '@/components/schedule/AllWorkCalendar'
import { companyHasVisits } from '@/lib/all-work-db'
import { scheduleTabs, openingView } from '@/lib/schedule-view'
import { visitFocusFromParam, visitsOpenFrom } from '@/lib/visit-tiles'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgProfile, t } from '@/lib/org-profile'

/**
 * Jobs → Schedule: the one home for crew scheduling. Day (by crew), Week (crews × days) and Month share one board kit
 * (components/schedule/schedule-kit.tsx): drag and drop, Undo, capacity against the company crew day, Not assigned on the
 * right. Replaces the separate /ops/schedule and /ops/calendar screens (/ops/calendar redirects here).
 */
export default async function JobsSchedulePage({ searchParams }: { searchParams?: { view?: string; from?: string; focus?: string; day?: string; fix?: string } }) {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  const access = await resolveOpsAccess(admin, authUser.id, profile)
  const { canJobBoard } = access
  if (!canJobBoard) redirect('/dashboard')
  // Ready to bill / Hours to bill moved to Money → Billing (/billing); their old links land there.
  if (searchParams?.view === 'billing') redirect('/billing?view=ready')
  if (searchParams?.view === 'hours') redirect('/billing?view=hours')

  // Service-plan visits (lib/service-plans.ts) live here as a third view, for companies with service plans on.
  const visitsOn = await isOrgFeatureOn(profile.org_id, 'servicePlans')
  // The tab's word follows the company profile (lawn: "Service"; everyone else: "Visits").
  const visitsWord = visitsOn ? t(await loadOrgProfile(createServiceClient(), profile.org_id), 'visits') : 'Visits'
  // A company with visits opens on All work, everyone else (service plans on or off) on Week. An old Visits link with no view (?from= / ?focus=,
  // a ticker tile or a bookmark) still lands on Visits.
  const view = await openingView(visitsOn, searchParams?.view || (searchParams?.from || searchParams?.focus ? 'visits' : undefined), () => companyHasVisits(admin, profile.org_id))
  const visits = view === 'visits'
  const calendar = view === 'calendar'
  const all = view === 'all'
  const day = view === 'day'
  // Visits opens on the company's week, like Week: the week holding today, or the day a link names.
  let visitsFrom: string | null = null
  let visitsWeekStart: number | undefined
  let visitsDayHours: number | undefined
  let visitsToday: string | undefined
  let lateRolls = false
  if (visits) {
    const [zone, crewDay, late] = await Promise.all([loadOrgTimeZone(admin, profile.org_id), loadCrewDaySettings(admin, profile.org_id), isOrgFeatureOn(profile.org_id, 'lateRolls')])
    lateRolls = late
    visitsWeekStart = crewDay.weekStartDay
    visitsDayHours = crewDay.hours
    visitsToday = ymdInZone(new Date(), zone)
    visitsFrom = visitsOpenFrom(searchParams?.from ?? searchParams?.day, visitFocusFromParam(searchParams?.focus), visitsToday, crewDay.weekStartDay)
  }
  // Day, Week and Month read the same company facts: today in the company's zone, its crew day and week start, money gates.
  let board: { today: string; initialDay: string; dayHours: number; weekStartDay: number; canEdit: boolean; canViewCosts: boolean; canViewBilling: boolean; fleetOn: boolean } | null = null
  if (day || calendar || view === 'board') {
    // Fleet chip: the switch on and a person who manages equipment (the route checks again; others get no chip and no request).
    const fleetOnP = isOrgFeatureOn(profile.org_id, 'equipment').then((on) => (on ? resolveStockActor(admin, profile as never).then((a) => a.manage, () => false) : false))
    const [timeZone, moneyGates, crewDay, fleetOn] = await Promise.all([loadOrgTimeZone(admin, profile.org_id), resolveJobMoneyGates(admin, profile, access), loadCrewDaySettings(admin, profile.org_id), fleetOnP])
    const now = new Date()
    // Day, Week and Month open on the company's today (its own time zone); a ?day= that is a real date wins.
    const today = ymdInZone(now, timeZone)
    board = {
      today,
      initialDay: searchParams?.day ? dispatchDay(searchParams.day, now, timeZone) : today,
      dayHours: crewDay.hours,
      weekStartDay: crewDay.weekStartDay,
      canEdit: access.canEditJobs,
      canViewCosts: access.canViewJobFinancials && (await isOrgFeatureOn(profile.org_id, 'jobCosts')),
      canViewBilling: moneyGates.books,
      fleetOn,
    }
  }

  // The shared page frame; each view keeps its own wider padding, so the board has every pixel.
  return (
    <PageShell width="list" className="block max-w-none px-0 pt-0 pb-0 sm:px-0 sm:pt-0 sm:pb-0 lg:px-0">
      <ScheduleShell tabs={scheduleTabs(visitsOn, visitsWord)} current={view} canEdit={access.canEditJobs}>
        {day && board ? (
          <DispatchDay initialDay={board.initialDay} today={board.today} visitsOn={visitsOn} canEdit={board.canEdit} canViewCosts={board.canViewCosts} canViewBilling={board.canViewBilling} dayHours={board.dayHours} fleetOn={board.fleetOn} />
        ) : all ? (
          <AllWorkCalendar />
        ) : visits ? (
          <VisitsBoard lateRolls={lateRolls} key={`${searchParams?.from ?? ''}:${searchParams?.focus ?? ''}:${searchParams?.day ?? ''}`} today={visitsToday} initialFrom={visitsFrom} weekStartDay={visitsWeekStart} dayHours={visitsDayHours} linked={Boolean(searchParams?.from || searchParams?.focus || searchParams?.day)} initialFocus={visitFocusFromParam(searchParams?.focus)} />
        ) : calendar && board ? (
          <ScheduleMonth {...board} visitsOn={visitsOn} />
        ) : board ? (
          // The board reads the day from the address itself: these props are as first sent, and the address moves.
          <InstallScheduleClient embedded {...board} initialDay={null} visitsOn={visitsOn} weatherTap={searchParams?.fix === 'spot'} />
        ) : null}
      </ScheduleShell>
    </PageShell>
  )
}
