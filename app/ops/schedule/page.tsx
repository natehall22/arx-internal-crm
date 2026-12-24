export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { ymdInZone } from '@/lib/service-plans'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { resolveJobMoneyGates, resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'
import InstallScheduleClient from './InstallScheduleClient'
import DispatchDay from '@/components/schedule/DispatchDay'
import ScheduleMonth from '@/components/schedule/ScheduleMonth'
import SendSchedule from '@/components/schedule/SendSchedule'
import { resolveStockActor } from '@/lib/equipment-db'
import { dispatchDay } from '@/lib/dispatch'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import VisitsBoard from '@/components/service-plans/VisitsBoard'
import AllWorkCalendar from '@/components/schedule/AllWorkCalendar'
import { scheduleViewFor } from '@/lib/schedule-view'
import { visitFocusFromParam } from '@/lib/visit-tiles'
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
  // A company with service plans lives in its Visits: that is where /ops/schedule opens. The roofing install Board stays one
  // tap away ("?view=board"), and is still the default for a company without service plans.
  const view = scheduleViewFor(visitsOn, searchParams?.view)
  const visits = view === 'visits'
  const calendar = view === 'calendar'
  const all = view === 'all'
  const day = view === 'day'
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
      canViewCosts: access.canViewJobFinancials,
      canViewBilling: moneyGates.books,
      fleetOn,
    }
  }

  const tab = (active: boolean) => `inline-flex min-h-tap items-center rounded-ui px-4 text-ui-sm font-semibold ${active ? 'bg-brand-700 text-white' : 'border border-surface-line bg-surface text-ink'}`
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <nav aria-label="Schedule views" className="mx-auto flex max-w-[1800px] flex-wrap gap-2 px-4 pt-4">
        {visitsOn ? (
          <Link href="/ops/schedule?view=all" className={tab(all)} aria-current={all ? 'page' : undefined}>All work</Link>
        ) : null}
        {visitsOn ? (
          <Link href="/ops/schedule" className={tab(visits)} aria-current={visits ? 'page' : undefined}>{visitsWord}</Link>
        ) : null}
        <Link href="/ops/schedule?view=day" className={tab(day)} aria-current={day ? 'page' : undefined}>Day · crews</Link>
        <Link href={visitsOn ? '/ops/schedule?view=week' : '/ops/schedule'} className={tab(view === 'board')} aria-current={view === 'board' ? 'page' : undefined}>Week</Link>
        <Link href="/ops/schedule?view=month" className={tab(calendar)} aria-current={calendar ? 'page' : undefined}>Month</Link>
      </nav>
      {board?.canEdit ? (
        <div className="mx-auto max-w-[1800px] px-4 pt-3">
          <SendSchedule />
        </div>
      ) : null}
      {day && board ? (
        <DispatchDay initialDay={board.initialDay} today={board.today} visitsOn={visitsOn} canEdit={board.canEdit} canViewCosts={board.canViewCosts} canViewBilling={board.canViewBilling} dayHours={board.dayHours} fleetOn={board.fleetOn} />
      ) : all ? (
        <AllWorkCalendar />
      ) : visits ? (
        <VisitsBoard key={`${searchParams?.from ?? ''}:${searchParams?.focus ?? ''}`} initialFrom={/^\d{4}-\d{2}-\d{2}$/.test(searchParams?.from ?? '') ? (searchParams?.from as string) : null} initialFocus={visitFocusFromParam(searchParams?.focus)} />
      ) : calendar && board ? (
        <ScheduleMonth {...board} visitsOn={visitsOn} />
      ) : board ? (
        <InstallScheduleClient embedded {...board} visitsOn={visitsOn} weatherTap={searchParams?.fix === 'spot'} />
      ) : null}
    </div>
  )
}
