export const dynamic = 'force-dynamic'

import Link from 'next/link'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import { requireAuth } from '@/lib/auth'
import { resolveJobMoneyGates, resolveOpsAccess } from '@/lib/ops-access'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import ProductionCalendarClient, { type ProductionCalendarCrew, type ProductionCalendarJob } from '../calendar/ProductionCalendarClient'
import InstallScheduleClient from './InstallScheduleClient'
import DispatchDay from '@/components/schedule/DispatchDay'
import { resolveStockActor } from '@/lib/equipment-db'
import { dispatchDay } from '@/lib/dispatch'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewDayHours } from '@/lib/crew-day-db'
import VisitsBoard from '@/components/service-plans/VisitsBoard'
import AllWorkCalendar from '@/components/schedule/AllWorkCalendar'
import { scheduleViewFor } from '@/lib/schedule-view'
import { visitFocusFromParam } from '@/lib/visit-tiles'
import { loadOrgTrades } from '@/lib/org-trades'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgProfile, t } from '@/lib/org-profile'
import { crewsLiveInSubs, loadSubCrews } from '@/lib/org-crew-list'
import { filterJobsForPerson } from '@/lib/closer-scope'

function transformCalendarJobs(rows: unknown[]): ProductionCalendarJob[] {
  return (rows || []).map((job: any) => ({
    ...job,
    assigned_crew: Array.isArray(job.assigned_crew) ? job.assigned_crew[0] : job.assigned_crew,
    assigned_sub: Array.isArray(job.assigned_sub) ? job.assigned_sub[0] : job.assigned_sub,
    customer: Array.isArray(job.customer) ? job.customer[0] : job.customer,
  }))
}

/**
 * Jobs → Schedule: the one home for install scheduling. "Board" is the sub-contractor dispatch board (view + assignment on
 * one screen, 2 clicks to put a sold job on a sub's day); "Calendar" is the production calendar of scheduled jobs.
 * Replaces the separate /ops/schedule and /ops/calendar screens (/ops/calendar redirects here).
 */
export default async function JobsSchedulePage({ searchParams }: { searchParams?: { view?: string; from?: string; focus?: string; day?: string } }) {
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
  let dispatch: React.ComponentProps<typeof DispatchDay> | null = null
  if (day) {
    const timeZone = await loadOrgTimeZone(admin, profile.org_id)
    const now = new Date()
    const moneyGates = await resolveJobMoneyGates(admin, profile, access)
    dispatch = {
      initialDay: dispatchDay(searchParams?.day, now, timeZone),
      today: dispatchDay(null, now, timeZone),
      visitsOn,
      canEdit: access.canEditJobs,
      canViewCosts: access.canViewJobFinancials,
      canViewBilling: moneyGates.books,
      dayHours: await loadCrewDayHours(admin, profile.org_id),
      // Fleet chip: the switch on and a person who manages equipment (the route checks again; others get no chip and no request).
      fleetOn: (await isOrgFeatureOn(profile.org_id, 'equipment')) && (await resolveStockActor(admin, profile as never).then((a) => a.manage, () => false)),
    }
  }
  let calendarJobs: ProductionCalendarJob[] = []
  let crews: ProductionCalendarCrew[] = []
  let calendarTrades: Array<{ slug: string; label: string; active?: boolean }> = []
  if (calendar) {
    const supabase = createClient()
    // Roofing keeps the legacy `crews` table; every other profile's crews are its sub_contractors (KR-37), the list All work and Visits use.
    const inSubs = crewsLiveInSubs(await loadOrgProfile(createServiceClient(), profile.org_id))
    const [jobsRes, crewsRes, orgTrades] = await Promise.all([
      supabase
        .from('production_jobs')
        .select(`
          id, customer_id, job_number, status, job_type, address_text,
          scheduled_date, scheduled_time_start, estimated_duration_hours, priority,
          assigned_crew:crews(id, name, color),
          assigned_sub:sub_contractors(id, company_name),
          customer:customers(name)
        `)
        .eq('org_id', profile.org_id)
        .not('scheduled_date', 'is', null)
        .in('status', ['scheduled', 'in_progress'])
        .order('scheduled_date'),
      inSubs ? loadSubCrews(createServiceClient(), profile.org_id) : supabase.from('crews').select('id, name, color, daily_capacity').eq('org_id', profile.org_id).eq('active', true).order('name').then((r) => r.data ?? []),
      loadOrgTrades(createServiceClient(), profile.org_id),
    ])
    // Limited to some work categories: only jobs inside them (job override, else customer).
    const calendarRows = await filterJobsForPerson(createServiceClient(), profile, (jobsRes.data ?? []) as unknown as Array<{ id: string; customer_id?: string | null }>)
    calendarJobs = transformCalendarJobs(calendarRows as unknown[])
    crews = crewsRes as ProductionCalendarCrew[]
    calendarTrades = orgTrades.map((t) => ({ slug: t.slug, label: t.label, active: t.active }))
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
        <Link href={visitsOn ? '/ops/schedule?view=board' : '/ops/schedule'} className={tab(view === 'board')} aria-current={view === 'board' ? 'page' : undefined}>Board</Link>
        <Link href="/ops/schedule?view=calendar" className={tab(calendar)} aria-current={calendar ? 'page' : undefined}>Calendar</Link>
      </nav>
      {dispatch ? <DispatchDay {...dispatch} /> : all ? <AllWorkCalendar /> : visits ? <VisitsBoard key={`${searchParams?.from ?? ''}:${searchParams?.focus ?? ''}`} initialFrom={/^\d{4}-\d{2}-\d{2}$/.test(searchParams?.from ?? '') ? (searchParams?.from as string) : null} initialFocus={visitFocusFromParam(searchParams?.focus)} /> : calendar ? <ProductionCalendarClient jobs={calendarJobs} crews={crews} trades={calendarTrades} canJobBoard={canJobBoard} embedded /> : <InstallScheduleClient embedded />}
    </div>
  )
}
