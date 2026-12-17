export const dynamic = 'force-dynamic'

import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import Nav from '@/components/Nav'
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
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { loadMyDayCards } from '@/lib/dashboard-cards-server'
import { applyDashboardWords, type CardData } from '@/lib/dashboard-cards'
import { categoryScopeOf } from '@/lib/category-scope'
import { todayKindFor, type TodayKind } from '@/lib/today'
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
  const perms = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  const customRole = (profile as { custom_role_id?: string | null }).custom_role_id
    ? (await admin.from('custom_roles').select('name, display_name').eq('id', (profile as { custom_role_id: string }).custom_role_id).eq('org_id', profile.org_id).maybeSingle()).data
    : null
  const kind = todayKindFor({ role: profile.role, customRoleName: (customRole?.name as string | null) ?? null, customRoleDisplayName: (customRole?.display_name as string | null) ?? null, isSuperuser: isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile), canJobBoard: canAccessJobBoardFromPermissionNames(perms) })

  // The company's industry profile (lib/org-profile.ts): feature switches + which Today cards, in what order, with what titles.
  const orgProfile = await loadOrgProfile(admin, profile.org_id)
  // My day reads run alongside the rest of the page's reads (it bails with no reads for a company with neither service plans nor the time clock).
  const myDayPromise = loadMyDayCards(admin, profile, orgProfile.features).catch((e) => { console.error('today: my day failed', e); return [] as CardData[] })
  // Waiting for a signature: started now, so it runs alongside the rest of Today's reads (it never rejects; a failed read is an empty queue).
  const signaturesPromise = loadWaitingForSignature(admin, profile, perms)
  // Setters work in the field: on a phone, Today IS the canvass app (unless the company switched door knocking off).
  const canvassOn = kind === 'setter' && orgProfile.features.canvassing
  if (canvassOn && /iPhone|Android|Mobile/i.test(headers().get('user-agent') ?? '')) redirect('/canvass')

  // A new company's owner gets a "Finish setup" checklist until every step is done (never the original company; hides itself).
  // Started here and awaited with the rest of the page, so it runs in parallel with Today's own load.
  const finishSetupPromise = isSuperAdmin(profile) ? loadFinishSetup(admin, profile.org_id, { servicePlansOn: orgProfile.features.servicePlans }).catch((e) => { console.error('today: finish setup failed', e); return null }) : Promise.resolve(null)
  const { start, end } = getDateRangeForTimeFrame('week', DEFAULT_TIMEZONE)
  // A crew member (Field Tech) has no sales numbers: nothing is read for them.
  const rows = kind === 'crew' ? ({ doors: [], sets: [], sits: [], sales: [], calendar: [] } as unknown as Awaited<ReturnType<typeof fetchPeriodMetricRows>>) : await fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: start.toISOString(), endIso: end.toISOString() })
  // The ticker's "vs last week": the same loader over the same wall-clock window one week earlier (never a second definition). Crew has no numbers.
  const prevWeek = getPreviousEqualWeekRange(DEFAULT_TIMEZONE)
  const prevRows = kind === 'crew' || orgProfile.today.ownerTiles ? null : await fetchPeriodMetricRows(admin, { orgId: profile.org_id, startIso: prevWeek.start.toISOString(), endIso: prevWeek.end.toISOString() }).catch((e) => { console.error('today: last week failed', e); return null })
  const opts = { setterLane: kind === 'setter', contactDispositionIdSet: getContactDispositionIdSet(undefined) }
  const mine = summarizePeriodRows(rows, kind === 'owner' || kind === 'ops' ? null : new Set([profile.id]), opts)

  const prev = prevRows ? summarizePeriodRows(prevRows, kind === 'owner' || kind === 'ops' ? null : new Set([profile.id]), opts) : null
  const vs = 'vs last week'
  const { queues, needsYou, needsYouAudience, visitsOn, visitQueues, unpaidInvoices } = await loadTodayQueues(admin, profile, { kind, perms, orgProfile })
  // Service companies (industry profile `today.ownerTiles`): this week in their own terms, each number from an existing
  // loader — today's visit queue, the unpaid-invoices card, and the revenue report (money only for people who see financials).
  const profileTiles = kind !== 'setter' ? orgProfile.today.ownerTiles : undefined
  const billedWeek = profileTiles?.includes('billed-week') && hasFinancials(perms)
    ? await loadBilledLast7Days(admin, profile)
    : undefined
  const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const profileTileList = (profileTiles ?? []).flatMap<{ key: string; label: string; value: string | number }>((key) => {
    // No service plans = no visits to count (hide the tile); a failed visits load shows '—', never a false 0.
    if (key === 'visits-left-today') return visitsOn ? [{ key: 'visits-left', label: 'Visits left today', value: visitQueues.find((q) => q.id === 'todays-visits')?.count ?? '—' }] : []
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
  const finishSetup = await finishSetupPromise
  // A crew lead's or field tech's "My day" (stops + the time clock), from the same loaders as the dashboard card; nothing for anyone else.
  const myDay = applyDashboardWords(await myDayPromise, orgProfile.terms)
  const myDayHasClock = myDay.some((c) => c.kind === 'list' && c.key === 'my-day' && c.clock === true)
  const [signatures, waiting] = await Promise.all([
    signaturesPromise,
    resolveThreadViewer(admin, profile).then((viewer) => listWaiting(admin, viewer)).catch(() => []),
  ])

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-4 sm:px-6">
        <PageHeader
          title={TITLE[kind]}
          actions={canvassOn ? <Button asChild><Link href="/canvass">Open Canvass</Link></Button> : undefined}
        />
        {tiles.length > 0 ? <section aria-label="This week"><MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><StatTiles tiles={tiles} memoryPrefix="todaytile" /></MotionMemoryProvider></section> : null}
        {/* The day clock: only for someone on a time-tracked crew (or leading one) and only when the company uses the clock. */}
        {orgProfile.features.timeTracking && !myDayHasClock ? <MyDayClock /> : null}
        {finishSetup ? <FinishSetupCard items={finishSetup} /> : null}
        {myDay.length > 0 ? <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}><CardGrid cards={myDay} memoryPrefix="today" /></MotionMemoryProvider> : null}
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
