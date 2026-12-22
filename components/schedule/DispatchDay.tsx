'use client'

/**
 * Jobs → Schedule → Day · crews ("Dispatch"): one day, one column per crew, planned vs free hours, plus "Not assigned".
 * Drag a card to another crew, or "Move to crew…" (the way on phones). Rows and writes are the schedule screens' own APIs; see
 * lib/dispatch.ts. No money on the cards.
 */
import * as React from 'react'
import Link from 'next/link'

import JobPanel from '@/components/ops/JobPanel'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { PageHeader } from '@/components/ui/page-header'
import { openInPanel, PanelFact, SidePanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import {
  assignOutcomeMessage,
  busyDatesInRange,
  canMoveTo,
  crewLoad,
  dispatchCards,
  dispatchColumns,
  moveRequest,
  UNASSIGNED,
  type DayVisitRow,
  type DispatchCard,
  type DispatchTone,
  type QueueTradeRow,
  type ScheduledTradeRow,
} from '@/lib/dispatch'
import { DEFAULT_CREW_DAY_HOURS } from '@/lib/crew-day'
import { formatDate, formatDateWeekday } from '@/lib/format'
import type { OpsBoardJob } from '@/lib/ops-board-types'
import { addDaysYmd } from '@/lib/service-plans'

type Data = {
  day: string
  crews: Array<{ id: string; name: string }>
  scheduled: ScheduledTradeRow[]
  queue: QueueTradeRow[]
  visits: DayVisitRow[]
  trades: Array<{ slug: string; label: string }>
  moreVisits: boolean
  /** The visits read failed: crews still show, with a notice. */
  visitsFailed: boolean
}

export type DispatchDayProps = {
  initialDay: string
  /** Today in the company's time zone, decided on the server. */
  today: string
  visitsOn: boolean
  /** `jobs:edit`, the schedule screen's own gate. The write routes check it again. */
  canEdit: boolean
  canViewCosts: boolean
  canViewBilling: boolean
  /** The company's "Crew day (hours)" (lib/crew-day.ts). */
  dayHours?: number
  /** Fleet is on and this person manages it: the column shows gear that is out of service and needed that day. */
  fleetOn?: boolean
}

const PILL: Record<DispatchTone, string> = {
  waiting: 'bg-amber-100 text-amber-900',
  scheduled: 'bg-blue-100 text-blue-900',
  on_site: 'bg-green-100 text-green-900',
  done: 'bg-gray-200 text-ink',
  skipped: 'bg-gray-200 text-ink',
}
/** The queue is every job waiting for a day; the column shows this many until asked for the rest. */
const QUEUE_SHOWN = 8

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error((body && body.error) || 'Couldn’t load the schedule')
  return body as T
}

async function loadDay(day: string, visitsOn: boolean): Promise<Data> {
  const [board, visits] = await Promise.all([
    getJson<{ subs: Array<{ id: string; company_name: string | null }>; scheduled: ScheduledTradeRow[]; unscheduled: QueueTradeRow[]; orgTrades: Data['trades'] }>(`/api/ops/install-schedule?start=${day}&end=${day}`),
    visitsOn
      ? getJson<{ visits: DayVisitRow[]; hasMore?: boolean; failed?: boolean }>(`/api/ops/visits?from=${day}&to=${day}`).catch(() => ({ visits: [] as DayVisitRow[], hasMore: false, failed: true }))
      : Promise.resolve({ visits: [] as DayVisitRow[], hasMore: false, failed: false }),
  ])
  return {
    day,
    crews: (board.subs ?? []).map((s) => ({ id: s.id, name: s.company_name ?? 'Crew' })),
    scheduled: board.scheduled ?? [],
    queue: board.unscheduled ?? [],
    visits: visits.visits ?? [],
    trades: board.orgTrades ?? [],
    moreVisits: Boolean(visits.hasMore),
    visitsFailed: 'failed' in visits && visits.failed === true,
  }
}

