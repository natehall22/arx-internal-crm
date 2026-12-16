'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import BackLink from '@/components/BackLink'
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Select } from '@/components/ui'
import AgreementLine from '@/components/ops/AgreementLine'
import LotScheduleLauncher, { type ScheduleTarget } from '@/components/ops/LotScheduleLauncher'
import MakeLotJobsSheet from '@/components/ops/MakeLotJobsSheet'
import { AGREEMENT_NEEDED, agreementKey, developmentAgreementHref, type AgreementStatus } from '@/lib/development-agreements'
import { shortYmd } from '@/lib/before-you'
import {
  NO_FILTERS,
  developmentBoardHref,
  filterGroups,
  filterLots,
  groupByBuilder,
  groupByBuilderAndDevelopment,
  lotMatchesSearch,
  nextNeededText,
  pickDetailGroup,
  summarizeGroup,
  tradesUsed,
  type BoardData,
  type BoardLot,
  type GroupSummary,
  type LotCell,
} from '@/lib/development-board'
import type { Landing, LandingItem } from '@/lib/development-landing'
import { builderLineOf } from '@/lib/builder-customer'
import { LOT_STAGE_LABELS, progressText, type DevelopmentProgress, type LotStage } from '@/lib/lot-stage'
import { developmentKey, lotLabel } from '@/lib/properties'

const STATE_TEXT: Record<LotCell['state'], (c: LotCell) => string> = {
  none: () => '—',
  not_scheduled: () => 'Not scheduled',
  scheduled: (c) => (c.date ? shortYmd(c.date) : 'Scheduled'),
  done: (c) => (c.date ? `Done ${shortYmd(c.date)}` : 'Done'),
}
const STATE_CLASS: Record<LotCell['state'], string> = {
  none: 'text-ink',
  not_scheduled: 'bg-amber-100 text-ink border-amber-600',
  scheduled: 'bg-brand-50 text-ink border-brand-800',
  done: 'bg-emerald-100 text-ink border-emerald-700',
}
const CHIP_AMBER = 'border-amber-600 bg-amber-100 text-ink'
const CHIP_GREEN = 'border-emerald-700 bg-emerald-100 text-ink'

const money = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const lots = (n: number) => `${n} lot${n === 1 ? '' : 's'}`

function Chip({ tone, children, testId }: { tone: string; children: React.ReactNode; testId?: string }) {
  return (
    <span className={`inline-flex min-h-[1.75rem] items-center rounded-full border px-3 text-ui-sm font-semibold ${tone}`} data-testid={testId}>
      {children}
    </span>
  )
}

/** Stage colors: finished work green, work under way brand blue, waiting amber-free gray. Text is always dark. */
const STAGE_BAR: Record<LotStage, string> = {
  paid: 'bg-emerald-700',
  invoiced: 'bg-emerald-500',
  mowing: 'bg-emerald-300',
  done: 'bg-emerald-200',
  in_progress: 'bg-brand-600',
  scheduled: 'bg-brand-200',
  not_started: 'bg-gray-300',
}
const BAR_ORDER: LotStage[] = ['paid', 'invoiced', 'mowing', 'done', 'in_progress', 'scheduled', 'not_started']

/** One bar per development: a segment per stage, widths by lot count. The text under it says the same in words. */
function ProgressBar({ p }: { p: DevelopmentProgress }) {
  return (
    <span className="flex flex-col gap-1" data-testid="progress">
      <span className="flex h-3 w-full overflow-hidden rounded-ui border border-surface-line bg-gray-100" role="img" aria-label={`${p.finished} of ${p.total} lots finished. ${progressText(p)}`}>
        {BAR_ORDER.filter((st) => p.counts[st] > 0).map((st) => (
          <span key={st} className={STAGE_BAR[st]} style={{ width: `${(p.counts[st] / p.total) * 100}%` }} />
        ))}
      </span>
      <span className="break-words text-ui-sm text-ink" data-testid="progress-text">{progressText(p)}</span>
    </span>
  )
}

