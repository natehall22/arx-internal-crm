'use client'

/**
 * Fleet & equipment: the reference list (cards), and one piece in the side panel. Nobody types a status: it is worked out
 * (lib/equipment.ts fleetStatus) and shown as a chip with a one-line "why". Managers (owner / admin / operations) add, assign
 * (a crew, a person or the shop; several at once), log what was done and report problems; everyone else sees only what they or
 * their crew have and can report a problem. No money anywhere. Every change goes through one audited writer per action
 * (lib/equipment-db.ts, lib/equipment-logs-db.ts).
 */
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { PageHeader } from '@/components/ui/page-header'
import { PanelActions, PanelFact, SidePanel, openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { StatTiles } from '@/components/ui/stat-tiles'
import { toast } from '@/components/ui/toast'
import { ASSET_KIND_LABELS, ASSET_KINDS, FLEET_STATUS_META, LOG_KIND_LABELS, LOG_KINDS, kindFields, meterOf, swapCandidate, type AssetKind, type LogKind } from '@/lib/equipment'
import type { EquipmentRow } from '@/lib/equipment-db'
import type { LogRow } from '@/lib/equipment-logs-db'
import type { EquipmentData } from '@/lib/equipment-page-data'
import { formatTime } from '@/lib/format'
import { ymdLabel } from '@/lib/ymd-label'

export type { EquipmentData }

const NEW = 'new'
const SEVERAL = 'several'
type Filter = 'all' | 'needs' | 'shop'

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Record<string, unknown> | null> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    toast.error(typeof json.error === 'string' ? json.error : 'Could not save. Try again.')
    return null
  }
  return json
}

const needsYou = (r: EquipmentRow) => r.status === 'out_of_service' || r.status === 'needs_attention' || r.status === 'service_due'
const assignedLabel = (r: EquipmentRow) => r.crewName ?? r.holderName ?? 'In the shop'
const fmt = (n: number) => Math.round(n * 10) / 10

/** "Vehicle · ABC123 · 48,210 mi": only the facts this kind has and that are filled in (blank is never 0). */
function factLine(r: EquipmentRow): string {
  const out: string[] = []
  if (r.assetKind) out.push(ASSET_KIND_LABELS[r.assetKind])
  else if (r.kind) out.push(r.kind)
  if (r.plate) out.push(r.plate)
  if (r.assetKind === 'vehicle' && r.odometer !== null) out.push(`${r.odometer.toLocaleString('en-US')} mi`)
  if (r.assetKind === 'machine' && r.hourMeter !== null) out.push(`${fmt(r.hourMeter).toLocaleString('en-US')} h`)
  return out.join(' · ')
}

function nextDueLine(r: EquipmentRow): string | null {
  if (r.status === 'service_due') return null
  const soon = r.due.find((d) => d.soon) ?? r.due[0]
  return soon ? soon.text : null
}

