'use client'

/**
 * Equipment: the list, and one piece in the side panel. Managers (owner / admin / operations) add, hand out, set service and mark
 * it done; everyone else sees only what is assigned to them, read-only. Every change goes through PATCH /api/equipment/<id>
 * (one audited writer each, lib/equipment-db.ts).
 */
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { PanelFact, SidePanel, openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import type { EquipmentRow } from '@/lib/equipment-db'
import { ymdLabel } from '@/lib/ymd-label'

export type EquipmentData = { ready: boolean; rows: EquipmentRow[]; today?: string; manage: boolean; people: Array<{ id: string; name: string }> }

const NEW = 'new'
type Filter = 'all' | 'due' | 'shop'

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Record<string, unknown> | null> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    toast.error(typeof json.error === 'string' ? json.error : 'Could not save. Try again.')
    return null
  }
  return json
}

function serviceLine(r: EquipmentRow): string | null {
  if (!r.serviceDueOn) return null
  return `${r.serviceDue ? 'Service due' : 'Next service'} ${ymdLabel(r.serviceDueOn, { weekday: true })}${r.serviceEveryDays ? ` · every ${r.serviceEveryDays} days` : ''}`
}

export function EquipmentScreen({ initial }: { initial: EquipmentData }) {
  const [data, setData] = React.useState(initial)
  const [filter, setFilter] = React.useState<Filter>('all')
  const panel = useSidePanelUrl()

  const reload = React.useCallback(async () => {
    const res = await fetch('/api/equipment', { cache: 'no-store' })
    if (res.ok) setData((await res.json()) as EquipmentData)
  }, [])

  const rows = data.rows.filter((r) => (filter === 'due' ? r.serviceDue : filter === 'shop' ? !r.holderId : true))
  const open = panel.id && panel.id !== NEW ? data.rows.find((r) => r.id === panel.id) ?? null : null
  const dueCount = data.rows.filter((r) => r.serviceDue).length

  if (!data.ready) {
    return (
      <>
        <PageHeader title="Equipment" />
        <EmptyState title="Almost ready" body="Equipment needs a database update that has not been applied yet. Ask the office to apply it." />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Equipment"
        subtitle={data.manage ? 'Who has what, and when it needs service' : 'Equipment assigned to you'}
        primary={data.manage ? <Button onClick={() => panel.open(NEW)}>Add equipment</Button> : undefined}
      />
      {data.manage && data.rows.length > 0 ? (
        <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-2">
          {([['all', `All (${data.rows.length})`], ['due', `Service due (${dueCount})`], ['shop', 'In the shop']] as const).map(([key, label]) => (
            <Button key={key} size="sm" variant={filter === key ? 'primary' : 'secondary'} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </Button>
          ))}
        </div>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          title={data.rows.length === 0 ? (data.manage ? 'No equipment yet' : 'Nothing is assigned to you') : 'Nothing here'}
          body={data.rows.length === 0 && data.manage ? 'Add your mowers, trailers, ladders and tools to track who has them and when they need service.' : undefined}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.id} data-equipment-id={r.id}>
              <a
                href={`?open=${r.id}`}
                onClick={openInPanel(() => panel.open(r.id))}
                className="flex min-h-tap flex-col gap-1 rounded-ui border border-surface-line bg-surface p-3 text-ink hover:bg-surface-subtle sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="min-w-0">
                  <span className="block break-words font-semibold">{r.name}</span>
                  <span className="block text-ui-sm text-ink">{[r.kind, r.holderName ?? 'In the shop'].filter(Boolean).join(' · ')}</span>
                </span>
                {r.serviceDueOn ? <Badge tone={r.serviceDue ? 'warning' : 'neutral'}>{serviceLine(r)}</Badge> : null}
              </a>
            </li>
          ))}
        </ul>
      )}

      <SidePanel
        open={panel.id === NEW && data.manage}
        onClose={panel.close}
        guard={panel.guard}
        recordKey={NEW}
        title="Add equipment"
      >
        <EquipmentForm
          people={data.people}
          submitLabel="Add equipment"
          onSubmit={async (body) => {
            const ok = await send('/api/equipment', 'POST', body)
            if (!ok) return
            toast.success('Equipment added')
            await reload()
            panel.close()
          }}
        />
      </SidePanel>

      <SidePanel
        open={panel.id !== null && panel.id !== NEW}
        onClose={panel.close}
        guard={panel.guard}
        recordKey={open?.id}
        returnFocusSelector={open ? `[data-equipment-id="${open.id}"] a` : undefined}
        title={open?.name ?? 'Equipment'}
        status={open?.serviceDue ? <Badge tone="warning">Service due</Badge> : null}
      >
        {open ? <EquipmentDetail key={open.id} row={open} data={data} onChanged={reload} onRetired={async () => { await reload(); panel.close() }} /> : <p className="text-ink">This equipment isn&apos;t in your list.</p>}
      </SidePanel>
    </>
  )
}

