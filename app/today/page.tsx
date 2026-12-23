export const dynamic = 'force-dynamic'

import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import MyDayClock from '@/components/time/MyDayClock'
import WaitingOnYou from '@/components/threads/WaitingOnYou'
import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import { loadWaitingForSignature } from '@/lib/signing/waiting'
import type { StatTile } from '@/components/ui/stat-tiles'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { requireAuth } from '@/lib/auth'
import { getDateRangeForTimeFrame, getPreviousEqualWeekRange } from '@/lib/date-ranges'
import { canAccessJobBoardFromPermissionNames } from '@/lib/permissions'
import { fetchPeriodMetricRows, getContactDispositionIdSet, summarizePeriodRows } from '@/lib/reporting/period-metrics'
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
import { loadBilledLast7Days } from '@/lib/billed-recent'
import { hasFinancials } from '@/lib/financials-access'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { loadNeedsYouStrip, loadTodayKpis } from '@/lib/today-cards-server'
import { buildNeedsYouList } from '@/lib/needs-you-strip'
import { loadFixCaps, loadJobNames } from '@/lib/needs-fix-server'
import { canViewTeamStatus, loadTeamStatus } from '@/lib/team-status-server'
import { todayGreeting } from '@/lib/today-greeting'
import { TodayTop } from '@/components/today/TodayTop'
import { loadTodaysCrews } from '@/lib/today-crews'
import { loadTodayQueues, resolveTodayViewer } from '@/lib/needs-doing'
import { loadHomeActions } from '@/lib/home-server'
import { shortcutsFor, type ShortcutCount } from '@/lib/home-actions'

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
  // Today's number cards by role (owner decision 2026-12-22): owners, office and sales get their role's catalog cards (the owner
  // sets them per role in Settings); crew keep My day; setters keep their door numbers below. Money cards are cut on the server.
  const roleCards = kind === 'owner' || kind === 'ops' || kind === 'closer'
  const kpisPromise = roleCards ? orgSettingsPromise.then((settings) => timeZonePromise.then((timeZone) => loadTodayKpis(admin, profile, settings, orgProfile.features, { terms: orgProfile.terms, ownerTiles: orgProfile.today.ownerTiles, perms, timeZone }))).catch((e) => { console.error('today: role cards failed', e); return null }) : Promise.resolve(null)
  // Who's where: owners and office, company setting on, never field roles (lib/team-status.ts). A failed read hides the card.
  const teamPromise = kind === 'owner' || kind === 'ops'
    ? orgSettingsPromise.then(async (settings) => ((await canViewTeamStatus(admin, profile as never, perms, settings)) ? loadTeamStatus(admin, profile.org_id, new Date(), { hideWhere: categoryScopeOf(profile).limited }) : null)).catch((e) => { console.error('today: team status failed', e); return null })
    : Promise.resolve(null)
  // Today's crews: owners and office (not a category-limited person: the schedule is company-wide). A failed read hides the card.
  // The Operations pulse card (owner sets it per role) draws the same rows with its donut, so it replaces this list when it is on.
  const crewsPromise = (kind === 'owner' || kind === 'ops') && !categoryScopeOf(profile).limited
    ? kpisPromise.then((k) => (k?.pulse ? null : timeZonePromise.then((timeZone) => loadTodaysCrews(admin, profile.org_id, orgProfile.features, new Date(), { timeZone })))).catch((e) => { console.error('today: crews failed', e); return null })
    : Promise.resolve(null)
  const canOpenBillingPromise = kind === 'owner' || kind === 'ops' ? callerCanAccessJobBilling(admin, profile).catch(() => false) : Promise.resolve(false)
  const waitingPromise = resolveThreadViewer(admin, profile).then((viewer) => listWaiting(admin, viewer)).catch(() => [])
  // Quick create and the shortcut tiles: the person's own menu (reads no business data).
  const homePromise = loadHomeActions(admin, { userId: authUser.id, profile, perms, orgProfile }).catch((e) => { console.error('today: shortcuts failed', e); return null })
  // Waiting for a signature (never rejects; a failed read is an empty queue).
  const signaturesPromise = loadWaitingForSignature(admin, profile, perms)
  const [todayQueues, finishSetup, myDayCards, waiting, signatures, kpis, team, timeZone, canOpenBilling, crews] = await Promise.all([
    loadTodayQueues(admin, profile, { kind, perms, orgProfile }),
    finishSetupPromise,
    myDayPromise,
    waitingPromise,
    signaturesPromise,
    kpisPromise,
    teamPromise,
    timeZonePromise,
    canOpenBillingPromise,
    crewsPromise,
  ])
  const { queues, needsYou } = todayQueues
  // The "Needs you" strip: counts from lists that already exist, each gated like the page it opens (owners and office only).
  const stripPromise = loadNeedsYouStrip(admin, profile, {
    kind, queues, unpaidInvoices: todayQueues.unpaidInvoices, canOpenBilling, financials: kpis?.financials ?? false,
    marginTarget: kpis?.marginTarget ?? null, categoryLimited: categoryScopeOf(profile).limited, perms, timeZone,
    stock: { equipment: orgProfile.features.equipment, inventory: orgProfile.features.inventory },
  }).catch((e) => { console.error('today: needs-you strip failed', e); return [] })
  // People with no role cards (setters, crew, someone whose role resolves to no preset, or a failed role-card load) keep exactly the
  // tiles Today showed them before 2026-12-22: a service company's profile tiles (`today.ownerTiles`, every kind but the setter),
  // otherwise the field-sales week with last week's equal window (the same loaders as before, never a second definition).
  const tilesPromise: Promise<StatTile[]> = kpis ? Promise.resolve(kpis.tiles) : (async (): Promise<StatTile[]> => {
    const profileTiles = kind !== 'setter' ? orgProfile.today.ownerTiles : undefined
    const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
    if (profileTiles) {
      const billedWeek = profileTiles.includes('billed-week') && hasFinancials(perms) ? await loadBilledLast7Days(admin, profile) : undefined
      return profileTiles.flatMap<StatTile>((key) => {
        // No service plans = no visits to count (hide the tile); a failed visits load shows '—', never a false 0.
        if (key === 'visits-left-today') return todayQueues.visitsOn ? [{ key: 'visits-left', label: `${orgProfile.terms.visits} left today`, value: todayQueues.visitQueues.find((q) => q.id === 'todays-visits')?.count ?? '—' }] : []
        if (key === 'unpaid-invoices') return todayQueues.unpaidInvoices ? [{ key: 'unpaid-invoices', label: 'Unpaid invoices', value: todayQueues.unpaidInvoices.empty.includes('couldn’t load') ? '—' : todayQueues.unpaidInvoices.count }] : []
        return billedWeek === undefined ? [] : [{ key: 'billed-7d', label: 'Billed, last 7 days', money: true, value: billedWeek === null ? '—' : usd(billedWeek) }]
      })
    }
    if (kind === 'crew') return []
    const { start, end } = getDateRangeForTimeFrame('week', DEFAULT_TIMEZONE)
    const prevWeek = getPreviousEqualWeekRange(DEFAULT_TIMEZONE)
    const [rows, prevRows] = await Promise.all([
      fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: start.toISOString(), endIso: end.toISOString() }),
      fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: prevWeek.start.toISOString(), endIso: prevWeek.end.toISOString() }).catch((e) => { console.error('today: last week failed', e); return null }),
    ])
    const opts = { setterLane: kind === 'setter', contactDispositionIdSet: getContactDispositionIdSet(undefined) }
    const scope = kind === 'owner' || kind === 'ops' ? null : new Set([profile.id])
    const mine = summarizePeriodRows(rows, scope, opts)
    const prev = prevRows ? summarizePeriodRows(prevRows, scope, opts) : null
    const vs = 'vs last week'
    const t = (label: string, cur: number, previous: number | undefined): StatTile => ({ key: label.toLowerCase().replace(/\W+/g, '-'), label, value: cur, compare: { current: cur, previous, vs } })
    if (kind === 'setter') return [t('Doors this week', mine.doors, prev?.doors), t('Inspections set', mine.inspectionsSet, prev?.inspectionsSet)]
    if (kind === 'ops') return [t('Sales this week', mine.sales, prev?.sales)]
    return [t('Sits this week', mine.sits, prev?.sits), t('Sales this week', mine.sales, prev?.sales), t('Inspections set', mine.inspectionsSet, prev?.inspectionsSet), t('Appointments', mine.calendar, prev?.calendar)]
  })().catch((e) => { console.error('today: tiles failed', e); return [] })
  const [strip, tiles, home] = await Promise.all([stripPromise, tilesPromise, homePromise])
  // A crew lead's or field tech's "My day" (stops + the time clock), from the same loaders as the dashboard card; nothing for anyone else.
  const myDay = applyDashboardWords(myDayCards, orgProfile.terms)
  const myDayHasClock = myDay.some((c) => c.kind === 'list' && c.key === 'my-day' && c.clock === true)
  // The hero: the company's day and a greeting, then a one-line summary built from the numbers already on this page.
  const hello = todayGreeting(new Date(), timeZone, (profile as { full_name?: string | null }).full_name ?? null)
  const tileValue = (key: string) => { const x = tiles.find((y) => y.key === key); return typeof x?.value === 'number' ? x.value : null }
  const jobsToday = tileValue('jobs-today')
  const notAssigned = tileValue('office-not-assigned')
  const onJob = team ? team.people.filter((p) => p.status.tier === 'on_job' || p.status.tier === 'on_break').length : null
  // The one "Needs you" list: the same loads as above, one sentence and one button per record.
  // A failed caps read links nothing that needs a permission.
  const caps = kind === 'owner' || kind === 'ops' ? await loadFixCaps(admin, authUser.id, profile as never).catch(() => ({ edit: false, billing: false })) : { edit: false, billing: false }
  const jobIds = [...(needsYou?.jobs.map((j) => j.jobId) ?? []), ...queues.flatMap((q) => q.items.flatMap((i) => (i.jobId ? [i.jobId] : i.href.startsWith('/ops/jobs/') ? [i.href.slice('/ops/jobs/'.length)] : [])))]
  const needs = buildNeedsYouList({ queues, health: needsYou, names: await loadJobNames(admin, profile.org_id, jobIds), strip, caps, canFixPayPlans: isOwnerProfile(profile) })
  const needsCount = needs.total
  const summary = [
    jobsToday !== null ? `${jobsToday} ${jobsToday === 1 ? orgProfile.terms.job.toLowerCase() : orgProfile.terms.jobs.toLowerCase()} today` : null,
    notAssigned ? `${notAssigned} not assigned` : null,
    onJob ? `${onJob} on a job` : null,
    needsCount ? `${needsCount} ${needsCount === 1 ? 'thing needs' : 'things need'} you` : null,
  ].filter(Boolean).join(' · ')
  // Shortcut counts come from the lists already loaded above.
  const counted = (id: string, text: string): ShortcutCount | undefined => { const q = queues.find((x) => x.id === id); return q ? { count: q.count, text } : undefined }
  const unpaid = todayQueues.unpaidInvoices
  const shortcuts = home ? shortcutsFor(kind, home.items, {
    schedule: jobsToday !== null ? { count: jobsToday, text: `${jobsToday === 1 ? orgProfile.terms.job : orgProfile.terms.jobs} today`.toLowerCase() } : counted('todays-visits', 'visits today'),
    jobs: counted('jobs-to-schedule', 'to schedule') ?? counted('unscheduled-jobs', 'need a date'),
    quotes: counted('unsigned-proposals', kind === 'owner' ? 'waiting over a week' : 'waiting to be signed'),
    invoices: unpaid && !unpaid.empty.includes('couldn’t load') ? { count: unpaid.count, text: 'unpaid' } : undefined,
    pipeline: counted('leads-waiting', 'waiting for a call'),
    appointments: counted('today-appointments', 'today'),
  }) : []
  const actions = canvassOn || orgProfile.features.reminders || ledCrews > 0 ? (
    <>
      {ledCrews > 0 ? <Button asChild variant="secondary"><Link href="/my-day">My day</Link></Button> : null}
      {/* Print the task list (reminders) — the print page has its own whose / when filter. */}
      {/* New task lives in Quick create (components/home/QuickCreate.tsx). */}
      {orgProfile.features.reminders ? <Button asChild variant="secondary"><Link prefetch={false} href={`/reminders/print?who=${canSeeAllReminders(profile) ? 'all' : 'mine'}`}>Print tasks</Link></Button> : null}
      {canvassOn ? <Button asChild><Link href="/canvass">Open Canvass</Link></Button> : null}
    </>
  ) : undefined

  // The greeting band's mark: the company's own logo (the same row read above), none when it has not uploaded one.
  const orgRow = await orgRowPromise
  const logoHref = orgRow ? orgLogoHref(profile.org_id, { logo_url: orgRow.logo_url ?? null, settings: orgRow.settings as never }) : null

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-4 sm:px-6">
        <TodayTop eyebrow={hello.dateLabel} greeting={hello.greeting} summary={summary} actions={actions} actionsBelowOnPhone={!!kpis} tiles={kpis ? tiles.filter((x) => !kpis.onDashboard.includes(x.key ?? '')) : tiles} tilesFolded={!!kpis} tilesLabel={kpis ? 'Your numbers' : 'This week'} needs={needs} needsEmpty={kind === 'owner' ? <EmptyState title="All clear" body={orgProfile.today.allClear ?? "No exceptions: every appointment has an outcome, every sold job has a date, nothing is stuck."} /> : undefined} team={team?.people ?? null} crews={crews} performance={kpis?.performance ?? null} pulse={kpis?.pulse ?? null} quickCreate={home?.quickCreate ?? { leadHref: null, quote: null, visitLabel: null, task: orgProfile.features.reminders === true }} shortcuts={shortcuts} logoHref={logoHref} setup={finishSetup ? <FinishSetupCard items={finishSetup} /> : null} />
        {/* The day clock: only for someone on a time-tracked crew (or leading one) and only when the company uses the clock. */}
        {orgProfile.features.timeTracking && !myDayHasClock ? <MyDayClock /> : null}
        {myDay.length > 0 ? <CardGrid cards={myDay} /> : null}
        <WaitingOnYou items={waiting} />
        <WaitingForSignatureCard items={signatures.items} total={signatures.total} mayOpenForms={signatures.mayOpenForms} maySend={signatures.maySend} />
      </main>
    </div>
  )
}
