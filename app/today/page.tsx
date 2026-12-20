export const dynamic = 'force-dynamic'

import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
import RemindButton from '@/components/reminders/RemindButton'
import MyDayClock from '@/components/time/MyDayClock'
import WaitingOnYou from '@/components/threads/WaitingOnYou'
import WaitingForSignatureCard from '@/components/signing/WaitingForSignatureCard'
import { loadWaitingForSignature } from '@/lib/signing/waiting'
import NeedsYouList from '@/components/ops/NeedsYouList'
import { NeedsDoingList } from '@/components/today/NeedsDoingList'
import { StatTiles, type StatTile } from '@/components/ui/stat-tiles'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { getDateRangeForTimeFrame, getPreviousEqualWeekRange } from '@/lib/date-ranges'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { canAccessJobBoardFromPermissionNames, isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { loadBilledLast7Days } from '@/lib/billed-recent'
import { fetchPeriodMetricRows, getContactDispositionIdSet, summarizePeriodRows } from '@/lib/reporting/period-metrics'
import FinishSetupCard from '@/components/today/FinishSetupCard'
import { loadFinishSetup } from '@/lib/finish-setup'
import { isOwnerProfile, isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { listWaiting } from '@/lib/threads/waiting'
import CardGrid from '@/components/dashboard/CardGrid'
import { loadMyDayCards } from '@/lib/dashboard-cards-server'
import { applyDashboardWords, type CardData } from '@/lib/dashboard-cards'
import { categoryScopeOf } from '@/lib/category-scope'
import { opensMyDay, todayKindFor, type TodayKind } from '@/lib/today'
import { loadCrewSubIds } from '@/lib/time-tracking-db'
import { canSeeAllReminders } from '@/lib/reminders'
import { DEFAULT_TIMEZONE } from '@/lib/timezone'
import { loadOrgProfile } from '@/lib/org-profile'
import { loadTodayQueues, queuesToNeeds } from '@/lib/needs-doing'

const TITLE: Record<TodayKind, string> = {
  closer: 'Today',
  ops: 'Today',
  owner: 'Today',
  setter: 'Today',
  crew: 'Today',
}

export default async function TodayPage() {
  const { authUser, profile } = await requireAuth()
  const admin = createServiceClient()
  // Permissions, the custom role's name and the company's industry profile depend only on who is signed in: one wait for all three.
  const customRoleId = (profile as { custom_role_id?: string | null }).custom_role_id
  const [perms, customRole, orgProfile] = await Promise.all([
    resolveEffectivePermissionNames(admin, authUser.id, profile),
    customRoleId
      ? admin.from('custom_roles').select('name, display_name').eq('id', customRoleId).eq('org_id', profile.org_id).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    // The company's industry profile (lib/org-profile.ts): feature switches + which Today cards, in what order, with what titles.
    loadOrgProfile(admin, profile.org_id),
  ])
  const kind = todayKindFor({ role: profile.role, customRoleName: (customRole?.name as string | null) ?? null, customRoleDisplayName: (customRole?.display_name as string | null) ?? null, isSuperuser: isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile), canJobBoard: canAccessJobBoardFromPermissionNames(perms) })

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
  const { start, end } = getDateRangeForTimeFrame('week', DEFAULT_TIMEZONE)
  // A crew member (Field Tech) has no sales numbers: nothing is read for them.
  const rowsPromise = kind === 'crew' ? Promise.resolve({ doors: [], sets: [], sits: [], sales: [], calendar: [] } as unknown as Awaited<ReturnType<typeof fetchPeriodMetricRows>>) : fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: start.toISOString(), endIso: end.toISOString() })
  // The ticker's "vs last week": the same loader over the same wall-clock window one week earlier (never a second definition). Crew has no numbers.
  const prevWeek = getPreviousEqualWeekRange(DEFAULT_TIMEZONE)
  const prevRowsPromise = kind === 'crew' || orgProfile.today.ownerTiles ? Promise.resolve(null) : fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: prevWeek.start.toISOString(), endIso: prevWeek.end.toISOString() }).catch((e) => { console.error('today: last week failed', e); return null })
  // Service companies (industry profile `today.ownerTiles`): this week in their own terms, each number from an existing
  // loader — today's visit queue, the unpaid-invoices card, and the revenue report (money only for people who see financials).
  const profileTiles = kind !== 'setter' ? orgProfile.today.ownerTiles : undefined
  const billedWeekPromise = profileTiles?.includes('billed-week') && hasFinancials(perms)
    ? loadBilledLast7Days(admin, profile)
    : Promise.resolve(undefined)
  const waitingPromise = resolveThreadViewer(admin, profile).then((viewer) => listWaiting(admin, viewer)).catch(() => [])
  // Waiting for a signature (never rejects; a failed read is an empty queue).
  const signaturesPromise = loadWaitingForSignature(admin, profile, perms)
  const [rows, prevRows, todayQueues, billedWeek, finishSetup, myDayCards, waiting, signatures] = await Promise.all([
    rowsPromise,
    prevRowsPromise,
    loadTodayQueues(admin, profile, { kind, perms, orgProfile }),
    billedWeekPromise,
    finishSetupPromise,
    myDayPromise,
    waitingPromise,
    signaturesPromise,
  ])
  const opts = { setterLane: kind === 'setter', contactDispositionIdSet: getContactDispositionIdSet(undefined) }
  const mine = summarizePeriodRows(rows, kind === 'owner' || kind === 'ops' ? null : new Set([profile.id]), opts)

  const prev = prevRows ? summarizePeriodRows(prevRows, kind === 'owner' || kind === 'ops' ? null : new Set([profile.id]), opts) : null
  const vs = 'vs last week'
  const { queues, needsYou, needsYouAudience, visitsOn, visitQueues, unpaidInvoices } = todayQueues
  const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const profileTileList = (profileTiles ?? []).flatMap<{ key: string; label: string; value: string | number }>((key) => {
    // No service plans = no visits to count (hide the tile); a failed visits load shows '—', never a false 0.
    if (key === 'visits-left-today') return visitsOn ? [{ key: 'visits-left', label: `${orgProfile.terms.visits} left today`, value: visitQueues.find((q) => q.id === 'todays-visits')?.count ?? '—' }] : []
    if (key === 'unpaid-invoices') return unpaidInvoices ? [{ key: 'unpaid-invoices', label: 'Unpaid invoices', value: unpaidInvoices.empty.includes('couldn’t load') ? '—' : unpaidInvoices.count }] : []
    return billedWeek === undefined ? [] : [{ key: 'billed-7d', label: 'Billed, last 7 days', value: billedWeek === null ? '—' : usd(billedWeek) }]
  })
  const t = (label: string, cur: number, previous: number | undefined, href?: string): StatTile => ({ key: label.toLowerCase().replace(/\W+/g, '-'), label, value: cur, href, compare: { current: cur, previous, vs } })
  const tiles: StatTile[] =
    profileTiles
      ? profileTileList
      : kind === 'setter'
      ? [t('Doors this week', mine.doors, prev?.doors), t('Inspections set', mine.inspectionsSet, prev?.inspectionsSet)]
      : kind === 'ops'
        ? [t('Sales this week', mine.sales, prev?.sales)]
        : kind === 'crew'
        ? []
        : [
            t('Sits this week', mine.sits, prev?.sits),
            t('Sales this week', mine.sales, prev?.sales),
            t('Inspections set', mine.inspectionsSet, prev?.inspectionsSet),
            t('Appointments', mine.calendar, prev?.calendar),
          ]
  // A crew lead's or field tech's "My day" (stops + the time clock), from the same loaders as the dashboard card; nothing for anyone else.
  const myDay = applyDashboardWords(myDayCards, orgProfile.terms)
  const myDayHasClock = myDay.some((c) => c.kind === 'list' && c.key === 'my-day' && c.clock === true)

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-4 sm:px-6">
        <PageHeader
          title={TITLE[kind]}
          actions={canvassOn || orgProfile.features.reminders || ledCrews > 0 ? (
            <>
              {ledCrews > 0 ? <Button asChild variant="secondary"><Link href="/my-day">My day</Link></Button> : null}
              {/* Print the task list (reminders) — the print page has its own whose / when filter. */}
              {/* New task: one text box, defaults to me + today (components/reminders/RemindButton.tsx, no record = a plain task). */}
              {orgProfile.features.reminders ? <RemindButton refreshPage /> : null}
              {orgProfile.features.reminders ? <Button asChild variant="secondary"><Link href={`/reminders/print?who=${canSeeAllReminders(profile) ? 'all' : 'mine'}`}>Print tasks</Link></Button> : null}
              {canvassOn ? <Button asChild><Link href="/canvass">Open Canvass</Link></Button> : null}
            </>
          ) : undefined}
        />
        {tiles.length > 0 ? <section aria-label="This week"><StatTiles tiles={tiles} /></section> : null}
        {/* The day clock: only for someone on a time-tracked crew (or leading one) and only when the company uses the clock. */}
        {orgProfile.features.timeTracking && !myDayHasClock ? <MyDayClock /> : null}
        {finishSetup ? <FinishSetupCard items={finishSetup} /> : null}
        {myDay.length > 0 ? <CardGrid cards={myDay} /> : null}
        <WaitingOnYou items={waiting} />
        <WaitingForSignatureCard items={signatures.items} total={signatures.total} mayOpenForms={signatures.mayOpenForms} maySend={signatures.maySend} />
        {needsYou && needsYou.count > 0 ? <NeedsYouList report={needsYou} canFixPayPlans={isOwnerProfile(profile)} audience={needsYouAudience} /> : null}
        <NeedsDoingList
          needs={queuesToNeeds(queues)}
          empty={kind === 'owner' && (!needsYou || needsYou.count === 0) ? <EmptyState title="All clear" body={orgProfile.today.allClear ?? "No exceptions: every appointment has an outcome, every sold job has a date, nothing is stuck."} /> : undefined}
        />
      </main>
    </div>
  )
}