export default function DispatchDay({ initialDay, today, visitsOn, canEdit, canViewCosts, canViewBilling, dayHours = DEFAULT_CREW_DAY_HOURS, fleetOn = false }: DispatchDayProps) {
  const [day, setDay] = React.useState(initialDay)
  const [data, setData] = React.useState<Data | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [tick, setTick] = React.useState(0)
  /** Card key → the crew it is being moved to (shown there at once; dropped on failure = rollback). */
  const [pending, setPending] = React.useState<Record<string, string>>({})
  const inFlight = React.useRef(new Set<string>())
  const [picking, setPicking] = React.useState<string | null>(null)
  const [over, setOver] = React.useState<string | null>(null)
  const [allQueue, setAllQueue] = React.useState(false)
  // Fleet (read-only): a crew's assigned gear that is Out of service. Empty when Fleet is off or the person doesn't manage it.
  const [fleetDown, setFleetDown] = React.useState<Record<string, string[]>>({})
  React.useEffect(() => {
    if (!fleetOn) return
    void fetch(`/api/equipment/crew-status?day=${day}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { down?: Record<string, string[]> } | null) => setFleetDown(d?.down ?? {}))
      .catch(() => undefined)
  }, [day, fleetOn])
  const dragged = React.useRef<string | null>(null)
  /** Only the newest read is shown: an older one that answers late never puts a moved card back. */
  const reads = React.useRef(0)
  const read = React.useCallback(async () => {
    const mine = ++reads.current
    const d = await loadDay(day, visitsOn)
    if (mine === reads.current) setData(d)
  }, [day, visitsOn])
  const latestRead = React.useRef(read)
  latestRead.current = read
  const panel = useSidePanelUrl()

  React.useEffect(() => {
    let alive = true
    setError(null)
    read().catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [read, tick])

  const go = (next: string) => {
    setDay(next)
    setPicking(null)
    const q = new URLSearchParams(window.location.search)
    q.set('day', next)
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${q}`)
  }

  const shown = data && data.day === day ? data : null
  const cards = React.useMemo(() => {
    if (!shown) return []
    const label = (slug: string) => shown.trades.find((t) => t.slug === slug)?.label ?? slug
    return dispatchCards({ day, today, scheduled: shown.scheduled, queue: shown.queue, visits: shown.visits, tradeLabel: label, dayHours }).map((c) => {
      const to = pending[c.key]
      if (!to) return c
      // Where it is going: shown with its real length while the save runs.
      return { ...c, column: to, hours: c.kind === 'trade' && c.start === null ? dayHours : c.hours, status: c.tone === 'waiting' ? 'Scheduled' : c.status, tone: c.tone === 'waiting' ? ('scheduled' as const) : c.tone }
    })
  }, [shown, day, today, pending, dayHours])
  const columns = React.useMemo(() => (shown ? dispatchColumns(shown.crews, cards) : []), [shown, cards])

  async function move(card: DispatchCard, crewId: string) {
    setPicking(null)
    if (!shown || !canEdit || inFlight.current.has(card.key) || !canMoveTo(card, crewId, shown.crews)) return
    inFlight.current.add(card.key)
    const crewName = shown.crews.find((c) => c.id === crewId)?.name ?? 'the crew'
    try {
      // Same rule as the Board: a crew whose shared calendar shows busy gets a warning, never a block.
      if (card.kind === 'trade') {
        const start = card.start ?? day
        const availability = await getJson<{ subs?: Array<{ id: string; busyDates?: string[] }> }>(`/api/ops/install-schedule/availability?start=${start}&end=${addDaysYmd(start, 1)}`).catch(() => null)
        const busy = busyDatesInRange(new Set(availability?.subs?.find((s) => s.id === crewId)?.busyDates ?? []), start, card.installDays)
        if (busy.length && !(await confirmDialog({ title: `${crewName} shows busy`, description: `Their calendar is busy on ${busy.map((d) => formatDate(d)).join(' and ')}.`, confirmLabel: 'Schedule anyway' }))) return
      }
      setPending((p) => ({ ...p, [card.key]: crewId }))
      const req = moveRequest(card, crewId, day)
      const res = await fetch(req.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(req.body) })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error((body && body.error) || 'Couldn’t move it')
      if (card.kind === 'trade') {
        const outcome = assignOutcomeMessage(body, crewName)
        if (outcome.tone === 'success') toast.success(outcome.message)
        else toast(outcome.message)
      } else toast.success(`Visit moved to ${crewName}.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Couldn’t move it')
    } finally {
      // Read the truth first, then let go of the optimistic place (no flash back to the old crew).
      // (the day on screen NOW, which may not be the day the move started on)
      await latestRead.current().catch(() => setTick((t) => t + 1))
      setPending((p) => {
        const next = { ...p }
        delete next[card.key]
        return next
      })
      inFlight.current.delete(card.key)
    }
  }

  const work = cards.filter((c) => c.start !== null)
  const waiting = columns.find((c) => c.id === UNASSIGNED)?.cards.length ?? 0
  const planned = columns.filter((c) => c.droppable).reduce((a, c) => a + crewLoad(c.cards.map((x) => x.hours), dayHours).planned, 0)
  const summary = shown ? `${work.length} on this day · ${waiting} not assigned · ${planned} of ${shown.crews.length * dayHours} crew-hours planned` : ''

  const openCard = panel.id ? cards.find((c) => (c.kind === 'visit' ? c.key === panel.id : c.jobId === panel.id)) : undefined
  const jobId = panel.id && !panel.id.startsWith('visit:') ? panel.id : null

  const cardView = (c: DispatchCard) => {
    const movable = canEdit && !c.locked && !pending[c.key]
    const targets = (shown?.crews ?? []).filter((x) => x.id !== c.column)
    const href = c.jobId ? `/ops/jobs/${c.jobId}` : '/ops/schedule'
    return (
      <article
        key={c.key}
        data-card={c.key}
        data-job-id={c.jobId ?? undefined}
        draggable={movable}
        onDragStart={(e) => {
          dragged.current = c.key
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', c.key)
        }}
        onDragEnd={() => {
          dragged.current = null
          setOver(null)
        }}
        aria-busy={pending[c.key] ? true : undefined}
        className={`rounded-ui border border-surface-line bg-surface p-3 text-ink ${movable ? 'sm:cursor-grab' : ''}`}
      >
        <Link href={href} draggable={false} onClick={openInPanel(() => panel.open(c.jobId ?? c.key))} className="block min-h-tap">
          <span className="flex justify-between gap-2 text-ui-sm">
            <span className="font-semibold">{c.time ?? (c.start ? 'No time' : 'Not scheduled')}</span>
            <span>{c.hours === null ? (c.start ? 'No hours' : '') : `${c.hours}h`}</span>
          </span>
          <span className="mt-1 block break-words text-ui-base font-bold">{c.where}</span>
          <span className="block break-words text-ui-sm">{c.what}</span>
          {c.customerName && c.customerName !== c.where ? <span className="block break-words text-ui-sm">{c.customerName}</span> : null}
        </Link>
        <span className={`mt-2 inline-block rounded-full px-2.5 py-1 text-ui-sm font-semibold ${PILL[c.tone]}`}>{pending[c.key] ? 'Saving…' : c.status}</span>
        {c.note ? <p className="mt-1 text-ui-sm">{c.note}</p> : null}
        {canEdit && c.locked ? <p className="mt-1 text-ui-sm">{c.locked}</p> : null}
        {movable && targets.length ? (
          <>
            <Button variant="secondary" className="mt-2 w-full" aria-expanded={picking === c.key} onClick={() => setPicking(picking === c.key ? null : c.key)}>
              Move to crew…
            </Button>
            {picking === c.key ? (
              <div role="group" aria-label={`Move ${c.where} to`} className="mt-1 flex flex-col gap-1">
                {targets.map((t) => (
                  <button key={t.id} type="button" onClick={() => void move(c, t.id)} className="min-h-tap rounded-ui bg-surface-subtle px-3 text-ui-sm font-semibold text-ink hover:bg-surface-line">
                    {t.name}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </article>
    )
  }

  return (
    <div className="mx-auto flex max-w-[1800px] flex-col gap-3 px-4 py-4 text-ink">
      <PageHeader
        className="pb-0"
        title="Schedule"
        meta={[formatDateWeekday(day), summary].filter(Boolean).join(' · ')}
        actions={
          <>
            <Button variant="secondary" size="icon" aria-label="Previous day" onClick={() => go(addDaysYmd(day, -1))}>
              ‹
            </Button>
            <Button variant="secondary" onClick={() => go(today)} aria-current={day === today ? 'date' : undefined}>
              Today
            </Button>
            <Button variant="secondary" size="icon" aria-label="Next day" onClick={() => go(addDaysYmd(day, 1))}>
              ›
            </Button>
          </>
        }
      />
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ui-sm font-semibold text-danger">
          {error}
          <Button variant="secondary" onClick={() => setTick((t) => t + 1)}>Try again</Button>
        </div>
      ) : null}
      {!shown && !error ? <p className="text-ui-sm text-ink">Loading…</p> : null}
      {shown?.visitsFailed ? (
        <p role="status" className="flex flex-wrap items-center gap-2 text-ui-sm font-semibold text-ink">
          Visits couldn’t load, so hours here are job crews only.
          <Button variant="secondary" onClick={() => setTick((t) => t + 1)}>Try again</Button>
        </p>
      ) : null}
      {shown?.moreVisits ? <p role="status" className="text-ui-sm font-semibold text-ink">Not every visit fits here. See the Visits tab for the full day.</p> : null}
      {shown && shown.crews.length === 0 ? <p className="rounded-ui border border-surface-line bg-surface p-3 text-ui-sm text-ink">No crews yet. Add them under Settings, Crews &amp; subcontractors.</p> : null}
      {shown ? (
        <div className="grid items-start gap-3 sm:grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">
          {columns.map((col) => {
            const open = col.id === UNASSIGNED
            const load = crewLoad(col.cards.map((c) => c.hours), dayHours)
            const list = open && !allQueue ? [...col.cards.filter((c) => c.start !== null), ...col.cards.filter((c) => c.start === null).slice(0, QUEUE_SHOWN)] : col.cards
            return (
              <section
                key={col.id}
                aria-label={col.name}
                data-column={col.id}
                onDragOver={(e) => {
                  const card = cards.find((c) => c.key === dragged.current)
                  if (!card || !col.droppable || !canMoveTo(card, col.id, shown.crews)) return
                  e.preventDefault()
                  setOver(col.id)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  setOver(null)
                  const card = cards.find((c) => c.key === dragged.current)
                  dragged.current = null
                  if (card && col.droppable) void move(card, col.id)
                }}
                className={`flex min-w-0 flex-col gap-2 rounded-ui border p-3 ${open ? 'border-dashed border-surface-line bg-surface-subtle' : 'border-surface-line bg-surface-subtle'} ${over === col.id ? 'ring-2 ring-brand-600' : ''}`}
              >
                <h2 className="break-words text-ui-base font-bold text-ink">{col.name}</h2>
                {fleetDown[col.id]?.length ? (
                  <a href="/equipment?show=needs" className="self-start rounded-full border border-red-800 bg-white px-2 py-0.5 text-ui-sm font-semibold text-red-800" data-testid="dispatch-fleet-down">
                    {`Out of service: ${fleetDown[col.id].join(', ')}`}
                  </a>
                ) : null}
                {open ? (
                  <p className="text-ui-sm font-semibold text-ink">{col.cards.length} waiting for a crew</p>
                ) : (
                  <div>
                    <p className="flex flex-wrap justify-between gap-x-2 text-ui-sm font-semibold">
                      <span className="text-ink">{load.label}</span>
                      <span className={load.over > 0 ? 'text-danger' : 'text-ink'}>{load.freeLabel}</span>
                    </p>
                    <div aria-hidden="true" className="mt-1 h-2 overflow-hidden rounded-full bg-surface-line">
                      <div className={`h-2 rounded-full ${load.over > 0 ? 'bg-danger' : 'bg-brand-500'}`} style={{ width: `${load.pct}%` }} />
                    </div>
                  </div>
                )}
                {list.map(cardView)}
                {list.length < col.cards.length || (open && allQueue && col.cards.length > QUEUE_SHOWN) ? (
                  <Button variant="secondary" onClick={() => setAllQueue((v) => !v)}>
                    {allQueue ? 'Show fewer' : `Show all ${col.cards.length}`}
                  </Button>
                ) : null}
                {col.cards.length === 0 ? (
                  <p className="rounded-ui border-2 border-dashed border-surface-line p-4 text-center text-ui-sm text-ink">{open ? 'Nothing waiting for a crew' : 'Open'}</p>
                ) : null}
              </section>
            )
          })}
        </div>
      ) : null}

      <DispatchJobPanel jobId={jobId} tab={panel.tab} onTabChange={panel.setTab} onClose={panel.close} guard={panel.guard} canViewCosts={canViewCosts} canViewBilling={canViewBilling} />
      <SidePanel open={Boolean(panel.id?.startsWith('visit:'))} onClose={panel.close} guard={panel.guard} recordKey={panel.id ?? undefined} title={openCard?.customerName || openCard?.where || 'Visit'} fullPageHref={`/ops/schedule?from=${day}`}>
        {openCard ? (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <PanelFact label="Crew">{columns.find((c) => c.cards.some((x) => x.key === openCard.key))?.name ?? 'Not assigned'}</PanelFact>
              <PanelFact label="Day">{formatDate(day)}</PanelFact>
              <PanelFact label="Status">{openCard.status}</PanelFact>
              <PanelFact label="Visit">{openCard.workOrderNumber ?? 'Visit'}</PanelFact>
            </div>
            <PanelFact label="Work">{openCard.what}</PanelFact>
            <PanelFact label="Address">{openCard.address || 'No address'}</PanelFact>
          </div>
        ) : (
          <p>This visit isn&apos;t on this day.</p>
        )}
      </SidePanel>
    </div>
  )
}

/** The job board's own side panel; its job is read in the board's own shape when a card is opened. */
function DispatchJobPanel({ jobId, ...rest }: Omit<React.ComponentProps<typeof JobPanel>, 'job' | 'ownerName'>) {
  const [job, setJob] = React.useState<OpsBoardJob | null>(null)
  React.useEffect(() => {
    if (!jobId) return
    let alive = true
    getJson<{ jobs: OpsBoardJob[] }>(`/api/ops/jobs?id=${encodeURIComponent(jobId)}`)
      .then((d) => alive && setJob(d.jobs.find((j) => j.id === jobId) ?? null))
      .catch(() => alive && setJob(null))
    return () => {
      alive = false
    }
  }, [jobId])
  return <JobPanel jobId={jobId} job={job && job.id === jobId ? job : null} {...rest} />
}
