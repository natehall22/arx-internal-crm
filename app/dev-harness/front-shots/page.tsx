'use client'

/**
 * The product pictures on the sales page (public/brand/screens) are photographs of this page: the REAL Today, My day and job
 * Financials components fed the sales page's sample data. `node scripts/front-shots.mjs` retakes them. Dev harness only (404 live).
 */
import * as React from 'react'
import CrewDayList, { type CrewDayVisit } from '@/app/crew/day/[token]/CrewDayList'
import JobDetailClient from '@/app/ops/jobs/[id]/JobDetailClient'
import { TodayTop } from '@/components/today/TodayTop'
import { TodaysCrews } from '@/components/today/TodaysCrews'
import { PageShell } from '@/components/ui/page-shell'
import { TRADES, type TradeId } from '@/components/landing/front/copy'
import { HARNESS_JOB_0037 } from '@/e2e/fixtures'
import { lookStyle } from '@/lib/company-look'
import type { CrewProjectStop } from '@/lib/crew-day-projects'
import type { ClockState } from '@/lib/time-tracking-db'
import { buildNeedsYouList, buildNeedsYouStrip } from '@/lib/needs-you-strip'
import type { Queue, QueueItem } from '@/lib/today'
import type { TodayCrewRow } from '@/lib/today-crews-view'

const TODAY = '2027-03-11'
/** What a new company looks like before it picks anything (lib/company-look.ts). */
const LOOK = lookStyle({ preset: 'pearl_sage' })

const DAY: Record<TradeId, { quoteTo: [string, string]; late: [string, string][]; rows: [string, string, string, TodayCrewRow['pill']][] }> = {
  lawn: { quoteTo: ['Lopez', 'Sent 4 days ago'], late: [['Ortiz', '$1,150.00 owed · 12 days overdue']], rows: [['8:00 AM', '14 Larkspur Court', 'Crew B', 'done'], ['9:00 AM', 'Dunn', 'Crew A', 'on_site'], ['9:15 AM', '9 Fern Street', 'Crew B', 'on_site'], ['10:30 AM', '22 Cole Avenue', 'Crew B', 'scheduled'], ['1:00 PM', '5 Birch Lane', 'Crew B', 'scheduled'], ['1:00 PM', 'Vega', 'Crew C', 'scheduled']] },
  cleaning: { quoteTo: ['Lopez', 'Sent 4 days ago'], late: [['Ortiz', '$385.00 owed · 12 days overdue']], rows: [['8:00 AM', 'Dunn', 'Crew A', 'on_site'], ['9:00 AM', '15 Orchard Street', 'Crew B', 'on_site'], ['11:00 AM', '92 Harbor Court', 'Crew B', 'scheduled'], ['1:00 PM', 'Vega', 'Crew C', 'scheduled']] },
  service: { quoteTo: ['Walsh', 'Sent 4 days ago'], late: [['Ortiz', '$890.00 owed · 12 days overdue']], rows: [['8:00 AM', '31 Juniper Street', 'Tech B', 'on_site'], ['10:00 AM', 'Dunn', 'Tech A', 'scheduled'], ['1:00 PM', 'Vega', 'Tech C', 'scheduled'], ['3:00 PM', 'Hunt', 'Tech B', 'scheduled']] },
  builder: { quoteTo: ['Walsh', 'Sent 4 days ago'], late: [['Ortiz', '$18,400.00 owed · 12 days overdue']], rows: [['7:00 AM', 'Lot 12, Orchard Run', 'Framing partner', 'on_site'], ['8:00 AM', 'Lot 8, Orchard Run', 'Finishes partner', 'on_site'], ['1:00 PM', 'Lot 11, Orchard Run', 'Finishes partner', 'scheduled']] },
  roofing: { quoteTo: ['Reed', 'Sent 4 days ago'], late: [['Ortiz', '$2,150.00 owed · 12 days overdue']], rows: [['7:00 AM', '63 Mill Pond Road', 'Crew A', 'on_site'], ['8:00 AM', 'Vega', 'Crew B', 'on_site'], ['1:00 PM', 'Kim', 'Crew C', 'scheduled']] },
}

function Office({ id }: { id: TradeId }) {
  const t = TRADES.find((x) => x.id === id)!
  const d = DAY[id]
  const row = (rid: string, title: string, detail: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id: rid, title, detail, href: '#', ref: '', note: detail, ...extra })
  const queue = (qid: string, title: string, items: QueueItem[]): Queue => ({ id: qid, title, count: items.length, empty: '', items })
  const needs = buildNeedsYouList({
    queues: [
      queue('unpaid-invoices', 'Unpaid invoices', d.late.map(([who, detail], i) => row(`i${i}`, who, detail, { overdue: true }))),
      queue('jobs-to-schedule', 'Jobs to schedule', [row('j1', t.customer, `${t.booking ?? t.work} · ${t.signed} ${t.agreed}`, { href: '/ops/jobs/j1' })]),
      queue('unsigned-proposals', 'Quotes', [row('q1', d.quoteTo[0], d.quoteTo[1])]),
    ],
    health: null,
    names: new Map([['j1', t.customer]]),
    strip: buildNeedsYouStrip({}),
    caps: { edit: true, billing: true },
    now: new Date(`${TODAY}T14:00:00Z`),
  })
  const rows: TodayCrewRow[] = d.rows.map(([time, where, crew, pill], i) => ({ id: String(i), time, where, crew, pill, href: '#' }))
  return (
    <PageShell>
      <TodayTop
        eyebrow="Thursday, Mar 11"
        greeting="Good morning, Jordan."
        quickCreate={{ leadHref: '#', quote: { href: '#', label: `New ${t.quote.toLowerCase()}` }, visitLabel: null, task: true }}
        needs={needs}
        schedule={<TodaysCrews rows={rows} total={rows.length} link={{ label: 'Open schedule', href: '#' }} />}
      />
    </PageShell>
  )
}