const STAGE_CHIP: Record<LotStage, string> = {
  not_started: 'border-gray-400 bg-gray-100 text-ink',
  scheduled: 'border-brand-800 bg-brand-50 text-ink',
  in_progress: 'border-brand-800 bg-brand-100 text-ink',
  done: 'border-emerald-700 bg-emerald-100 text-ink',
  mowing: 'border-emerald-700 bg-emerald-100 text-ink',
  invoiced: 'border-emerald-700 bg-emerald-100 text-ink',
  paid: 'border-emerald-700 bg-emerald-100 text-ink',
}
function StageChip({ stage }: { stage: LotStage }) {
  return <Chip tone={STAGE_CHIP[stage]} testId="lot-stage">{LOT_STAGE_LABELS[stage]}</Chip>
}

const LANDING_SHOWN = 5

/** One landing list: a heading with its count, the first few lots, "Show all" for the rest. Each lot is a 44px tap to its job or the lot. */
function LandingList({ id, title, empty, items }: { id: string; title: string; empty: string; items: LandingItem[] }) {
  const [all, setAll] = React.useState(false)
  const shown = all ? items : items.slice(0, LANDING_SHOWN)
  return (
    <section className="flex min-w-0 flex-col gap-1 rounded-ui border border-surface-line bg-surface p-3" data-testid={`landing-${id}`} aria-label={title}>
      <h3 className="flex items-baseline justify-between gap-2 text-ui-base font-bold text-ink">
        <span>{title}</span>
        <span className="text-ui-base font-semibold" data-testid="landing-count">{items.length}</span>
      </h3>
      {items.length === 0 ? <p className="text-ui-sm text-ink">{empty}</p> : null}
      <ul className="flex flex-col">
        {shown.map((it, i) => (
          <li key={`${it.propertyId}-${i}`} className="border-t border-surface-line first:border-t-0">
            <Link href={it.href} className="flex min-h-tap min-w-0 flex-col justify-center py-1" data-testid="landing-item">
              <span className="break-words text-ui-base font-semibold text-ink">{it.label} <span className="font-normal">· {it.builder}</span></span>
              <span className="break-words text-ui-sm text-ink">{it.detail}</span>
            </Link>
          </li>
        ))}
      </ul>
      {items.length > LANDING_SHOWN ? (
        <button type="button" className="inline-flex min-h-tap items-center self-start text-ui-sm font-semibold text-brand-800 underline" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      ) : null}
    </section>
  )
}

