import { nameWithServices } from '@/lib/service-packages'
import type { Metadata } from 'next'
import { cache } from 'react'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { getDocumentBrand } from '@/lib/org-brand'
import { activeCrewDay } from '@/lib/service-plans-access'
import { MY_DAY_TOKEN_PREFIX, SERVICE_STEP, ymdInZone } from '@/lib/service-plans'
import { loadVisits } from '@/lib/service-plans-db'
import { loadCrewMoney } from '@/lib/visit-collections-db'
import type { CrewMoney } from '@/lib/visit-collections'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadClockState } from '@/lib/time-tracking-db'
import { createServiceClient } from '@/lib/supabase/service'
import { readCustomerMessageSettings } from '@/lib/customer-messages'
import { loadScoreboard } from '@/lib/crew-incentives-db'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { crewAccessClosedMany } from '@/lib/crew-link'
import { loadCrewLotPallets } from '@/lib/lot-pallets-db'
import { loadCrewAddItemsOn, loadCrewLotItems } from '@/lib/lot-work-db'
import { loadAfterPhotoRules, loadAfterPhotoTags } from '@/lib/after-photos-db'
import { loadCrewDayNote, loadDayMachineIds } from '@/lib/truck-sheet-db'
import { loadCrewFleet } from '@/lib/equipment-logs-db'
import { loadOrgLookStyle } from '@/lib/company-look-server'
import { buildJobRunSheet, toCrewRunSheet, type CrewRunSheet } from '@/lib/job-run-sheet'
import { loadCrewDayLoad, loadCrewLotScope, loadCrewStopClock, loadRememberedCrew } from '@/lib/crew-flow-db'
import { quantityText } from '@/lib/truck-sheet'
import { loadJobChecklists } from '@/lib/job-checklist-db'
import type { ChecklistRow } from '@/lib/job-checklist'
import { tomorrowLine } from '@/lib/crew-tomorrow'
import { addDaysYmd } from '@/lib/service-plans'
import { visitWindowLabel } from '@/lib/visit-window'
import { loadCurrentCrewDrawings, type CrewDrawing } from '@/lib/files/drawings'
import CrewDayList from './CrewDayList'

export const dynamic = 'force-dynamic'

/** My day (`me.<crew>`): the signed-in person, so the phone keeps their taps and saved page apart from another lead's. Null on a texted link. */
async function myDayViewerId(token: string): Promise<string | null> {
  if (!token.startsWith(MY_DAY_TOKEN_PREFIX)) return null
  const { getAuthContext } = await import('@/lib/auth')
  return (await getAuthContext().catch(() => null))?.profile.id ?? null
}

const loadCrewDay = cache(async (token: string) => {
  const admin = createServiceClient()
  const crew = await activeCrewDay(admin, token)
  const brand = await getDocumentBrand(admin, crew?.orgId ?? null)
  return { admin, crew, brand }
})

export async function generateMetadata({ params }: { params: { token: string } }): Promise<Metadata> {
  const { brand } = await loadCrewDay(params.token)
  return { title: `Today’s visits — ${brand.casualName}`, robots: { index: false, follow: false }, referrer: 'no-referrer' }
}

/**
 * A crew's phone list of today's service visits (no login; the link IS the key — lib/service-plans-db.ts
 * resolveCrewDay). In stop order, with the address, a directions link and the gate / access notes; mark each done
 * (with photos) or skipped with a reason. Only this crew's visits, only today (yesterday's can still be closed).
 */
