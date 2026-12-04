'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import * as React from 'react'

import BackLink from '@/components/BackLink'
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Select } from '@/components/ui'
import { AGREEMENT_NEEDED, agreementKey, agreementLabel, type AgreementStatus } from '@/lib/development-agreements'
import { shortYmd } from '@/lib/before-you'
import {
  NO_FILTERS,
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
const CHIP_BLUE = 'border-brand-800 bg-brand-50 text-ink'

const money = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const lots = (n: number) => `${n} lot${n === 1 ? '' : 's'}`
const hrefFor = (customerId: string, development: string) => `/ops/developments?customer=${encodeURIComponent(customerId)}&development=${encodeURIComponent(development)}`

function Chip({ tone, children, testId }: { tone: string; children: React.ReactNode; testId?: string }) {
  return (
    <span className={`inline-flex min-h-[1.75rem] items-center rounded-full border px-3 text-ui-sm font-semibold ${tone}`} data-testid={testId}>
      {children}
    </span>
  )
}

function agreementTone(s: AgreementStatus) {
  return s.state === 'signed' ? CHIP_GREEN : s.state === 'sent' ? CHIP_BLUE : CHIP_AMBER
}

function Cell({ cell }: { cell: LotCell }) {
  const body = (
    <span className={`inline-flex min-h-tap w-full items-center whitespace-nowrap rounded-ui px-2 text-ui-base font-semibold ${cell.state === 'none' ? '' : `border ${STATE_CLASS[cell.state]}`}`}>{STATE_TEXT[cell.state](cell)}</span>
  )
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
              <Link href={`/ops/developments?customer=${encodeURIComponent(s.customerId)}`} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 underline">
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
    <Link href={hrefFor(g.customerId, g.development)} className="flex min-h-tap flex-col gap-2 rounded-ui border border-surface-line bg-surface p-4 shadow-sm active:bg-surface-subtle" data-testid="development-card">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words text-ui-base font-bold text-ink">{g.development}</span>
        <span className="text-ui-base font-semibold text-ink" data-testid="lots-done">
          {partial ? `${g.lots.length}+ lots — open for all` : `${g.lotsDone} / ${g.lots.length} lots done`}
        </span>
      </span>
      <span className="text-ui-base text-ink" data-testid="next-needed">
        {nextNeededText(g)}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {showMoney ? <Chip tone={CHIP_GREEN} testId="to-bill">{money(g.workCents as number)} to bill</Chip> : null}
        {agreement.state !== 'signed' ? <Chip tone={agreementTone(agreement)} testId="chip-agreement">{agreementLabel(agreement)}</Chip> : null}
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
  const used = React.useMemo(() => tradesUsed(g.lots, board.trades), [g.lots, board.trades])
  const rows = React.useMemo(() => filterLots(g.lots.filter((l) => lotMatchesSearch(l, q)), f), [g.lots, q, f])
  const agreement = agreementOf(board, g)
  const sendHref = board.canSendAgreement ? `/signing/new?customerId=${g.customerId}&development=${encodeURIComponent(g.development)}` : null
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
          · {g.lotsDone} / {g.lots.length} lots done
        </p>
        <p className="text-ui-base text-ink">{nextNeededText(g)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2" data-testid="agreement-row">
        {showMoney ? <Chip tone={CHIP_GREEN}>{money(g.workCents as number)} to bill</Chip> : null}
        {agreement.state === 'needed' && sendHref ? (
          <Link href={sendHref} className={`inline-flex min-h-tap items-center rounded-full border px-4 text-ui-sm font-semibold underline ${CHIP_AMBER}`} data-testid="send-agreement">
            {agreementLabel(agreement)} · Send agreement
          </Link>
        ) : (
          <span className="inline-flex min-h-tap items-center" data-testid="agreement-bit">
            <Chip tone={agreementTone(agreement)} testId="agreement-status">{agreementLabel(agreement)}</Chip>
          </span>
        )}
        {g.poMissing > 0 ? (
          board.canEditPo ? (
            <button type="button" onClick={() => setPoOpen(true)} className={`inline-flex min-h-tap items-center rounded-full border px-4 text-ui-sm font-semibold underline ${CHIP_AMBER}`} data-testid="bulk-po">
              {g.poMissing === 1 ? '1 lot needs a PO' : `${g.poMissing} lots need a PO`}
            </button>
          ) : (
            <Chip tone={CHIP_AMBER} testId="chip-po">{g.poMissing === 1 ? '1 lot needs a PO' : `${g.poMissing} lots need a PO`}</Chip>
          )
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
        <div className="max-w-full overflow-x-auto rounded-ui border border-surface-line bg-surface" data-testid="lot-grid">
          <table className="w-full text-left text-ui-base text-ink">
            <thead>
              <tr className="border-b border-surface-line bg-surface-subtle">
                <th className="sticky left-0 z-10 min-w-[7.5rem] border-r border-surface-line bg-surface-subtle px-3 py-2 font-semibold">Lot</th>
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
                  {used.length === 0 ? <td className="px-3 py-1">No crews yet</td> : null}
                  {used.map((t) => (
                    <td key={t.slug} className="px-2 py-1">
                      <Cell cell={l.cells[t.slug]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <PoDialog open={poOpen} onOpenChange={setPoOpen} group={g} onDone={() => router.refresh()} />
    </div>
  )
}

/** The lot job's builder PO #, or "PO needed" (a lot cannot be invoiced without it). Nothing for a lot with no job yet. */
function PoText({ lot }: { lot: BoardLot }) {
  if (!lot.jobId) return null
  return lot.po ? <span className="block text-ui-sm font-normal">PO # {lot.po}</span> : <span className="block text-ui-sm font-semibold text-amber-800" data-testid="po-needed">PO needed</span>
}

/** One PO number for every lot of the development that has none yet (never overwrites a PO already typed). */
function PoDialog({ open, onOpenChange, group, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; group: GroupSummary; onDone: () => void }) {
  const missing = group.lots.filter((l) => l.jobId && !l.po)
  const [po, setPo] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  const [saved, setSaved] = React.useState<string | null>(null)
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
        onDone()
      }
    } catch {
      setMsg('Could not save — check your connection')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Builder PO #" description={saved ? undefined : `For the ${lots(missing.length)} in ${group.development} without one. Lots that already have a PO are not changed.`}>
        {saved ? (
          <>
            <p className="text-ui-base font-semibold text-ink" role="status" data-testid="po-saved">{saved}</p>
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>Done</Button>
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