/** The board's first view: the four things ops looks at each morning. */
function LandingView({ landing }: { landing: Landing }) {
  const todayCount = landing.today.reduce((t, c) => t + c.items.length, 0)
  return (
    <div className="flex flex-col gap-3" data-testid="landing">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <LandingList id="ready" title="Ready, not scheduled" empty="Every lot with work has a day." items={landing.ready} />
        <section className="flex min-w-0 flex-col gap-1 rounded-ui border border-surface-line bg-surface p-3" data-testid="landing-today" aria-label="Today by crew">
          <h3 className="flex items-baseline justify-between gap-2 text-ui-base font-bold text-ink">
            <span>Today by crew</span>
            <span className="text-ui-base font-semibold" data-testid="landing-count">{todayCount}</span>
          </h3>
          {landing.today.length === 0 ? <p className="text-ui-sm text-ink">No lot work booked today.</p> : null}
          {landing.today.map((c) => (
            <div key={c.crewId ?? 'none'} className="flex flex-col" data-testid="landing-crew">
              <p className="pt-1 text-ui-sm font-bold text-ink">{c.crewName}</p>
              <ul>
                {c.items.map((it, i) => (
                  <li key={`${it.propertyId}-${i}`} className="border-t border-surface-line first:border-t-0">
                    <Link href={it.href} className="flex min-h-tap min-w-0 flex-col justify-center py-1" data-testid="landing-item">
                      <span className="break-words text-ui-base font-semibold text-ink">{it.label} <span className="font-normal">· {it.builder}</span></span>
                      <span className="break-words text-ui-sm text-ink">{it.detail}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
        <LandingList id="stuck" title="Behind or stuck" empty="Nothing behind." items={landing.stuck} />
        <LandingList id="done" title="Done, not invoiced" empty="Nothing waiting to be invoiced." items={landing.doneNotInvoiced} />
      </div>
    </div>
  )
}

/** A crew cell. Open work (not scheduled / scheduled) with a crew row opens the schedule modal for people who may schedule; otherwise it links to the job. */
function Cell({ cell, onSchedule }: { cell: LotCell; onSchedule?: (cell: LotCell) => void }) {
  const body = (
    <span className={`inline-flex min-h-tap w-full items-center whitespace-nowrap rounded-ui px-2 text-ui-base font-semibold ${cell.state === 'none' ? '' : `border ${STATE_CLASS[cell.state]}`}`}>{STATE_TEXT[cell.state](cell)}</span>
  )
  if (onSchedule && cell.workOrderId && cell.jobId && (cell.state === 'not_scheduled' || cell.state === 'scheduled')) {
    return (
      <button type="button" onClick={() => onSchedule(cell)} className="block w-full text-left" data-testid="cell-schedule" aria-label={`${STATE_TEXT[cell.state](cell)}: ${cell.state === 'scheduled' ? 'change' : 'schedule'} this crew`}>
        {body}
      </button>
    )
  }
  return cell.jobId && cell.state !== 'none' ? (
    <Link href={`/ops/jobs/${cell.jobId}`} className="block">
      {body}
    </Link>
  ) : (
    body
  )
}

/**
 * Jobs → Developments. Two views on one route:
 *  - list (default): builder section headers, one compact card per development (lots done, what is needed next, $ to bill for people
 *    with money access, needs chips). Search (builder, development, lot) and "Needs next".
 *  - detail (`?customer=&development=`): that development's lot grid, only the trades it actually uses, plus the needs chips.
 * Same loader for both (lib/development-board-db.ts); the agreement is the existing send-for-signature flow and the PO writer is
 * `POST /api/ops/developments/po`.
 */
export default function DevelopmentBoard({ board, customerId = '', development = '' }: { board: BoardData; customerId?: string; development?: string }) {
  const [q, setQ] = React.useState('')
  const [f, setF] = React.useState(NO_FILTERS)
  const all = React.useMemo(() => groupByBuilderAndDevelopment(board.lots, board.trades).map((g) => summarizeGroup(g, board.trades)), [board.lots, board.trades])

  // Detail = the URL's development (and builder) picks exactly one group of the unfiltered data.
  const pick = pickDetailGroup(all, customerId, development)
  if (pick.kind === 'detail') return <Detail board={board} group={pick.group} />
  if (pick.kind === 'empty') {
    return (
      <div className="flex flex-col gap-3">
        <BackToList />
        <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">No lots found for this development.</p>
      </div>
    )
  }
  return <ListView board={board} all={all} customerId={customerId} development={development} q={q} setQ={setQ} f={f} setF={setF} />
}

function BackToList() {
  return <BackLink href="/ops/developments" label="All developments" />
}

function SearchAndNeeds({ q, setQ, needsNext, setNeeds, trades }: { q: string; setQ: (v: string) => void; needsNext: string; setNeeds: (v: string) => void; trades: Array<{ slug: string; label: string }> }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="search">
      <Field label="Search">
        {(p) => <Input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Builder, development or lot" className="text-base" />}
      </Field>
      <Field label="Needs next">
        {(p) => (
          <Select {...p} className="text-base" value={needsNext} onChange={(e) => setNeeds(e.target.value)}>
            <option value="">Anything</option>
            {trades.map((t) => (
              <option key={t.slug} value={t.slug}>
                Needs {t.label} next
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  )
}

function ListView({ board, all, customerId, development, q, setQ, f, setF }: { board: BoardData; all: GroupSummary[]; customerId: string; development: string; q: string; setQ: (v: string) => void; f: typeof NO_FILTERS; setF: (v: typeof NO_FILTERS) => void }) {
  const shown = React.useMemo(() => filterGroups(all, { q, needsNext: f.needsNext }), [all, q, f.needsNext])
  const sections = React.useMemo(() => groupByBuilder(shown), [shown])
  const used = React.useMemo(() => tradesUsed(board.lots, board.trades), [board.lots, board.trades])

  if (board.lots.length === 0 && !customerId) {
    return <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">No lots yet. Open a builder’s Customer File and use Add lots.</p>
  }
  if (board.lots.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <BackToList />
        <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">This builder has no lots yet.</p>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {board.truncated ? (
        <p className="rounded-ui border border-amber-600 bg-amber-50 p-3 text-ui-base text-ink" data-testid="board-truncated">
          Showing the first {board.lots.length} of {board.total} lots, so some developments may be missing and the last one’s counts may be partial.{' '}
          {customerId ? 'Search for a development to narrow it.' : 'Use “Only this builder” on a builder below to see its developments in full.'}
        </p>
      ) : null}
      {development && new Set(all.map((g) => g.customerId)).size > 1 ? (
        <p className="text-ui-base text-ink" data-testid="multi-builder-note">
          Showing {development} for {new Set(all.map((g) => g.customerId)).size} builders.{' '}
          <Link href="/ops/developments" className="font-semibold text-brand-800 underline">
            All developments
          </Link>
        </p>
      ) : null}
      {customerId ? (
        <p className="text-ui-base text-ink">
          Showing one builder.{' '}
          <Link href="/ops/developments" className="font-semibold text-brand-800 underline">
            Show all builders
          </Link>
        </p>
      ) : null}
      <p className="text-ui-base font-semibold text-ink" data-testid="active-lots">{board.truncated ? `Showing ${board.lots.length} of ${board.total} lots: ` : ''}{builderLineOf(board.lots, false)}</p>
      {!q && !f.needsNext && !development ? <LandingView landing={board.landing} /> : null}
      <SearchAndNeeds q={q} setQ={setQ} needsNext={f.needsNext} setNeeds={(v) => setF({ ...f, needsNext: v })} trades={used} />
      {sections.length === 0 ? <p className="text-ui-base text-ink">No developments match.</p> : null}
      {sections.map((s) => (
        <section key={s.customerId} className="flex flex-col gap-2" data-testid="builder-section">
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <h2 className="min-w-0 break-words text-ui-lg font-bold text-ink">
              <Link href={`/c/${s.customerId}`} className="inline-flex min-h-tap items-center underline">
                {s.customerName}
              </Link>
            </h2>
            {board.truncated && !customerId ? (
              <Link href={developmentBoardHref(s.customerId, null)} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">
                Only this builder
              </Link>
            ) : null}
          </div>
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {s.groups.map((g) => (
              <li key={g.key}>
                <DevelopmentCard group={g} board={board} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Needs chips shared by the card (read-only) and the detail (tappable). */
function agreementOf(board: BoardData, g: GroupSummary): AgreementStatus {
  return board.agreements[agreementKey(g.customerId, g.development)] ?? AGREEMENT_NEEDED
}

function DevelopmentCard({ group: g, board }: { group: GroupSummary; board: BoardData }) {
  const agreement = agreementOf(board, g)
  const showMoney = board.withMoney && g.workCents != null && g.workCents > 0
  const partial = !!board.partialKey && developmentKey(g.development) === board.partialKey
  return (
    <Link href={developmentBoardHref(g.customerId, g.development)} className="flex min-h-tap flex-col gap-2 rounded-ui border border-surface-line bg-surface p-4 shadow-sm active:bg-surface-subtle" data-testid="development-card">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words text-ui-base font-bold text-ink">{g.development}</span>
        <span className="text-ui-base font-semibold text-ink" data-testid="lots-done">
          {partial ? `${g.lots.length}+ lots — open for all` : `${g.stages.finished} / ${g.stages.total} lots done`}
        </span>
      </span>
      <ProgressBar p={g.stages} />
      <span className="text-ui-base text-ink" data-testid="next-needed">
        {nextNeededText(g)}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {showMoney ? <Chip tone={CHIP_GREEN} testId="to-bill">{money(g.workCents as number)} to bill</Chip> : null}
        {board.withMoney && g.invoicedCents ? <Chip tone={CHIP_GREEN} testId="invoiced-total">{money(g.invoicedCents)} invoiced</Chip> : null}
        {agreement.state !== 'signed' ? <AgreementLine status={agreement} /> : null}
        {g.poMissing > 0 ? <Chip tone={CHIP_AMBER} testId="chip-po">{g.poMissing === 1 ? '1 lot needs a PO' : `${g.poMissing} lots need a PO`}</Chip> : null}
      </span>
    </Link>
  )
}

function Detail({ board, group: g }: { board: BoardData; group: GroupSummary }) {
  const router = useRouter()
  const [q, setQ] = React.useState('')
  const [f, setF] = React.useState(NO_FILTERS)
  const [poOpen, setPoOpen] = React.useState(false)
  const [makeOpen, setMakeOpen] = React.useState(false)
  const [scheduling, setScheduling] = React.useState<ScheduleTarget | null>(null)
  const used = React.useMemo(() => tradesUsed(g.lots, board.trades), [g.lots, board.trades])
  // Tap a crew: the existing schedule modal, for owners, admins and operations only (board.canSchedule; the assign route checks again). Everyone else: the cell links to the job.
  const scheduleFor = (l: BoardLot) => (board.canSchedule ? (cell: LotCell) => cell.workOrderId && cell.jobId && setScheduling({ jobId: cell.jobId, workOrderId: cell.workOrderId, lotName: `${lotLabel({ lot: l.lot }) ?? l.address} · ${g.development}` }) : undefined)
  // The crew a lot card's Schedule button opens: the lot's next crew to do (company order), when it has a crew row.
  const nextCell = (l: BoardLot): LotCell | null => {
    const c = l.nextTrade ? l.cells[l.nextTrade] : null
    return c && c.workOrderId && c.jobId && (c.state === 'not_scheduled' || c.state === 'scheduled') ? c : null
  }
  const rows = React.useMemo(() => filterLots(g.lots.filter((l) => lotMatchesSearch(l, q)), f), [g.lots, q, f])
  const agreement = agreementOf(board, g)
  const sendHref = board.canSendAgreement ? developmentAgreementHref(g.customerId, g.development) : null
  const showMoney = board.withMoney && g.workCents != null && g.workCents > 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <BackToList />
      <div className="flex flex-col gap-1">
        <h2 className="break-words text-ui-xl font-bold text-ink">{g.development}</h2>
        <p className="text-ui-base text-ink">
          <Link href={`/c/${g.customerId}`} className="font-semibold underline">
            {g.customerName}
          </Link>{' '}
          · {g.stages.finished} / {g.stages.total} lots done
        </p>
        <ProgressBar p={g.stages} />
        <p className="text-ui-base text-ink">{nextNeededText(g)}</p>
        {board.canMakeJobs ? (
          <div>
            <Button type="button" onClick={() => setMakeOpen(true)} data-testid="make-jobs">
              Make jobs
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2" data-testid="agreement-row">
        {showMoney ? <Chip tone={CHIP_GREEN}>{money(g.workCents as number)} to bill</Chip> : null}
        {board.withMoney && g.invoicedCents ? <Chip tone={CHIP_GREEN}>{money(g.invoicedCents)} invoiced</Chip> : null}
        <AgreementLine status={agreement} sendHref={sendHref} development={g.development} />
        {g.poMissing > 0 ? (
          board.canEditPo ? (
            <button type="button" onClick={() => setPoOpen(true)} className={`inline-flex min-h-tap items-center rounded-full border px-4 text-ui-sm font-semibold underline ${CHIP_AMBER}`} data-testid="bulk-po">
              {g.poMissing === 1 ? '1 lot needs a PO' : `${g.poMissing} lots need a PO`}
            </button>
          ) : (
            <Chip tone={CHIP_AMBER} testId="chip-po">{g.poMissing === 1 ? '1 lot needs a PO' : `${g.poMissing} lots need a PO`}</Chip>
          )
        ) : board.canEditPo && g.poBlank > 0 ? (
          // The builder does not require a PO: no warning, but the bulk door to fill one stays (neutral, never amber).
          <button type="button" onClick={() => setPoOpen(true)} className="inline-flex min-h-tap items-center rounded-full border border-surface-line bg-surface px-4 text-ui-sm font-semibold text-ink underline" data-testid="bulk-po" data-tone="neutral">
            Add PO #
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="search">
        <Field label="Find a lot">{(p) => <Input {...p} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lot or address" className="text-base" />}</Field>
        {used.length > 1 ? (
          <Field label="Trade">
            {(p) => (
              <Select {...p} className="text-base" value={f.trade} onChange={(e) => setF({ ...f, trade: e.target.value })}>
                <option value="">Any trade</option>
                {used.map((t) => (
                  <option key={t.slug} value={t.slug}>
                    {t.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Needs next">
          {(p) => (
            <Select {...p} className="text-base" value={f.needsNext} onChange={(e) => setF({ ...f, needsNext: e.target.value })}>
              <option value="">Anything</option>
              {used.map((t) => (
                <option key={t.slug} value={t.slug}>
                  Needs {t.label} next
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      {board.truncated ? (
        <p className="rounded-ui border border-amber-600 bg-amber-50 p-3 text-ui-base text-ink" data-testid="board-truncated">
          Showing the first {board.lots.length} of {board.total} lots.
        </p>
      ) : null}
      {rows.length === 0 ? <p className="text-ui-base text-ink">No lots match.</p> : null}
      {rows.length > 0 ? (
        <>
        <ul className="flex flex-col gap-2 sm:hidden" data-testid="lot-cards">
          {rows.map((l) => (
            <li key={l.propertyId} className="flex min-w-0 flex-col gap-1 rounded-ui border border-surface-line bg-surface p-3" data-testid="lot-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-ui-base font-bold text-ink">{lotLabel({ lot: l.lot }) ?? l.address}</span>
                <StageChip stage={l.stage} />
              </div>
              {l.lot ? <span className="break-words text-ui-sm text-ink">{l.address}</span> : null}
              <PoText lot={l} />
              {used.length === 0 ? <span className="text-ui-base text-ink">No crews yet</span> : null}
              {used.filter((t) => l.cells[t.slug].state !== 'none').map((t) => (
                <div key={t.slug} className="flex min-h-tap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-ui-base text-ink">{t.label}</span>
                  <span className="shrink-0"><Cell cell={l.cells[t.slug]} onSchedule={scheduleFor(l)} /></span>
                </div>
              ))}
              {board.canSchedule && nextCell(l) && l.nextTrade ? (
                <Button type="button" variant="secondary" onClick={() => scheduleFor(l)?.(nextCell(l) as LotCell)} data-testid="lot-schedule">
                  {nextCell(l)?.state === 'scheduled' ? 'Change' : 'Schedule'} {board.trades.find((t) => t.slug === l.nextTrade)?.label ?? 'crew'}
                </Button>
              ) : null}
              {l.jobId ? (
                <Link href={`/ops/jobs/${l.jobId}`} className="inline-flex min-h-tap items-center text-ui-base font-semibold text-brand-800 underline" data-testid="lot-open">
                  Open the job
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
        <div className="hidden max-w-full overflow-x-auto rounded-ui border border-surface-line bg-surface sm:block" data-testid="lot-grid">
          <table className="w-full text-left text-ui-base text-ink">
            <thead>
              <tr className="border-b border-surface-line bg-surface-subtle">
                <th className="sticky left-0 z-10 min-w-[7.5rem] border-r border-surface-line bg-surface-subtle px-3 py-2 font-semibold">Lot</th>
                <th className="px-2 py-2 font-semibold">Stage</th>
                {used.length === 0 ? <th className="px-3 py-2 font-semibold">Crews</th> : null}
                {used.map((t) => (
                  <th key={t.slug} className="min-w-[9.5rem] px-2 py-2 font-semibold">
                    {t.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.propertyId} className="border-b border-surface-line last:border-b-0" data-testid="lot-row">
                  <th scope="row" className="sticky left-0 z-10 border-r border-surface-line bg-surface px-3 py-1 text-left font-semibold">
                    <span className="block">{lotLabel({ lot: l.lot }) ?? l.address}</span>
                    {l.lot ? <span className="block max-w-[10rem] break-words text-ui-sm font-normal">{l.address}</span> : null}
                    <PoText lot={l} />
                  </th>
                  <td className="px-2 py-1"><StageChip stage={l.stage} /></td>
                  {used.length === 0 ? <td className="px-3 py-1">No crews yet</td> : null}
                  {used.map((t) => (
                    <td key={t.slug} className="px-2 py-1">
                      <Cell cell={l.cells[t.slug]} onSchedule={scheduleFor(l)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      ) : null}

      <PoDialog open={poOpen} onOpenChange={setPoOpen} group={g} onDone={() => router.refresh()} />
      {board.canMakeJobs ? <MakeLotJobsSheet open={makeOpen} onOpenChange={setMakeOpen} customerId={g.customerId} development={g.development} lots={g.lots} trades={board.trades} onDone={() => router.refresh()} /> : null}
      {scheduling ? <LotScheduleLauncher target={scheduling} onClose={() => setScheduling(null)} onSaved={() => { setScheduling(null); router.refresh() }} /> : null}
    </div>
  )
}

/** The lot job's builder PO #, or "PO needed" only when the builder requires one to invoice (default off). Nothing for a lot with no job yet. */
function PoText({ lot }: { lot: BoardLot }) {
  if (!lot.jobId) return null
  if (lot.po) return <span className="block text-ui-sm font-normal">PO # {lot.po}</span>
  return lot.poRequired ? <span className="block text-ui-sm font-semibold text-amber-800" data-testid="po-needed">PO needed</span> : null
}

/** One PO number for every lot of the development that has none yet (never overwrites a PO already typed). */
function PoDialog({ open, onOpenChange, group, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; group: GroupSummary; onDone: () => void }) {
  const missing = group.lots.filter((l) => l.jobId && !l.po)
  const [po, setPo] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  const [saved, setSaved] = React.useState<string | null>(null)
  // Refresh the board only when the dialog closes: a refresh under the shown result can re-mount and drop it (KR lesson 2026-12-16).
  const changed = React.useRef(false)
  const setOpen = (o: boolean) => {
    onOpenChange(o)
    if (!o && changed.current) {
      changed.current = false
      onDone()
    }
  }
  // A fresh open starts clean (no old error or "added" line from the last time).
  React.useEffect(() => {
    if (open) {
      setMsg(null)
      setSaved(null)
      setPo('')
    }
  }, [open])
  const save = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/api/ops/developments/po', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: group.customerId, development: group.development, po, jobIds: missing.map((l) => l.jobId) }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) setMsg(d.error ?? 'Could not save')
      else {
        const skipped = Number(d.skipped) || 0
        setSaved(`PO added to ${lots(Number(d.updated) || 0)}.${skipped > 0 ? ` ${lots(skipped)} skipped — they already had a PO or changed since this page loaded.` : ''}`)
        setPo('')
        changed.current = true
      }
    } catch {
      setMsg('Could not save — check your connection')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Builder PO #" description={saved ? undefined : `For the ${lots(missing.length)} in ${group.development} without one. Lots that already have a PO are not changed.`}>
        {saved ? (
          <>
            <p className="text-ui-base font-semibold text-ink" role="status" data-testid="po-saved">{saved}</p>
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-ui-sm font-semibold text-ink">
              PO #
              <input value={po} onChange={(e) => setPo(e.target.value)} maxLength={60} inputMode="text" autoFocus className="min-h-tap rounded-ui border border-surface-line px-3 text-base text-ink" data-testid="po-input" />
            </label>
            {msg ? <p className="text-ui-sm font-semibold text-red-800" role="alert">{msg}</p> : null}
            <DialogFooter>
              <Button type="button" onClick={() => void save()} disabled={busy || !po.trim() || missing.length === 0}>
                {busy ? 'Saving…' : 'Set PO'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