export default async function CrewDayPage({ params }: { params: { token: string } }) {
  const { admin, crew, brand } = await loadCrewDay(params.token)
  if (!crew) {
    return (
      <main className="min-h-screen bg-[#f7f6f2] px-4 py-10">
        <div className="mx-auto max-w-md rounded-xl border border-[#e5e3dc] bg-white p-6 text-center">
          <h1 className="text-xl font-bold text-[#2c2c2a]">This link isn’t active</h1>
          <p className="mt-2 text-base text-[#2c2c2a]">{`Ask ${brand.shortName} for a new link.`}</p>
        </div>
      </main>
    )
  }
  const timeZone = await loadOrgTimeZone(admin, crew.orgId)
  const today = ymdInZone(new Date(), timeZone)
  const visits = (await loadVisits(admin, crew.orgId, { from: today, to: today, subId: crew.subId, accessNotes: true })).filter((v) => v.status !== 'cancelled')
  // What each customer still owes (one number; never a price line). A failed read just shows no money, never breaks the list.
  const money = await loadCrewMoney(admin, crew.orgId, visits.filter((v) => v.status !== 'skipped').map((v) => ({ id: v.id, customerId: v.customerId }))).catch((e) => {
    console.error('[crew-day] money load failed', e)
    return {} as Record<string, CrewMoney>
  })
  // The crew's time clock: only for a company using it and a crew that clocks in (subs never see a clock).
  const clock = (await isOrgFeatureOn(crew.orgId, 'timeTracking'))
    ? await loadClockState(admin, { via: 'crew_link', orgId: crew.orgId, subId: crew.subId }).catch((e) => {
        console.error('[crew-day] clock load failed', e)
        return null
      })
    : null
  // Project work (a grading job, an install, a builder's lot) on the same page as the visits — for crews that clock in AND subs (the crew day
  // flow, 2026-12-19: subs get the same page without the payroll clock). Photos and notes are the trade's own crew link; a failed read
  // just leaves the visits as they were.
  const hasClock = !!clock && clock.people.length > 0
  // A finished stop (lib/crew-link.ts crewAccessClosed) arrives name-only from the loader and shows as done; nothing of its job is loaded below.
  const projects = (
    await loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, today, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }).catch((e) => {
      console.error('[crew-day] project stops failed', e)
      return []
    })
  ).map((p) => (p.finished ? { ...p, status: 'completed' } : p))
  const openJobIds = Array.from(new Set(projects.filter((p) => !p.finished).map((p) => p.jobId)))
  // Finished visits (done, past the company's grace hours): name and money only — no address, map point, codes, notes, photos or checklist.
  const visitClosed = await crewAccessClosedMany(admin, crew.orgId, visits.map((v) => ({ status: v.status, completedAt: v.completedAt })))
  const finishedVisitIds = new Set(visits.filter((v, i) => v.status === 'completed' && visitClosed[i]).map((v) => v.id))
  const visitFinished = (v: { id: string }) => finishedVisitIds.has(v.id)
  // Start day ticks the crew's last working day (leads always); stops worked today count as out of the way (lib/crew-flow.ts).
  const [rememberedCrew, stopClock] = hasClock
    ? await Promise.all([
        loadRememberedCrew(admin, { orgId: crew.orgId, subId: crew.subId }, today, timeZone).catch(() => [] as string[]),
        loadCrewStopClock(admin, { orgId: crew.orgId, subId: crew.subId }, today, timeZone).catch(() => ({ running: new Set<string>(), worked: new Set<string>() })),
      ])
    : [[] as string[], { running: new Set<string>(), worked: new Set<string>() }]
  const palletsLoaded = projects.length > 0 ? await loadCrewDayLoad(admin, { orgId: crew.orgId, subId: crew.subId }, today) : { ready: false, palletsLoaded: null }
  // Pallets used on a lot stop (a count only, never a price). A failed read or a missing migration just hides the field.
  const pallets = projects.length > 0 ? await loadCrewLotPallets(admin, crew.orgId, projects.map((p) => p.jobId)) : {}
  // "Add item" on a lot stop (the company's "Crew leads can add items in the field"): names and units from the lot's list, never a price.
  // Subs don't add lot items (open owner decision): only our own clocking crews get "+ Add item".
  const lotItems = openJobIds.length > 0 && hasClock && (await loadCrewAddItemsOn(admin, crew.orgId)) ? await loadCrewLotItems(admin, crew.orgId, { subId: crew.subId, today }, openJobIds).catch(() => ({})) : {}
  // "Required after photos": for each OPEN lot stop / service visit the company requires them on, which of the four tagged photos are already in
  // (photos already uploaded count). A key = the item is gated. The routes enforce it again; a failed read shows empty slots until Done answers.
  const afterRules = await loadAfterPhotoRules(admin, crew.orgId)
  const gatedIds = [
    ...(afterRules.lot ? projects.filter((p) => p.lot && p.status !== 'completed').map((p) => p.id) : []),
    ...(afterRules.visits ? visits.filter((v) => v.status === 'scheduled' && v.step === SERVICE_STEP).map((v) => v.id) : []),
  ]
  const afterTags: Record<string, string[]> = {}
  if (gatedIds.length > 0) {
    try {
      const have = await loadAfterPhotoTags(admin, crew.orgId, gatedIds)
      for (const id of gatedIds) afterTags[id] = have[id] ?? []
    } catch (e) {
      console.error('[crew-day] after photos failed', e)
      // Unknown which angles are in: show the checklist anyway (nothing is lost) and let the first Done tap say what the server has.
      for (const id of gatedIds) afterTags[id] = []
    }
  }
  // "On my way" button: only when the company sends that email (Settings → Customer messages).
  const onTheWay =
    (await isOrgFeatureOn(crew.orgId, 'customerMessages')) &&
    readCustomerMessageSettings(((await admin.from('orgs').select('cm:settings->customerMessages').eq('id', crew.orgId).maybeSingle()).data as { cm?: unknown } | null)?.cm).onTheWay
  // Crew incentives: this crew's own bonuses (null unless a lawn_landscape company turned them on).
  const scoreboard = await loadScoreboard(admin, crew.orgId, { subId: crew.subId }).catch((e) => {
    console.error('[crew-day] scoreboard failed', e)
    return null
  })
  // The office's note for THIS crew and today (read by the link's own crew id, never a request value).
  const officeNote = (await loadCrewDayNote(admin, crew.orgId, crew.subId, today))?.note ?? null
  const lookVars = await loadOrgLookStyle(admin, crew.orgId)
  // Fleet "Before you roll" (company switch `equipment`): this crew's rig and machines against the machines today's open stops need.
  // Never money; a failed read (or the database update not applied) shows no card.
  const fleet = (await isOrgFeatureOn(crew.orgId, 'equipment'))
    ? await (async () => {
        const open = visits.filter((v) => v.status === 'scheduled')
        const needed = await loadDayMachineIds(admin, crew.orgId, open.map((v) => ({ id: v.id, planId: v.planId, step: v.step })), projects.filter((p) => p.status !== 'completed').map((p) => p.id))
        return loadCrewFleet(admin, { orgId: crew.orgId, subId: crew.subId, crewName: crew.crewName }, needed)
      })().catch((e) => {
        console.error('[crew-day] fleet failed', e)
        return null
      })
    : null
  // Each project job's checklist (items, who ticked, sign-offs; never a price). Null = the database update is not in: no checklist anywhere.
  // A failed read shows none (the Done route still checks the lock on the server).
  const checklists: Record<string, ChecklistRow[]> =
    openJobIds.length > 0
      ? ((await loadJobChecklists(admin, crew.orgId, openJobIds).catch((e) => {
          console.error('[crew-day] checklists failed', e)
          return null
        })) ?? {})
      : {}
  // The office's run sheet for each of THIS crew's project stops, today's only, one build per job, at most 12 (job ids come from the crew's own stops, scoped to the link's company).
  // A builder's lot has no quote: its live lot work lines are its crew scope (names and counts, never prices), so the Scope box and the
  // Load list show what the crew lays.
  const lotScope = await loadCrewLotScope(admin, crew.orgId, projects.filter((p) => p.lot && !p.finished).map((p) => ({ jobId: p.jobId, trade: p.trade ?? null })))
  const runSheets: Record<string, CrewRunSheet> = {}
  await Promise.all(
    openJobIds.slice(0, 12).map(async (jobId) => {
      try {
        const sheet = await buildJobRunSheet(admin, crew.orgId, jobId)
        const crewSheet = sheet ? toCrewRunSheet(sheet) : null
        if (crewSheet) runSheets[jobId] = crewSheet
      } catch (e) {
        console.error('[crew-day] run sheet failed', e)
      }
      const lot = lotScope[jobId]
      if (lot?.length && !(runSheets[jobId]?.scope.length)) {
        const scope = lot.map((l) => ({ name: l.name, count: quantityText({ quantity: l.qty ?? 0, unit: l.unit ?? '' }), qty: l.qty, unit: l.unit ?? null }))
        runSheets[jobId] = { ...(runSheets[jobId]?.gutters ? { gutters: runSheets[jobId].gutters } : {}), headsUp: runSheets[jobId]?.headsUp ?? [], scopeText: runSheets[jobId]?.scopeText ?? null, scope }
      }
    }),
  )
  // Drawings: the current Drawings and Permit set of each OPEN project stop's job (titles + revision dates, never a price or a note).
  // Job ids come from the crew's own stops; a finished stop (`finished`: done past the company's grace) gets none. A failed read shows none.
  const drawingJobIds = Array.from(new Set(projects.filter((p) => !p.finished).map((p) => p.jobId)))
  const drawings: Record<string, CrewDrawing[]> =
    drawingJobIds.length > 0
      ? await loadCurrentCrewDrawings(admin, crew.orgId, drawingJobIds).catch((e) => {
          console.error('[crew-day] drawings failed', e)
          return {}
        })
      : {}
  // "Tomorrow: 4 stops, first Pafford · Lot 16": one collapsed line from the same two readers as today. A failed read shows no line.
  const tomorrowDay = addDaysYmd(today, 1)
  const tomorrow = await Promise.all([
    loadVisits(admin, crew.orgId, { from: tomorrowDay, to: tomorrowDay, subId: crew.subId, accessNotes: false }),
    loadCrewProjectStops(admin, { orgId: crew.orgId, subId: crew.subId }, tomorrowDay, { propertyTools: await isOrgFeatureOn(crew.orgId, 'projectTools') }),
  ])
    .then(([tv, tp]) => tomorrowLine(tv.filter((v) => v.status === 'scheduled').map((v) => ({ where: v.address, order: v.routePosition })), tp.filter((p) => !p.finished && p.status !== 'completed' && p.status !== 'cancelled').map((p) => ({ where: p.lot ?? p.address, order: p.position ?? null }))))
    .catch((e) => {
      console.error('[crew-day] tomorrow failed', e)
      return null
    })
  return (
    <CrewDayList
      tomorrow={tomorrow}
      renderedAt={new Date().toISOString()}
      timeZone={timeZone}
      viewerId={await myDayViewerId(params.token)}
      runSheets={runSheets}
      checklists={checklists}
      drawings={drawings}
      rememberedCrew={rememberedCrew}
      workedToday={Array.from(stopClock.worked)}
      palletsLoaded={{ ready: palletsLoaded.ready, value: palletsLoaded.palletsLoaded }}
      lookVars={Object.keys(lookVars).length > 0 ? lookVars : null}
      officeNote={officeNote}
      fleet={fleet}
      scoreboard={scoreboard}
      token={params.token}
      onTheWay={onTheWay}
      crewName={crew.crewName}
      companyName={brand.casualName}
      today={today}
      projects={projects}
      pallets={pallets}
      lotItems={lotItems}
      afterTags={afterTags}
      clock={clock && clock.people.length > 0 ? clock : null}
      visits={visits.map((v) => (visitFinished(v) ? {
        id: v.id,
        scheduledDate: v.scheduledDate,
        planName: v.step !== SERVICE_STEP && v.stepLabel ? `${v.stepLabel} — ${v.planName}` : nameWithServices(v.planName, v.services),
        resultOptions: v.resultOptions,
        address: null,
        lat: null,
        lng: null,
        accessNotes: null,
        status: v.status,
        skipReason: v.skipReason,
        photoCount: 0,
        routePosition: v.routePosition,
        officeNotes: null,
        checklist: [],
        // What the customer still owes stays: collecting after Done is the crew's own step (no address or name with it).
        money: money[v.id] ?? null,
        rolls: v.rolls,
      } : {
        id: v.id,
        scheduledDate: v.scheduledDate,
        planName: v.step !== SERVICE_STEP && v.stepLabel ? `${v.stepLabel} — ${v.planName}` : nameWithServices(v.planName, v.services),
        resultOptions: v.resultOptions,
        address: v.address,
        lat: v.lat,
        lng: v.lng,
        // Gate codes only for visits still to do: a finished stop has no reason to keep showing them.
        accessNotes: v.status === 'scheduled' ? v.accessNotes : null,
        status: v.status,
        skipReason: v.skipReason,
        photoCount: v.photoCount,
        routePosition: v.routePosition,
        officeNotes: v.status === 'scheduled' ? v.officeNotes : null,
        checklist: v.checklist,
        money: money[v.id] ?? null,
        rolls: v.rolls,
        // The office's arrival window (company clock, as people say it) and the Emergency flag; none = any time, as before.
        ...(visitWindowLabel(v) ? { arrive: visitWindowLabel(v) } : {}),
        ...(v.emergency ? { emergency: true } : {}),
      }))}
    />
  )
}