/** The card's why line without the words the chip already says ("Out of service: "), first letter up. */
const cardWhy = (why: string) => {
  const t = why.replace(/^(Out of service|Problem): /, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

function StatusChip({ r }: { r: EquipmentRow }) {
  const m = FLEET_STATUS_META[r.status]
  return <Badge tone={m.tone} className="shrink-0 whitespace-nowrap">{m.label}</Badge>
}

export function EquipmentScreen({ initial }: { initial: EquipmentData }) {
  const [data, setData] = React.useState(initial)
  const [filter, setFilter] = React.useState<Filter>('all')
  const [selecting, setSelecting] = React.useState(false)
  const [picked, setPicked] = React.useState<string[]>([])
  const [undo, setUndo] = React.useState<{ text: string; perPiece: Record<string, { holderId: string | null; crewId: string | null }> } | null>(null)
  const panel = useSidePanelUrl()

  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('show') === 'needs') setFilter('needs')
  }, [])

  const reload = React.useCallback(async () => {
    const res = await fetch('/api/equipment', { cache: 'no-store' })
    if (res.ok) setData((await res.json()) as EquipmentData)
  }, [])

  if (!data.ready) {
    return (
      <>
        <PageHeader title="Fleet & equipment" />
        <EmptyState title="Almost ready" body="Fleet & equipment needs a database update that has not been applied yet. Ask the office to apply it." />
      </>
    )
  }

  const rows = data.rows.filter((r) => (filter === 'needs' ? needsYou(r) : filter === 'shop' ? r.status === 'in_shop' || (!r.crewId && !r.holderId) : true))
  const open = panel.id && panel.id !== NEW && panel.id !== SEVERAL ? data.rows.find((r) => r.id === panel.id) ?? null : null
  const needCount = data.rows.filter(needsYou).length
  const attention = data.rows.filter((r) => r.status === 'out_of_service' || r.status === 'needs_attention')

  return (
    <>
      <PageHeader
        title="Fleet & equipment"
        subtitle={data.manage ? 'Who has what, what’s due, and what needs fixing' : 'Equipment you and your crew have'}
        primary={data.manage ? <Button onClick={() => panel.open(NEW)}>Add</Button> : undefined}
        actions={data.manage ? <Button variant="secondary" onClick={() => panel.open(SEVERAL)}>Add several</Button> : undefined}
      />
      {!data.fleet && data.manage ? (
        <p className="rounded-ui border border-surface-line bg-surface p-3 text-ui-sm text-ink">Vehicles, crews, logs and problem reports turn on once a database update is applied. Everything else works as before.</p>
      ) : null}

      {data.fleet && data.rows.length > 0 ? (
        <StatTiles
          phoneRow
          compact
          tiles={[
            { key: 'assets', label: 'Assets', value: data.rows.length },
            { key: 'use', label: 'In use', value: data.rows.filter((r) => !!(r.crewId || r.holderId) && r.status !== 'out_of_service').length },
            { key: 'soon', label: 'Due soon', value: data.rows.filter((r) => r.dueSoon).length, tone: data.rows.some((r) => r.dueSoon) ? 'warn' : 'neutral' },
            { key: 'attn', label: 'Needs attention', phoneOrder: -1, value: attention.length, tone: attention.some((r) => r.status === 'out_of_service') ? 'bad' : attention.length > 0 ? 'warn' : 'neutral' },
          ]}
        />
      ) : null}

      {data.manage && data.crewChecks.length > 0 ? (
        <p className="text-ui-sm text-ink" data-testid="crew-checks">
          <span className="font-semibold">Rig checks today: </span>
          {data.crewChecks.map((c, i) => (
            <span key={c.crewId} data-fix={c.late ? 'count:rig-check' : undefined} className={c.late ? 'font-semibold text-red-800' : 'text-ink'}>
              {i > 0 ? ' · ' : ''}
              {c.checkedAt ? `${c.crewName} ✓ ${formatTime(c.checkedAt)}` : `${c.crewName}: not yet`}
            </span>
          ))}
        </p>
      ) : null}

      {data.manage && data.rows.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
            {([['all', `All (${data.rows.length})`], ['needs', `Needs you (${needCount})`], ['shop', 'In the shop']] as const).map(([key, label]) => (
              <Button key={key} size="sm" variant={filter === key ? 'primary' : 'secondary'} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
              </Button>
            ))}
          </div>
          {data.fleet ? (
            <Button size="sm" variant="ghost" className="ml-auto" aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setPicked([]) }}>
              {selecting ? 'Done selecting' : 'Select several'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {undo ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ink">
          <span className="font-semibold">{undo.text}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              const ok = await send('/api/equipment/assign-many', 'POST', { ids: Object.keys(undo.perPiece), perPiece: undo.perPiece })
              setUndo(null)
              if (ok) {
                toast.success('Put back')
                await reload()
              }
            }}
          >
            Undo
          </Button>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState
          title={data.rows.length === 0 ? (data.manage ? 'Nothing here yet' : 'Nothing is assigned to you') : filter === 'needs' ? 'Nothing needs you' : 'Nothing here'}
          body={data.rows.length === 0 && data.manage ? 'Add your trucks, trailers, mowers and tools to see who has them, what’s due and what needs fixing. “Add several” takes a list.' : undefined}
        />
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((r) => {
            const sel = picked.includes(r.id)
            const due = nextDueLine(r)
            return (
              <li key={r.id} data-equipment-id={r.id} data-fix={needsYou(r) ? 'count:service-due' : undefined}>
                <Card className={`flex h-full flex-col gap-2 p-4 ${sel ? 'ring-2 ring-brand-600' : ''}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      {selecting ? (
                        <label className="flex min-h-tap items-center gap-2 font-semibold text-ink">
                          <input type="checkbox" className="h-5 w-5" checked={sel} onChange={() => setPicked(sel ? picked.filter((x) => x !== r.id) : [...picked, r.id])} aria-label={`Select ${r.name}`} />
                          <span className="break-words text-ui-lg text-ink">{r.name}</span>
                        </label>
                      ) : (
                        <a href={`?open=${r.id}`} onClick={openInPanel(() => panel.open(r.id))} className="block break-words text-ui-lg font-semibold text-ink hover:underline max-sm:flex max-sm:min-h-tap max-sm:items-center">
                          {r.name}
                        </a>
                      )}
                      {factLine(r) ? <p className="text-ui-sm text-ink">{factLine(r)}</p> : null}
                    </div>
                    {data.fleet ? <StatusChip r={r} /> : r.serviceDue ? <Badge tone="warning">Service due</Badge> : null}
                  </div>
                  {data.fleet && (r.status === 'out_of_service' || r.status === 'needs_attention' || r.status === 'service_due') ? <p className="text-ui-sm font-semibold text-ink">{cardWhy(r.why)}</p> : null}
                  <p className="text-ui-sm text-ink">
                    <span className="font-semibold">{assignedLabel(r)}</span>
                    {r.today ? ` · ${r.today}` : ''}
                  </p>
                  {due ? <p className="text-ui-sm text-ink">{due}</p> : null}
                </Card>
              </li>
            )
          })}
        </ul>
      )}

      {selecting && picked.length > 0 ? (
        <AssignMany
          count={picked.length}
          crews={data.crews}
          onAssign={async (crewId) => {
            const before = data.rows.filter((r) => picked.includes(r.id))
            const ok = await send('/api/equipment/assign-many', 'POST', { ids: picked, crewId: crewId || null })
            if (!ok) return
            const perPiece = Object.fromEntries(before.map((r) => [r.id, { holderId: r.holderId, crewId: r.crewId }]))
            const crew = data.crews.find((c) => c.id === crewId)?.name ?? 'the shop'
            setUndo({ text: `${picked.length} assigned to ${crew}`, perPiece })
            setPicked([])
            setSelecting(false)
            await reload()
          }}
        />
      ) : null}

      <SidePanel open={panel.id === NEW && data.manage} onClose={panel.close} guard={panel.guard} recordKey={NEW} title="Add">
        <EquipmentForm
          data={data}
          submitLabel="Add"
          onCancel={panel.close}
          onSubmit={async (body) => {
            const ok = await send('/api/equipment', 'POST', body)
            if (!ok) return
            toast.success('Added')
            await reload()
            panel.close()
          }}
        />
      </SidePanel>

      <SidePanel open={panel.id === SEVERAL && data.manage} onClose={panel.close} guard={panel.guard} recordKey={SEVERAL} title="Add several">
        <AddSeveral
          onDone={async () => {
            await reload()
            panel.close()
          }}
        />
      </SidePanel>

      <SidePanel
        open={panel.id !== null && panel.id !== NEW && panel.id !== SEVERAL}
        onClose={panel.close}
        guard={panel.guard}
        recordKey={open?.id}
        returnFocusSelector={open ? `[data-equipment-id="${open.id}"] a` : undefined}
        title={open?.name ?? 'Equipment'}
        status={open && data.fleet ? <StatusChip r={open} /> : null}
      >
        {open ? (
          <EquipmentDetail
            key={open.id}
            row={open}
            data={data}
            onChanged={reload}
            onRetired={async () => {
              await reload()
              panel.close()
            }}
          />
        ) : (
          <p className="text-ink">This isn&apos;t in your list.</p>
        )}
      </SidePanel>
    </>
  )
}

function AssignMany({ count, crews, onAssign }: { count: number; crews: Array<{ id: string; name: string }>; onAssign: (crewId: string) => Promise<void> }) {
  const [crew, setCrew] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  return (
    <div className="sticky bottom-20 z-10 flex flex-col gap-2 rounded-ui border border-surface-line bg-surface p-3 text-ink shadow-lg sm:bottom-4 sm:flex-row sm:items-center">
      <span className="font-semibold">{`${count} selected`}</span>
      <Select aria-label="Assign to" value={crew} onChange={(e) => setCrew(e.target.value)} className="sm:flex-1">
        <option value="">The shop</option>
        {crews.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <Button
        loading={busy}
        onClick={async () => {
          setBusy(true)
          await onAssign(crew)
          setBusy(false)
        }}
      >
        Assign
      </Button>
    </div>
  )
}

function AddSeveral({ onDone }: { onDone: () => Promise<void> }) {
  const [text, setText] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        const ok = await send('/api/equipment', 'POST', { several: text })
        setBusy(false)
        if (!ok) return
        const skipped = Array.isArray(ok.skipped) ? (ok.skipped as string[]) : []
        toast.success(`Added ${String(ok.added)}${skipped.length ? `; already there: ${skipped.join(', ')}` : ''}`)
        await onDone()
      }}
    >
      <Field label="One per line" hint="Name, then the kind if you like: “Truck 3, vehicle”. The kind is guessed from the name; change it after.">
        {(p) => <Textarea {...p} rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Truck 3, vehicle\nTrailer B\nMower 2\nPressure washer 03\nLadder 28 ft'} />}
      </Field>
      <PanelActions cancel>
        <Button type="submit" loading={busy} disabled={!text.trim()}>
          Add them
        </Button>
      </PanelActions>
    </form>
  )
}

function EquipmentDetail({ row, data, onChanged, onRetired }: { row: EquipmentRow; data: EquipmentData; onChanged: () => Promise<void>; onRetired: () => Promise<void> }) {
  const url = `/api/equipment/${row.id}`
  const current = row.crewId ? `crew:${row.crewId}` : row.holderId ? `person:${row.holderId}` : ''
  const [target, setTarget] = React.useState(current)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [mode, setMode] = React.useState<'log' | 'problem' | 'edit' | null>(null)
  const [logs, setLogs] = React.useState<LogRow[] | null>(null)
  const loadLogs = React.useCallback(async () => {
    if (!data.fleet) return
    const res = await fetch(`${url}/logs`, { cache: 'no-store' })
    const j = res.ok ? ((await res.json()) as { logs?: LogRow[] }) : null
    setLogs(j?.logs ?? [])
  }, [url, data.fleet])
  React.useEffect(() => {
    void loadLogs()
  }, [loadLogs])
  const afterChange = async () => {
    setMode(null)
    await onChanged()
    await loadLogs()
  }

  const assign = async (value: string, okText: string) => {
    if (busy) return
    setBusy('assign')
    const body = value.startsWith('crew:') ? { crewId: value.slice(5) } : value.startsWith('person:') ? { holderId: value.slice(7) } : { holderId: null, crewId: null }
    const ok = await send(url, 'PATCH', { action: 'assign', ...body })
    setBusy(null)
    if (ok) {
      toast.success(okText)
      await onChanged()
    }
  }

  // Out of service and with a crew: offer a ready stand-in (same kind, in the shop, nothing due). Same assign writer.
  const swap = data.manage && row.status === 'out_of_service' && row.crewId ? swapCandidate(row, data.rows) : null

  return (
    <div className="flex flex-col gap-5 text-ink">
      {data.fleet ? (
        <p className="rounded-ui border border-surface-line bg-surface-subtle p-3 font-semibold text-ink" data-testid="status-why">
          {row.why}
        </p>
      ) : null}

      {swap ? (
        <div className="flex flex-col gap-2 rounded-ui border border-surface-line bg-surface p-3">
          <p className="text-ink">{`${swap.name} is in the shop and ready.`}</p>
          <Button
            loading={busy === 'swap'}
            onClick={async () => {
              setBusy('swap')
              const a = await send(`/api/equipment/${swap.id}`, 'PATCH', { action: 'assign', crewId: row.crewId })
              const b = a ? await send(url, 'PATCH', { action: 'assign', holderId: null, crewId: null }) : null
              setBusy(null)
              if (a && b) {
                toast.success(`${swap.name} is now with ${row.crewName ?? 'the crew'}`)
                await onChanged()
              }
            }}
          >
            {`Swap in ${swap.name}`}
          </Button>
        </div>
      ) : null}

      <div className="panel-facts">
        {row.assetKind ? <PanelFact label="Kind">{ASSET_KIND_LABELS[row.assetKind]}</PanelFact> : row.kind ? <PanelFact label="Type">{row.kind}</PanelFact> : null}
        {row.assetKind && row.kind ? <PanelFact label="Make / model">{row.kind}</PanelFact> : null}
        {row.plate ? <PanelFact label="Plate">{row.plate}</PanelFact> : null}
        {row.vin ? <PanelFact label="VIN">{row.vin}</PanelFact> : null}
        {row.serial ? <PanelFact label="Serial number">{row.serial}</PanelFact> : null}
        {row.odometer !== null && kindFields(row.assetKind).includes('odometer') ? <PanelFact label="Odometer">{`${row.odometer.toLocaleString('en-US')} mi`}</PanelFact> : null}
        {row.hourMeter !== null && kindFields(row.assetKind).includes('hourMeter') ? <PanelFact label="Hour meter">{`${fmt(row.hourMeter)} h`}</PanelFact> : null}
        {row.due.map((d) => (
          <PanelFact key={d.item + d.by} label={d.item === 'service' ? 'Service' : d.item === 'registration' ? 'Registration' : 'Insurance' /* roofing-ok: vehicle insurance expiry, not a claim */}>
            {d.text}
          </PanelFact>
        ))}
        {row.lastServicedOn ? <PanelFact label="Last serviced">{ymdLabel(row.lastServicedOn, { weekday: true })}</PanelFact> : null}
        {row.serviceAssigneeName ? <PanelFact label="Service task goes to">{row.serviceAssigneeName}</PanelFact> : null}
        {row.today ? <PanelFact label="Today">{row.today}</PanelFact> : null}
        {row.notes ? (
          <div className="sm:col-span-2">
            <PanelFact label="Notes">
              <span className="whitespace-pre-wrap font-normal">{row.notes}</span>
            </PanelFact>
          </div>
        ) : null}
      </div>

      {data.manage ? (
        <section aria-labelledby={`hand-${row.id}`} className="flex flex-col gap-2">
          <h3 id={`hand-${row.id}`} className="font-semibold text-ink">
            Assigned to
          </h3>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select aria-label="Assigned to" value={target} onChange={(e) => setTarget(e.target.value)} className="sm:flex-1">
              <option value="">The shop</option>
              {data.fleet && data.crews.length > 0 ? (
                <optgroup label="Crews">
                  {data.crews.map((c) => (
                    <option key={c.id} value={`crew:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              <optgroup label="People">
                {data.people.map((p) => (
                  <option key={p.id} value={`person:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            </Select>
            <Button variant="secondary" loading={busy === 'assign'} disabled={current === target} onClick={() => void assign(target, target ? 'Assigned' : 'Back in the shop')}>
              Save
            </Button>
          </div>
        </section>
      ) : null}

      {row.openProblems.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className="font-semibold text-ink">Open problems</h3>
          {row.openProblems.map((p) => (
            <p key={p.id} className={`font-semibold ${p.canUse ? 'text-amber-900' : 'text-red-800'}`}>
              {`${p.canUse ? 'Can be used' : 'Can’t be used'}: ${p.note || 'no note'}${p.reportedBy ? ` — ${p.reportedBy}` : ''}, ${ymdLabel(p.loggedOn, { weekday: true })}`}
            </p>
          ))}
        </section>
      ) : null}

      {data.fleet ? (
        <div className="flex flex-wrap gap-2">
          {data.manage ? (
            <Button onClick={() => setMode(mode === 'log' ? null : 'log')} aria-pressed={mode === 'log'}>
              Log
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setMode(mode === 'problem' ? null : 'problem')} aria-pressed={mode === 'problem'}>
            Something’s wrong
          </Button>
          {data.manage ? (
            <Button variant="ghost" onClick={() => setMode(mode === 'edit' ? null : 'edit')} aria-pressed={mode === 'edit'}>
              Edit details
            </Button>
          ) : null}
        </div>
      ) : data.manage ? (
        <Button variant="ghost" className="self-start" onClick={() => setMode(mode === 'edit' ? null : 'edit')}>
          Edit details
        </Button>
      ) : null}

      {mode === 'log' ? <LogForm row={row} onSaved={afterChange} /> : null}
      {mode === 'problem' ? <ProblemForm row={row} onSaved={afterChange} /> : null}
      {mode === 'edit' ? (
        <section className="flex flex-col gap-3">
          <EquipmentForm
            data={data}
            row={row}
            submitLabel="Save changes"
            onCancel={() => setMode(null)}
            onSubmit={async (body) => {
              const ok = await send(url, 'PATCH', { action: 'update', ...body })
              if (ok) {
                toast.success('Saved')
                setMode(null)
                await onChanged()
              }
            }}
          />
          <Button
            variant="secondary"
            loading={busy === 'retire'}
            onClick={async () => {
              const yes = await confirmDialog({ title: `Retire ${row.name}?`, description: 'Sold, scrapped or gone: it leaves every list and count and stops making tasks. Its history is kept.', confirmLabel: 'Retire', cancelLabel: 'Keep it', destructive: true })
              if (!yes) return
              setBusy('retire')
              const ok = await send(url, 'PATCH', { action: 'retire' })
              setBusy(null)
              if (ok) {
                toast.success('Retired')
                await onRetired()
              }
            }}
          >
            Retire (sold or gone)
          </Button>
        </section>
      ) : null}

      {data.fleet ? (
        <section className="flex flex-col gap-2">
          <h3 className="font-semibold text-ink">History</h3>
          {logs === null ? (
            <p className="text-ink">Loading…</p>
          ) : logs.length === 0 ? (
            <p className="text-ink">Nothing logged yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-surface-line rounded-ui border border-surface-line">
              {logs.map((l) => (
                <li key={l.id} className="flex flex-col gap-0.5 p-3 text-ink">
                  <span className="flex flex-wrap justify-between gap-2">
                    <span className="font-semibold">
                      {l.kind === 'problem' ? (l.canUse === false ? 'Problem — can’t be used' : 'Problem') : LOG_KIND_LABELS[l.kind]}
                      {l.kind === 'problem' && l.resolvedAt ? ' · fixed' : ''}
                    </span>
                    <span className="text-ui-sm">{ymdLabel(l.loggedOn, { weekday: true })}</span>
                  </span>
                  {l.note ? <span className="break-words text-ui-sm">{l.note}</span> : null}
                  {l.hasPhoto ? (
                    <a href={`/api/equipment/${row.id}/photo?log=${l.id}`} target="_blank" rel="noopener noreferrer" className="text-ui-sm font-semibold text-ink underline">
                      See the photo
                    </a>
                  ) : null}
                  {l.meter !== null || l.by ? <span className="text-ui-sm">{[l.meter !== null ? `${fmt(l.meter).toLocaleString('en-US')} ${meterOf(row.assetKind) === 'hours' ? 'h' : 'mi'}` : null, l.by].filter(Boolean).join(' · ')}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  )
}

function LogForm({ row, onSaved }: { row: EquipmentRow; onSaved: () => Promise<void> }) {
  const [kind, setKind] = React.useState<LogKind>(row.openProblems.length > 0 ? 'repair' : 'service')
  const [day, setDay] = React.useState('')
  const [meter, setMeter] = React.useState('')
  const [note, setNote] = React.useState('')
  const [resolves, setResolves] = React.useState<string[]>(row.openProblems.length === 1 ? [row.openProblems[0].id] : [])
  const [saving, setSaving] = React.useState(false)
  // One id per open form: a double tap saves once.
  const [id] = React.useState(() => crypto.randomUUID())
  const unit = meterOf(row.assetKind)
  return (
    <form
      className="flex flex-col gap-3 rounded-ui border border-surface-line bg-surface p-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        const ok = await send(`/api/equipment/${row.id}/logs`, 'POST', { id, kind, loggedOn: day || null, meter: meter || null, note, resolves: kind === 'repair' ? resolves : [] })
        setSaving(false)
        if (ok) {
          toast.success(kind === 'service' ? 'Service logged; the next one is set' : 'Logged')
          await onSaved()
        }
      }}
    >
      <div role="group" aria-label="What was done" className="grid grid-cols-3 gap-2">
        {LOG_KINDS.map((k) => (
          <Button key={k} type="button" size="sm" variant={kind === k ? 'primary' : 'secondary'} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {LOG_KIND_LABELS[k]}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Day" hint="Empty = today">
          {(p) => <Input {...p} type="date" value={day} onChange={(e) => setDay(e.target.value)} />}
        </Field>
        {unit ? <Field label={unit === 'miles' ? 'Odometer (optional)' : 'Hour meter (optional)'}>{(p) => <Input {...p} inputMode="decimal" value={meter} onChange={(e) => setMeter(e.target.value.replace(/[^0-9.]/g, ''))} />}</Field> : null}
      </div>
      <Field label="Note (optional)">
        {(p) => <Input {...p} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'service' ? 'Oil and filter' : kind === 'repair' ? 'Replaced brake pads' : ''} />}
      </Field>
      {kind === 'repair' && row.openProblems.length > 0 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="font-semibold text-ink">This fixes</legend>
          {row.openProblems.map((p) => (
            <label key={p.id} className="flex min-h-tap items-center gap-2 text-ink">
              <input type="checkbox" className="h-5 w-5" checked={resolves.includes(p.id)} onChange={() => setResolves(resolves.includes(p.id) ? resolves.filter((x) => x !== p.id) : [...resolves, p.id])} />
              {p.note || 'Reported problem'}
            </label>
          ))}
        </fieldset>
      ) : null}
      <PanelActions>
        <Button type="submit" loading={saving}>
          Save
        </Button>
      </PanelActions>
    </form>
  )
}

function ProblemForm({ row, onSaved }: { row: EquipmentRow; onSaved: () => Promise<void> }) {
  const [canUse, setCanUse] = React.useState<boolean | null>(null)
  const [note, setNote] = React.useState('')
  const [photo, setPhoto] = React.useState<File | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [id] = React.useState(() => crypto.randomUUID())
  return (
    <form
      className="flex flex-col gap-3 rounded-ui border border-surface-line bg-surface p-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving || canUse === null) return
        setSaving(true)
        // The picture first (its path is fixed by the problem id); a failed upload still sends the problem, without it.
        const withPhoto = photo ? await uploadProblemPhoto(row.id, id, photo) : false
        if (photo && !withPhoto) toast.error('The photo didn’t upload. The problem is sent without it.')
        const ok = await send(`/api/equipment/${row.id}`, 'PATCH', { action: 'problem', id, canUse, note, photo: withPhoto })
        setSaving(false)
        if (ok && withPhoto && ok.photo !== true) toast.error('The photo didn’t save (an image up to 15 MB). The problem is sent.')
        if (ok) {
          toast.success('Sent. A task went to the fleet person.')
          await onSaved()
        }
      }}
    >
      <Field label="What’s wrong">{(p) => <Input {...p} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Brakes squeal" />}</Field>
      <FileDropZone multiple={false} accept="image/*" compact label={photo ? `✓ ${photo.name}` : 'Add a photo (optional): drop it here or tap'} onFiles={(f) => setPhoto(f[0] ?? null)} />
      <p className="font-semibold text-ink">Can it still be used?</p>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant={canUse === true ? 'primary' : 'secondary'} aria-pressed={canUse === true} onClick={() => setCanUse(true)}>
          Yes
        </Button>
        <Button type="button" variant={canUse === false ? 'primary' : 'secondary'} aria-pressed={canUse === false} onClick={() => setCanUse(false)}>
          No
        </Button>
      </div>
      <PanelActions>
        <Button type="submit" loading={saving} disabled={canUse === null}>
          Send
        </Button>
      </PanelActions>
    </form>
  )
}

/** Register → straight to storage (signed upload, the files bucket). True when the picture is up. */
async function uploadProblemPhoto(equipmentId: string, problemId: string, file: File): Promise<boolean> {
  try {
    const res = await fetch(`/api/equipment/${equipmentId}/photo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ problemId }) })
    if (!res.ok) return false
    const reg = (await res.json()) as { storagePath: string; bucket: string; signedUploadToken: string }
    const [{ shrinkFileForUpload }, { uploadToSignedUrl }] = await Promise.all([import('@/lib/photo-shrink'), import('@/lib/supabase/client')])
    const blob = await shrinkFileForUpload(file)
    const { error } = await uploadToSignedUrl(reg.bucket, reg.storagePath, reg.signedUploadToken, blob, { contentType: blob.type || 'image/jpeg' })
    return !error
  } catch {
    return false
  }
}

function EquipmentForm({ data, row, submitLabel, onSubmit, onCancel }: { data: EquipmentData; row?: EquipmentRow; submitLabel: string; onSubmit: (body: Record<string, unknown>) => Promise<void>; onCancel?: () => void }) {
  const [name, setName] = React.useState(row?.name ?? '')
  const [assetKind, setAssetKind] = React.useState<AssetKind | ''>(row?.assetKind ?? '')
  const [kind, setKind] = React.useState(row?.kind ?? '')
  const [serial, setSerial] = React.useState(row?.serial ?? '')
  const [notes, setNotes] = React.useState(row?.notes ?? '')
  const [target, setTarget] = React.useState('')
  const [every, setEvery] = React.useState(row?.serviceEveryDays ? String(row.serviceEveryDays) : '')
  const [due, setDue] = React.useState(row?.serviceDueOn ?? '')
  const [assignee, setAssignee] = React.useState(row?.serviceAssigneeId ?? '')
  const [f, setF] = React.useState<Record<string, string>>({
    plate: row?.plate ?? '',
    vin: row?.vin ?? '',
    registrationExpiresOn: row?.registrationExpiresOn ?? '',
    insuranceExpiresOn: row?.insuranceExpiresOn ?? '',
    odometer: row?.odometer != null ? String(row.odometer) : '',
    hourMeter: row?.hourMeter != null ? String(row.hourMeter) : '',
    serviceEveryMiles: row?.serviceEveryMiles != null ? String(row.serviceEveryMiles) : '',
    serviceEveryHours: row?.serviceEveryHours != null ? String(row.serviceEveryHours) : '',
  })
  const [machine, setMachine] = React.useState(row?.machineItemId ?? '')
  const [saving, setSaving] = React.useState(false)
  const fields = kindFields(assetKind || null)
  const set = (k: string, numeric = false) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: numeric ? e.target.value.replace(/[^0-9.]/g, '') : e.target.value })
  const fleetBody = () => {
    if (!data.fleet) return {}
    const out: Record<string, unknown> = { assetKind: assetKind || null }
    for (const k of fields) out[k] = f[k] || null
    if (assetKind === 'machine') out.machineItemId = machine || null
    return out
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        try {
          const assign = target.startsWith('crew:') ? { crewId: target.slice(5) } : target.startsWith('person:') ? { holderId: target.slice(7) } : {}
          await onSubmit({ name, kind, serial, notes, ...(row ? {} : assign), ...fleetBody(), serviceEveryDays: every ? Number(every) : null, serviceDueOn: due || null, serviceAssigneeId: assignee || null })
        } finally {
          setSaving(false)
        }
      }}
    >
      <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder="Truck 3" />}</Field>
      {data.fleet ? (
        <div role="group" aria-label="Kind" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ASSET_KINDS.map((k) => (
            <Button key={k} type="button" size="sm" variant={assetKind === k ? 'primary' : 'secondary'} aria-pressed={assetKind === k} onClick={() => setAssetKind(assetKind === k ? '' : k)}>
              {ASSET_KIND_LABELS[k]}
            </Button>
          ))}
        </div>
      ) : null}
      <Field label={data.fleet ? 'Make / model (optional)' : 'Type (optional)'}>
        {(p) => <Input {...p} value={kind} onChange={(e) => setKind(e.target.value)} maxLength={60} placeholder={assetKind === 'vehicle' ? 'Ford F-250' : 'Mower, trailer, ladder'} />}
      </Field>
      {fields.includes('plate') ? <Field label="Plate">{(p) => <Input {...p} value={f.plate} onChange={set('plate')} maxLength={20} />}</Field> : null}
      {fields.includes('vin') ? <Field label="VIN">{(p) => <Input {...p} value={f.vin} onChange={set('vin')} maxLength={40} />}</Field> : null}
      {fields.includes('registrationExpiresOn') ? <Field label="Registration expires">{(p) => <Input {...p} type="date" value={f.registrationExpiresOn} onChange={set('registrationExpiresOn')} />}</Field> : null}
      {fields.includes('insuranceExpiresOn') ? <Field label={'Insurance expires' /* roofing-ok: vehicle insurance expiry, not a claim */}>{(p) => <Input {...p} type="date" value={f.insuranceExpiresOn} onChange={set('insuranceExpiresOn')} />}</Field> : null}
      {fields.includes('odometer') ? <Field label="Odometer (miles)">{(p) => <Input {...p} inputMode="numeric" value={f.odometer} onChange={set('odometer', true)} />}</Field> : null}
      {fields.includes('hourMeter') ? <Field label="Hour meter">{(p) => <Input {...p} inputMode="decimal" value={f.hourMeter} onChange={set('hourMeter', true)} />}</Field> : null}
      {assetKind === 'machine' && data.machines.length > 0 ? (
        <Field label="Machine on the stop list (optional)" hint="Links it to the machines a stop needs, so the crew page can say what’s missing.">
          {(p) => (
            <Select {...p} value={machine} onChange={(e) => setMachine(e.target.value)}>
              <option value="">None</option>
              {data.machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {!row ? (
        <Field label="Assigned to">
          {(p) => (
            <Select {...p} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">The shop</option>
              {data.fleet && data.crews.length > 0 ? (
                <optgroup label="Crews">
                  {data.crews.map((c) => (
                    <option key={c.id} value={`crew:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              <optgroup label="People">
                {data.people.map((x) => (
                  <option key={x.id} value={`person:${x.id}`}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            </Select>
          )}
        </Field>
      ) : null}
      <h3 className="pt-2 font-semibold text-ink">Service (whichever comes first)</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Every (days)">{(p) => <Input {...p} value={every} onChange={(e) => setEvery(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" placeholder="90" />}</Field>
        {fields.includes('serviceEveryMiles') ? <Field label="Every (miles)">{(p) => <Input {...p} inputMode="numeric" value={f.serviceEveryMiles} onChange={set('serviceEveryMiles', true)} placeholder="5000" />}</Field> : null}
        {fields.includes('serviceEveryHours') ? <Field label="Every (hours)">{(p) => <Input {...p} inputMode="numeric" value={f.serviceEveryHours} onChange={set('serviceEveryHours', true)} placeholder="50" />}</Field> : null}
        <Field label="Next service day (optional)">{(p) => <Input {...p} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
      </div>
      <Field label="Service task goes to" hint="Empty: you. Problems and papers with no one set go to the fleet person in Settings.">
        {(p) => (
          <Select {...p} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Me</option>
            {data.people.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {!data.fleet || assetKind !== 'vehicle' ? <Field label="Serial number (optional)">{(p) => <Input {...p} value={serial} onChange={(e) => setSerial(e.target.value)} maxLength={120} />}</Field> : null}
      <Field label="Notes (optional)">{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}</Field>
      <PanelActions cancel={onCancel}>
        <Button type="submit" loading={saving} disabled={!name.trim()}>
          {submitLabel}
        </Button>
      </PanelActions>
    </form>
  )
}
