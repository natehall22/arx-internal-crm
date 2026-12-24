export const dynamic = 'force-dynamic'

import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { PageShell } from '@/components/ui/page-shell'
import MyDayClock from '@/components/time/MyDayClock'
import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import { loadWaitingForSignature } from '@/lib/signing/waiting'
import { requireAuth } from '@/lib/auth'
import { canAccessJobBoardFromPermissionNames } from '@/lib/permissions'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { loadFinishSetup } from '@/lib/finish-setup'
import { orgLogoHref } from '@/lib/files/files-object'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { listWaiting } from '@/lib/threads/waiting'
import CardGrid from '@/components/dashboard/CardGrid'
import { loadMyDayCards } from '@/lib/dashboard-cards-server'
import { applyDashboardWords, type CardData } from '@/lib/dashboard-cards'
import { categoryScopeOf } from '@/lib/category-scope'
import { opensMyDay } from '@/lib/today'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import { canSeeAllReminders } from '@/lib/reminders'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { hasFinancials } from '@/lib/financials-access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { loadNeedsYouStrip } from '@/lib/today-cards-server'
import { readTodaySettings } from '@/lib/today-cards'
import { TodaysCrews } from '@/components/today/TodaysCrews'
import { OperationsPulse } from '@/components/today/OperationsPulse'
import { TeamList } from '@/components/team/TeamList'
import { canViewTeamStatus, loadTeamStatus } from '@/lib/team-status-server'
import { todayCardKeys } from '@/lib/today-cards'
import { Button } from '@/components/ui/button'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { loadFixCaps, loadJobNames } from '@/lib/needs-fix-server'
import { todayGreeting } from '@/lib/today-greeting'
import { TodayTop } from '@/components/today/TodayTop'
import { loadTodaysCrews } from '@/lib/today-crews'
import { loadTodayQueues, resolveTodayViewer } from '@/lib/needs-doing'
import { loadHomeActions } from '@/lib/home-server'

const FOOT_LINK = 'inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4'