function EquipmentDetail({ row, data, onChanged, onRetired }: { row: EquipmentRow; data: EquipmentData; onChanged: () => Promise<void>; onRetired: () => Promise<void> }) {
  const url = `/api/equipment/${row.id}`
  const [holder, setHolder] = React.useState(row.holderId ?? '')
  const [busy, setBusy] = React.useState<string | null>(null)
  const run = async (key: string, body: Record<string, unknown>, done: string) => {
    if (busy) return
    setBusy(key)
    try {
      const ok = await send(url, 'PATCH', body)
      if (ok) {
        toast.success(done)
        await onChanged()
      }
    } finally {
      setBusy(null)
    }
  }

  const facts = (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <PanelFact label="Who has it">{row.holderName ?? 'In the shop'}</PanelFact>
      {row.kind ? <PanelFact label="Type">{row.kind}</PanelFact> : null}
      {row.serial ? <PanelFact label="Serial number">{row.serial}</PanelFact> : null}
      {row.serviceDueOn ? <PanelFact label={row.serviceDue ? 'Service due' : 'Next service'}>{ymdLabel(row.serviceDueOn, { weekday: true })}</PanelFact> : null}
      {row.lastServicedOn ? <PanelFact label="Last serviced">{ymdLabel(row.lastServicedOn, { weekday: true })}</PanelFact> : null}
      {row.serviceAssigneeName ? <PanelFact label="Service task goes to">{row.serviceAssigneeName}</PanelFact> : null}
      {row.notes ? <div className="sm:col-span-2"><PanelFact label="Notes"><span className="whitespace-pre-wrap font-normal">{row.notes}</span></PanelFact></div> : null}
    </div>
  )
  if (!data.manage) return facts

  return (
    <div className="flex flex-col gap-6">
      {facts}
      <section aria-labelledby={`hand-${row.id}`} className="flex flex-col gap-2">
        <h3 id={`hand-${row.id}`} className="font-semibold text-theme-heading">Hand it to</h3>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Select aria-label="Who has it" value={holder} onChange={(e) => setHolder(e.target.value)} className="sm:flex-1">
            <option value="">In the shop</option>
            {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button variant="secondary" loading={busy === 'assign'} disabled={(row.holderId ?? '') === holder} onClick={() => void run('assign', { action: 'assign', holderId: holder || null }, holder ? 'Handed over' : 'Back in the shop')}>
            Save
          </Button>
        </div>
      </section>
      {row.serviceDueOn ? (
        <section className="flex flex-col gap-2">
          <Button loading={busy === 'serviced'} onClick={() => void run('serviced', { action: 'serviced' }, 'Marked serviced')}>Mark serviced today</Button>
          <p className="text-ui-sm text-ink">{row.serviceEveryDays ? `The next service moves to ${row.serviceEveryDays} days from today.` : 'This clears the service date. Set a new one below if needed.'}</p>
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <h3 className="font-semibold text-theme-heading">Details and service</h3>
        <EquipmentForm
          people={data.people}
          row={row}
          submitLabel="Save changes"
          onSubmit={async (body) => {
            const ok = await send(url, 'PATCH', { action: 'update', ...body })
            if (ok) {
              toast.success('Saved')
              await onChanged()
            }
          }}
        />
      </section>
      <Button
        variant="secondary"
        loading={busy === 'retire'}
        onClick={async () => {
          const yes = await confirmDialog({ title: `Retire ${row.name}?`, description: 'It leaves the list and stops making service tasks. Nothing is deleted.', confirmLabel: 'Retire', cancelLabel: 'Keep it', destructive: true })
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
        Retire this equipment
      </Button>
    </div>
  )
}

function EquipmentForm({ people, row, submitLabel, onSubmit }: { people: Array<{ id: string; name: string }>; row?: EquipmentRow; submitLabel: string; onSubmit: (body: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = React.useState(row?.name ?? '')
  const [kind, setKind] = React.useState(row?.kind ?? '')
  const [serial, setSerial] = React.useState(row?.serial ?? '')
  const [notes, setNotes] = React.useState(row?.notes ?? '')
  const [holder, setHolder] = React.useState('')
  const [every, setEvery] = React.useState(row?.serviceEveryDays ? String(row.serviceEveryDays) : '')
  const [due, setDue] = React.useState(row?.serviceDueOn ?? '')
  const [assignee, setAssignee] = React.useState(row?.serviceAssigneeId ?? '')
  const [saving, setSaving] = React.useState(false)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        try {
          await onSubmit({
            name,
            kind,
            serial,
            notes,
            ...(row ? {} : { holderId: holder || null }),
            serviceEveryDays: every ? Number(every) : null,
            serviceDueOn: due || null,
            serviceAssigneeId: assignee || null,
          })
        } finally {
          setSaving(false)
        }
      }}
    >
      <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder="Zero-turn mower #2" />}</Field>
      <Field label="Type (optional)">{(p) => <Input {...p} value={kind} onChange={(e) => setKind(e.target.value)} maxLength={60} placeholder="Mower, trailer, ladder" />}</Field>
      <Field label="Serial number (optional)">{(p) => <Input {...p} value={serial} onChange={(e) => setSerial(e.target.value)} maxLength={120} />}</Field>
      {row ? null : (
        <Field label="Who has it">
          {(p) => (
            <Select {...p} value={holder} onChange={(e) => setHolder(e.target.value)}>
              <option value="">In the shop</option>
              {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          )}
        </Field>
      )}
      <Field label="Service every (days, optional)" hint="Leave empty for no repeating service.">
        {(p) => <Input {...p} value={every} onChange={(e) => setEvery(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" placeholder="90" />}
      </Field>
      <Field label="Next service day (optional)" hint="Empty with a repeat: the first service is that many days from today.">
        {(p) => <Input {...p} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}
      </Field>
      <Field label="Service task goes to" hint="When service is due, a task lands in their Tasks. Empty: you.">
        {(p) => (
          <Select {...p} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Me</option>
            {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Notes (optional)">{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}</Field>
      <Button type="submit" loading={saving} disabled={!name.trim()}>{submitLabel}</Button>
    </form>
  )
}