const visit = (n: number, planName: string, address: string, status: string, extra: Partial<CrewDayVisit> = {}): CrewDayVisit => ({
  id: `v${n}`, planName, address, lat: null, lng: null, accessNotes: null, status, skipReason: null, photoCount: status === 'completed' ? 2 : 0, routePosition: n, resultOptions: [], officeNotes: null, checklist: [], money: null, ...extra,
})
const stop = (jobNumber: string, tradeLabel: string, address: string, lot: string | null): CrewProjectStop => ({
  id: `wo${jobNumber}`, jobId: `job${jobNumber}`, jobNumber, tradeLabel, address, lat: null, lng: null, status: 'scheduled', photoLinkPath: '#', dayNumber: null, dayCount: null, lot, scheduledDate: TODAY, before: [],
})

const CREW: Record<TradeId, { crew: string; company: string; started: string; visits: CrewDayVisit[]; projects?: CrewProjectStop[] }> = {
  lawn: { crew: 'Crew B', company: 'Sample Lawn', started: `${TODAY}T14:15:00Z`, visits: [visit(1, 'Weekly mowing', '14 Larkspur Court', 'completed'), visit(2, 'Weekly mowing', '9 Fern Street', 'scheduled', { arrive: '9:15 AM – 10:00 AM', accessNotes: 'Gate on the left side.' }), visit(3, 'Bed cleanup', '22 Cole Avenue', 'scheduled'), visit(4, 'Weekly mowing', '5 Birch Lane', 'scheduled')] },
  cleaning: { crew: 'Crew B', company: 'Sample Wash', started: `${TODAY}T14:00:00Z`, visits: [visit(1, 'Window cleaning', '15 Orchard Street', 'scheduled', { arrive: '9:00 AM – 10:00 AM', accessNotes: 'Side door is open.' }), visit(2, 'House wash', '92 Harbor Court', 'scheduled')] },
  service: { crew: 'Tech B', company: 'Sample Air', started: `${TODAY}T13:00:00Z`, visits: [visit(1, 'Water heater leak', '31 Juniper Street', 'scheduled', { arrive: '8:00 AM – 10:00 AM', emergency: true, accessNotes: 'The water heater is in the garage.' }), visit(2, 'Drain cleaning', '7 Hunt Road', 'scheduled', { arrive: '3:00 PM – 5:00 PM' })] },
  builder: { crew: 'Finishes partner', company: 'Sample Homes', started: `${TODAY}T13:00:00Z`, visits: [], projects: [stop('26-0018', 'Paint', '8 Orchard Run', 'Lot 8 · Orchard Run'), stop('26-0022', 'Insulation', '11 Orchard Run', 'Lot 11 · Orchard Run')] },
  roofing: { crew: 'Crew A', company: 'Sample Roof', started: `${TODAY}T12:00:00Z`, visits: [], projects: [stop('27-0029', 'Roofing', '63 Mill Pond Road', null)] },
}

function Crew({ id }: { id: TradeId }) {
  const c = CREW[id]
  // the office screen says On site: the job clock is running on that stop, as it is once the crew taps Start job
  const at = c.visits.find((v) => v.status === 'scheduled')?.id ?? c.projects![0].id
  const clock: ClockState = {
    ready: true, equipment: [], equipmentChoices: [], finishQuestions: [], captureLocation: false, timeZone: 'America/New_York',
    people: [{ userId: 'lead', name: 'Sam', isLead: true, open: { entryId: 'e1', workOrderId: at, jobId: null, startedAt: c.started }, onBreak: false, travelling: false, shift: { entryId: 's1', startedAt: `${TODAY}T12:00:00Z` } }] as ClockState['people'],
  }
  return <CrewDayList token="harness-token-harness-token-harness-s" crewName={c.crew} companyName={c.company} today={TODAY} visits={c.visits} lookVars={LOOK} projects={c.projects} clock={clock} />
}

function Owner({ id }: { id: TradeId }) {
  const t = TRADES.find((x) => x.id === id)!
  const job = { ...HARNESS_JOB_0037, sale_amount: t.price, payment_method: 'cash', roof_work: false }
  return (
    <JobDetailClient
      initialJob={job as never}
      initialTab="money"
      paymentMethod="cash"
      userRole="admin"
      canViewReportFinancials
      canViewProfitability
      canEditJobs={false}
      canDeleteProductionJob={false}
      canCancelJob={false}
      canViewJobBilling={false}
      canEditPayrollAttribution={false}
      canEditFinancialSource={false}
      isSuperAdmin={false}
      financialSourceProposalOptions={[]}
      changeOrdersSection={null}
    />
  )
}

export default function FrontShots({ searchParams }: { searchParams: { s?: string; t?: string } }) {
  const id = TRADES.find((x) => x.id === searchParams.t)?.id ?? 'lawn'
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    // the root layout does this for a signed-in company
    const html = document.documentElement
    Object.entries(LOOK).forEach(([k, v]) => html.style.setProperty(k, v))
    html.setAttribute('data-look', 'themed')
    html.setAttribute('data-look-shape', 'soft')
    setReady(true)
  }, [])
  if (!ready) return null
  if (searchParams.s === 'crew') return <Crew id={id} />
  if (searchParams.s === 'owner') return <Owner id={id} />
  return <Office id={id} />
}