export default async function TodayPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  // Permissions, the company's industry profile and the Today kind: the one resolver (lib/needs-doing.ts), shared with the AI connector.
  const { perms, orgProfile, kind } = await resolveTodayViewer(admin, authUser.id, profile)

  // Setters work in the field: on a phone, Today IS the canvass app (unless the company switched door knocking off).
  const canvassOn = kind === 'setter' && orgProfile.features.canvassing
  if (canvassOn && /iPhone|Android|Mobile/i.test(headers().get('user-agent') ?? '')) redirect('/canvass')
  // A crew lead: crew-lead-only people land on My day (their crew's day, app/my-day); anyone with more gets a link to it.
  // Only where crew days exist (service plans on); a failed read is "no crews" (no redirect, no link).
  const ledCrews = orgProfile.features.servicePlans ? await loadCrewSubIds(admin, profile.org_id, profile.id).then((c) => c.led.length).catch(() => 0) : 0
  if (opensMyDay({ ledCrews, canJobBoard: canAccessJobBoardFromPermissionNames(perms), kind })) redirect('/my-day')

  // Everything below depends only on who is signed in, their kind and the profile, never on each other: all of it starts now and
  // the page waits once, for the slowest read (it used to wait for each in turn). Same loaders, same gates, same catches.
  // My day (it bails with no reads for a company with neither service plans nor the time clock).
  const myDayPromise = loadMyDayCards(admin, profile, orgProfile.features).catch((e) => { console.error('today: my day failed', e); return [] as CardData[] })
  // A new company's owner gets a "Finish setup" checklist until every step is done (never the original company; hides itself).
  const finishSetupPromise = isSuperAdmin(profile) ? loadFinishSetup(admin, profile.org_id, { servicePlansOn: orgProfile.features.servicePlans }).catch((e) => { console.error('today: finish setup failed', e); return null }) : Promise.resolve(null)
  // The company's settings (Today's cards per role, the margin target, team status on / off) and its time zone (greeting, dates).
  const orgRowPromise = Promise.resolve(admin.from('orgs').select('settings, logo_url').eq('id', profile.org_id).maybeSingle()).then((r) => r.data as { settings?: unknown; logo_url?: string | null } | null, () => null)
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
    ? orgRowPromise.then(async (row) => ((await canViewTeamStatus(admin, profile as never, perms, row?.settings ?? null)) ? loadTeamStatus(admin, profile.org_id, new Date(), { hideWhere: categoryScopeOf(profile).limited }) : null)).catch((e) => { console.error('today: team status failed', e); return null })
    : Promise.resolve(null)
  const canOpenBillingPromise = kind === 'owner' || kind === 'ops' ? callerCanAccessJobBilling(admin, profile).catch(() => false) : Promise.resolve(false)
  const waitingPromise = resolveThreadViewer(admin, profile).then((viewer) => listWaiting(admin, viewer)).catch(() => [])
  // Quick create: the person's own menu (reads no business data).
  const homePromise = loadHomeActions(admin, { userId: authUser.id, profile, perms, orgProfile }).catch((e) => { console.error('today: quick create failed', e); return null })
  // Waiting for a signature (never rejects; a failed read is an empty queue).
  const signaturesPromise = loadWaitingForSignature(admin, profile, perms)
  const [todayQueues, finishSetup, myDayCards, waiting, signatures, timeZone, canOpenBilling, crews, team] = await Promise.all([
    loadTodayQueues(admin, profile, { kind, perms, orgProfile }),
    finishSetupPromise,
    myDayPromise,
    waitingPromise,
    signaturesPromise,
    timeZonePromise,
    canOpenBillingPromise,
    crewsPromise,
    teamPromise,
  ])
  const { queues, needsYou } = todayQueues
  // The "Needs you" strip: counts from lists that already exist, each gated like the page it opens (owners and office only).
  const stripPromise = loadNeedsYouStrip(admin, profile, {
    kind, queues, unpaidInvoices: todayQueues.unpaidInvoices, canOpenBilling, financials: hasFinancials(perms),
    marginTarget: readTodaySettings((await orgRowPromise)?.settings).marginTarget, categoryLimited: categoryScopeOf(profile).limited, perms, timeZone,
    stock: { equipment: orgProfile.features.equipment, inventory: orgProfile.features.inventory },
  }).catch((e) => { console.error('today: needs-you strip failed', e); return [] })
  const [strip, home] = await Promise.all([stripPromise, homePromise])
  // A crew lead's or field tech's "My day" (stops + the time clock), from the same loaders as the dashboard card; nothing for anyone else.
  const myDay = applyDashboardWords(myDayCards, orgProfile.terms)
  const myDayHasClock = myDay.some((c) => c.kind === 'list' && c.key === 'my-day' && c.clock === true)
  const hello = todayGreeting(new Date(), timeZone, (profile as { full_name?: string | null }).full_name ?? null)
  // The one "Needs you" list: the same loads as above, one sentence and one button per record.
  // A failed caps read links nothing that needs a permission.
  const caps = kind === 'owner' || kind === 'ops' ? await loadFixCaps(admin, authUser.id, profile as never).catch(() => ({ edit: false, billing: false })) : { edit: false, billing: false }
  const jobIds = [...(needsYou?.jobs.map((j) => j.jobId) ?? []), ...queues.flatMap((q) => q.items.flatMap((i) => (i.jobId ? [i.jobId] : i.href.startsWith('/ops/jobs/') ? [i.href.slice('/ops/jobs/'.length)] : [])))]
  // Today's schedule: owners and office = crews out today; a rep = their appointments; a setter = the map they work from.
  const appointments = queues.find((q) => q.id === 'today-appointments')
  const needs = buildNeedsYouList({ queues, health: needsYou, names: await loadJobNames(admin, profile.org_id, jobIds), strip, caps, canFixPayPlans: isOwnerProfile(profile), waiting, signatures, inSchedule: [...(appointments ? [appointments.id] : []), ...(crews ? ['todays-visits'] : [])] })
  // A crew's stops (the dashboard's own My day list; its two count tiles stay on Dashboard).
  const stops = myDay.filter((c) => c.key === 'my-day')
  // The schedule keeps its Today / Week / Month view switch for whoever had it (the owner's card list per role); same rows, no extra read.
  const pulse = seesCrews && crews && todayCardKeys(kind === 'owner' ? 'owner' : 'ops', readTodaySettings((await orgRowPromise)?.settings), orgProfile.today.ownerTiles).includes('operations-pulse')
  const schedule = pulse && crews ? (
    <OperationsPulse data={{ kind: 'pulse', key: 'operations-pulse', label: 'Schedule', rows: crews.rows, total: crews.total, counts: crews.counts }} />
  ) : seesCrews ? (
    <TodaysCrews rows={crews?.rows ?? []} total={crews?.total ?? 0} empty={crews ? undefined : 'The schedule couldn’t load. Open it to check.'} link={{ label: 'Open calendar', href: '/ops/schedule' }} />
  ) : kind === 'closer' ? (
    <TodaysCrews rows={(appointments?.items ?? []).map((a) => ({ id: a.id, time: a.detail, where: a.title, crew: orgProfile.terms.inspection, pill: 'scheduled' as const, href: a.href }))} total={appointments?.count ?? 0} empty="No more appointments today." />
  ) : canvassOn ? (
    <TodaysCrews rows={[]} total={0} empty="Your stops are on the map." link={{ label: 'Open Canvass', href: '/canvass' }} />
  ) : stops.length === 0 ? (
    <TodaysCrews rows={[]} total={0} />
  ) : null
  const printTasks = orgProfile.features.reminders ? <Link prefetch={false} href={`/reminders/print?who=${canSeeAllReminders(profile) ? 'all' : 'mine'}`} className={FOOT_LINK}>Print tasks</Link> : null

  // The greeting band's mark: the company's own logo (the same row read above), none when it has not uploaded one.
  const orgRow = await orgRowPromise
  const logoHref = orgRow ? orgLogoHref(profile.org_id, { logo_url: orgRow.logo_url ?? null, settings: orgRow.settings as never }) : null

  return (
    <PageShell>
        <TodayTop
          eyebrow={hello.dateLabel}
          greeting={hello.greeting}
          quickCreate={home?.quickCreate ?? { leadHref: null, quote: null, visitLabel: null, task: orgProfile.features.reminders === true }}
          logoHref={logoHref}
          setup={finishSetup ? <FinishSetupCard items={finishSetup} /> : null}
          // Only for someone on a time-tracked crew (or leading one), and only one clock on the page: My day's card carries it when it has it.
          clock={myDayHasClock ? <CardGrid cards={stops} /> : orgProfile.features.timeTracking ? <MyDayClock /> : null}
          needs={needs}
          progressKey={`${hello.dateLabel}|capitol.today.seen.${profile.id}`}
          actions={ledCrews > 0 ? <Button asChild variant="secondary"><Link href="/my-day">My day</Link></Button> : undefined}
          needsEmpty={finishSetup ? undefined : <p className="rounded-card border border-surface-line bg-surface p-5 text-ui-lg font-semibold text-ink shadow-card">You’re all caught up. Nothing needs you right now.</p>}
          needsFooter={printTasks}
          schedule={<>
            {schedule}
            {team ? <TeamList people={team.people} limit={6} everyoneHref="/team" /> : null}
            {!myDayHasClock && stops.length > 0 ? <CardGrid cards={stops} /> : null}
            <div className="flex flex-wrap gap-x-5">
              {/* One way to the numbers, for people who have a Dashboard. */}
              {home?.items.some((i) => i.href === '/dashboard') ? <Link prefetch={false} href="/dashboard" className={FOOT_LINK}>Numbers are on your Dashboard</Link> : null}
              {/* Forms is not in the menu (2026-12-16): this link is its door. The waiting forms themselves are rows in Needs you. */}
              <WaitingForSignatureCard items={[]} total={0} mayOpenForms={signatures.mayOpenForms} maySend={signatures.maySend} />
            </div>
          </>}
        />
    </PageShell>
  )
}
