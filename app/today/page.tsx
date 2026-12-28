export const dynamic = 'force-dynamic'

import { cookies, headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import MyDayClock from '@/components/time/MyDayClock'
import WeatherCard from '@/components/weather/WeatherCard'
import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import { requireAuth } from '@/lib/auth'
import { canAccessJobBoardFromPermissionNames } from '@/lib/permissions'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { loadFinishSetup, setupUnderWay } from '@/lib/finish-setup'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import CardGrid from '@/components/dashboard/CardGrid'
import { loadMyDayCards } from '@/lib/dashboard-cards-server'
import { applyDashboardWords, type CardData } from '@/lib/dashboard-cards'
import { categoryScopeOf } from '@/lib/category-scope'
import { opensCanvass, opensMyDay } from '@/lib/today'
import { seenCookieName } from '@/lib/product-updates'
import { hasUnseenUpdate } from '@/lib/product-updates-server'
import { shouldLandOnWhatsNew, SIGN_IN_PARAM, SIGN_IN_PATH, WHATS_NEW_LANDING_PATH } from '@/lib/whats-new-landing'
import ForgetSignInFlag from '@/components/whats-new/ForgetSignInFlag'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import { canSeeAllReminders } from '@/lib/reminders'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { formatInTimeZone } from 'date-fns-tz'
import { readTodaySettings } from '@/lib/today-cards'
import { TodaysCrews } from '@/components/today/TodaysCrews'
import { OperationsPulse } from '@/components/today/OperationsPulse'
import { TeamList } from '@/components/team/TeamList'
import { canViewTeamStatus, loadTeamStatus } from '@/lib/team-status-server'
import { todayCardKeys } from '@/lib/today-cards'
import { Button } from '@/components/ui/button'
import { todayGreeting } from '@/lib/today-greeting'
import { TodayTop } from '@/components/today/TodayTop'
import { TwoStepReminder } from '@/components/today/TwoStepReminder'
import { loadTodaysCrews } from '@/lib/today-crews'
import { loadTodayViewer, loadTodayNeeds } from '@/lib/today-needs-server'
import { foldRows, todayTeamBeside } from '@/lib/needs-you-strip'
import { loadHomeActions } from '@/lib/home-server'

const FOOT_LINK = 'inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4'

export default async function TodayPage({ searchParams }: { searchParams?: { from?: string } }) {
  // Straight from the sign-in form with no page asked for (lib/whats-new-landing.ts); kept through two-step sign-in.
  const fromSignIn = searchParams?.from === SIGN_IN_PARAM
  const { authUser, profile, mfa } = await requireAuth(fromSignIn ? { next: SIGN_IN_PATH } : undefined)
  const admin = createServiceClient()
  // Permissions, the company's industry profile and the Today kind: the one resolver (lib/needs-doing.ts), shared with the AI connector.
  const { viewer: { perms, orgProfile, kind }, failed: viewerFailed } = await loadTodayViewer(admin, authUser.id, profile)

  // Setters work in the field: on a phone, Today IS the canvass app (unless the company switched door knocking off).
  const canvassOn = opensCanvass(kind, orgProfile.features)
  if (canvassOn && /iPhone|Android|Mobile/i.test(headers().get('user-agent') ?? '')) redirect('/canvass')
  // A crew lead: crew-lead-only people land on My day (their crew's day, app/my-day); anyone with more gets a link to it.
  // Only where crew days exist (service plans on); a failed read is "no crews" (no redirect, no link).
  const ledCrews = orgProfile.features.servicePlans ? await loadCrewSubIds(admin, profile.org_id, profile.id).then((c) => c.led.length).catch(() => 0) : 0
  if (opensMyDay({ ledCrews, canJobBoard: canAccessJobBoardFromPermissionNames(perms), kind })) redirect('/my-day')
  // Just signed in and there is a new feature for them: What's new first, once.
  if (fromSignIn && !viewerFailed && ledCrews === 0) {
    const seen = cookies().get(seenCookieName(profile.id))?.value
    if (await shouldLandOnWhatsNew(() => hasUnseenUpdate(admin, authUser.id, profile, seen, { landing: true, known: { perms, orgProfile, kind } }))) redirect(WHATS_NEW_LANDING_PATH)
  }

  // Everything below depends only on who is signed in, their kind and the profile, never on each other: all of it starts now and
  // the page waits once, for the slowest read (it used to wait for each in turn). Same loaders, same gates, same catches.
  // My day (it bails with no reads for a company with neither service plans nor the time clock).
  const myDayPromise = loadMyDayCards(admin, profile, orgProfile.features).catch((e) => { console.error('today: my day failed', e); return [] as CardData[] })
  // A new company's owner gets a "Finish setup" checklist until every step is done (never the original company; hides itself).
  const finishSetupPromise = isSuperAdmin(profile) ? loadFinishSetup(admin, profile.org_id, { servicePlansOn: orgProfile.features.servicePlans, goalsOn: orgProfile.features.fullReports }).catch((e) => { console.error('today: finish setup failed', e); return null }) : Promise.resolve(null)
  // The company's settings (Today's cards per role, the margin target, team status on / off) and its time zone (greeting, dates).
  const orgRowPromise = Promise.resolve(admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()).then((r) => r.data as { settings?: unknown } | null, () => null)
  const orgSettingsPromise: Promise<unknown> = orgRowPromise.then((row) => row?.settings ?? null)
  const timeZonePromise = loadOrgTimeZone(admin, profile.org_id).catch(() => DEFAULT_TIMEZONE)
  // Today's schedule for owners and office: the crews, jobs and visits out today. Not for a category-limited person (the
  // schedule is company-wide). A failed read is null: said on the card, never shown as an empty day.
  const seesCrews = (kind === 'owner' || kind === 'ops') && !categoryScopeOf(profile).limited
  const crewsPromise = seesCrews
    ? timeZonePromise.then((timeZone) => loadTodaysCrews(admin, profile.org_id, orgProfile.features, new Date(), { timeZone })).catch((e) => { console.error('today: crews failed', e); return null })
    : Promise.resolve(null)
  // Who's where: owners and office, company setting on, never field roles (lib/team-status.ts). A failed read hides the card.
  const teamPromise = kind === 'owner' || kind === 'ops'
    ? orgRowPromise.then(async (row) => ((await canViewTeamStatus(admin, profile as never, perms, row?.settings ?? null)) ? loadTeamStatus(admin, profile.org_id, new Date(), { hideWhere: categoryScopeOf(profile).limited, timeClock: orgProfile.features.timeTracking }) : null)).catch((e) => { console.error('today: team status failed', e); return null })
    : Promise.resolve(null)
  // Quick create: the person's own menu (reads no business data).
  const homePromise = loadHomeActions(admin, { userId: authUser.id, profile, perms, orgProfile }).catch((e) => { console.error('today: quick create failed', e); return null })
  // The "Needs you" list and what it is built from: the one loader (lib/today-needs-server.ts), which the "Fix it" ring asks too.
  const todayNeedsPromise = loadTodayNeeds(admin, authUser.id, profile, { kind, perms, orgProfile }, { viewerFailed, orgRow: orgRowPromise, timeZone: timeZonePromise, crews: crewsPromise })
  const [{ todayQueues, signatures, needs }, finishSetup, myDayCards, timeZone, crews, team, home] = await Promise.all([
    todayNeedsPromise,
    finishSetupPromise,
    myDayPromise,
    timeZonePromise,
    crewsPromise,
    teamPromise,
    homePromise,
  ])
  const { queues } = todayQueues
  // A crew lead's or field tech's "My day" (stops + the time clock), from the same loaders as the dashboard card; nothing for anyone else.
  const myDay = applyDashboardWords(myDayCards, orgProfile.terms)
  const myDayHasClock = myDay.some((c) => c.kind === 'list' && c.key === 'my-day' && c.clock === true)
  const hello = todayGreeting(new Date(), timeZone, (profile as { full_name?: string | null }).full_name ?? null)
  // Today's schedule: owners and office = crews out today; a rep = their appointments; a setter = the map they work from.
  const appointments = queues.find((q) => q.id === 'today-appointments')
  // A crew's day (the dashboard's own My day cards). The one with the clock goes on top; the counts follow the stops.
  const stops = [...myDay].sort((a, b) => Number(b.key === 'my-day') - Number(a.key === 'my-day'))
  // The schedule keeps its Today / Week view switch for whoever had it (the owner's card list per role); same rows, no extra read.
  const pulse = seesCrews && crews && todayCardKeys(kind === 'owner' ? 'owner' : 'ops', readTodaySettings((await orgRowPromise)?.settings), orgProfile.today.ownerTiles).includes('operations-pulse')

  const canvassLink = { label: 'Open Canvass', href: '/canvass' } // roofing-ok: only drawn with the canvassing switch on (canvassOn)
  const schedule = pulse && crews ? (
    <OperationsPulse data={{ kind: 'pulse', key: 'operations-pulse', label: 'Schedule', rows: crews.rows, total: crews.total, counts: crews.counts, next: crews.next }} />
  ) : seesCrews ? (
    <TodaysCrews rows={crews?.rows ?? []} total={crews?.total ?? 0} next={crews?.next} empty={crews ? undefined : 'The schedule couldn’t load. Open it to check.'} link={{ label: 'Open calendar', href: '/ops/schedule' }} />
  ) : kind === 'closer' ? (
    <TodaysCrews rows={(appointments?.items ?? []).map((a) => ({ id: a.id, time: a.detail, where: a.title, crew: orgProfile.terms.inspection, pill: 'scheduled' as const, href: a.href }))} total={appointments?.count ?? 0} empty="No more appointments today." />
  ) : canvassOn ? (
    <TodaysCrews rows={[]} total={0} empty="Your stops are on the map." link={canvassLink} />
  ) : stops.length === 0 ? (
    <TodaysCrews rows={[]} total={0} />
  ) : null
  // Weather above the day's list: owners and office who see the job board (the card's own routes check again and it loads after the page).
  const seesWeather = (kind === 'owner' || kind === 'ops') && canAccessJobBoardFromPermissionNames(perms)
  const printTasks = orgProfile.features.reminders ? <Link prefetch={false} href={`/reminders/print?who=${canSeeAllReminders(profile) ? 'all' : 'mine'}`} className={FOOT_LINK} data-print-tasks>Print tasks</Link> : null

  // The next thing worth doing on a quiet day, only where the person already has that page.
  const quietNext = seesCrews ? { label: 'Plan the schedule', href: '/ops/schedule' } : canvassOn ? canvassLink : null
  const scheduleRows = pulse && crews ? crews.rows.length : seesCrews ? crews?.rows.length ?? 0 : appointments?.items.length ?? 0

  const setupFolded = !!finishSetup && setupUnderWay(finishSetup)
  const setupCard = finishSetup ? <FinishSetupCard items={finishSetup} folded={setupFolded} /> : null

  return (
    <PageShell>
        {fromSignIn ? <ForgetSignInFlag /> : null}
        {/* Two-step sign-in is due soon for this role and not set up yet: said here before the day it locks every page. */}
        {mfa?.graceEndsAt ? <TwoStepReminder by={formatInTimeZone(new Date(mfa.graceEndsAt), await timeZonePromise, 'EEEE, MMMM d')} /> : null}
        <TodayTop
          eyebrow={hello.dateLabel}
          greeting={hello.greeting}
          quickCreate={home?.quickCreate ?? { leadHref: null, quote: null, visitLabel: null, task: orgProfile.features.reminders === true }}
          dashboardHref={home?.items.some((i) => i.href === '/dashboard') ? '/dashboard' : null}
          setup={setupFolded ? null : setupCard}
          setupBelow={setupFolded ? setupCard : null}
          // Only for someone on a time-tracked crew (or leading one), and only one clock on the page: My day's card carries it when it has it.
          clock={myDayHasClock ? <CardGrid cards={stops.filter((c) => c.key === 'my-day')} /> : orgProfile.features.timeTracking ? <MyDayClock /> : null}
          needs={needs}
          progressKey={`${hello.dateLabel}|capitol.today.seen.${profile.id}`}
          actions={ledCrews > 0 ? <Button asChild variant="secondary"><Link href="/my-day">My day</Link></Button> : undefined}
          quiet={finishSetup && !setupFolded ? null : { done: crews?.counts.done ?? 0, next: quietNext }}
          needsFooter={<>
            {printTasks}
            {/* Forms is not in the menu (2026-12-16): this link is its door. The waiting forms themselves are rows above. */}
            <WaitingForSignatureCard items={[]} total={0} mayOpenForms={signatures.mayOpenForms} maySend={signatures.maySend} />
          </>}
          schedule={<>
            {schedule}
            {(myDayHasClock ? stops.filter((c) => c.key !== 'my-day') : stops).length > 0 ? <CardGrid cards={myDayHasClock ? stops.filter((c) => c.key !== 'my-day') : stops} /> : null}
          </>}
          weather={seesWeather ? <WeatherCard visits={orgProfile.features.servicePlans === true} /> : null}
          team={team ? <TeamList people={team.people} limit={6} everyoneHref="/team" /> : null}
          teamBeside={todayTeamBeside({ rows: foldRows(needs.rows, needs.groups).length, upcoming: needs.upcoming.length, scheduleRows, ranges: !!pulse })}
        />
    </PageShell>
  )
}
