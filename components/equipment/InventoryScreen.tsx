'use client'

/**
 * Inventory (managers only): items with a counted amount and a low-stock level. One item in the side panel: Count (with the count
 * you saw, so two people counting at once never overwrite each other), Details, History (who, when, old → new) and Restock (a list
 * to copy to the vendor, plus one Task to place it; no purchase order until shop-stock POs exist). No money is shown.
 */
import * as React from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, Input, Select, Textarea } from '@/components/ui/field'
import { PageHeader } from '@/components/ui/page-header'
import { PanelActions, PanelFact, SidePanel, openInPanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import type { CountChange, InventoryRow } from '@/lib/inventory-db'

export type InventoryData = { ready: boolean; rows: InventoryRow[]; vendors: Array<{ id: string; name: string }> }

const NEW = 'new'
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''))

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Record<string, unknown> | null> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    toast.error(typeof json.error === 'string' ? json.error : 'Could not save. Try again.')
    return null
  }
  return json
}

export function InventoryScreen({ initial }: { initial: InventoryData }) {
  const [data, setData] = React.useState(initial)
  const [lowOnly, setLowOnly] = React.useState(false)
  const panel = useSidePanelUrl()
  const reload = React.useCallback(async () => {
    const res = await fetch('/api/inventory', { cache: 'no-store' })
    if (res.ok) {
      setData((await res.json()) as InventoryData)
    }
  }, [])
  const lowCount = data.rows.filter((r) => r.low).length
  const rows = lowOnly ? data.rows.filter((r) => r.low) : data.rows
  const open = panel.id && panel.id !== NEW ? data.rows.find((r) => r.id === panel.id) ?? null : null

  if (!data.ready) {
    return (
      <>
        <PageHeader title="Inventory" />
        <EmptyState title="Almost ready" body="Inventory needs a database update that has not been applied yet. Ask the office to apply it." />
      </>
    )
  }

  return (
    <>
      <PageHeader title="Inventory" subtitle="Counted by hand. Low stock shows on Today." primary={<Button onClick={() => panel.open(NEW)}>Add item</Button>} />
      {data.rows.length > 0 ? (
        <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-2">
          <Button size="sm" variant={!lowOnly ? 'primary' : 'secondary'} aria-pressed={!lowOnly} onClick={() => setLowOnly(false)}>All ({data.rows.length})</Button>
          <Button size="sm" variant={lowOnly ? 'primary' : 'secondary'} aria-pressed={lowOnly} onClick={() => setLowOnly(true)}>Low stock ({lowCount})</Button>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState title={data.rows.length === 0 ? 'No items yet' : 'Nothing is low'} body={data.rows.length === 0 ? 'Add what you keep on the shelf (fertilizer, line, filters) with how many you have and when it counts as low.' : undefined} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.id} data-item-id={r.id} data-fix={r.low ? 'count:low-stock' : undefined}>
              <a
                href={`?open=${r.id}`}
                onClick={openInPanel(() => panel.open(r.id))}
                className="flex min-h-tap items-center justify-between gap-3 rounded-ui border border-surface-line bg-surface p-3 text-ink hover:bg-surface-subtle"
              >
                <span className="min-w-0">
                  <span className="block break-words font-semibold">{r.name}</span>
                  <span className="block text-ui-sm text-ink">{r.defaultVendorName ?? 'No usual vendor'}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-semibold">{fmt(r.onHand)} {r.unit}</span>
                  {r.low ? <Badge tone="warning">Low</Badge> : null}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <SidePanel open={panel.id === NEW} onClose={panel.close} guard={panel.guard} recordKey={NEW} title="Add item">
        <ItemForm
          vendors={data.vendors}
          create
          submitLabel="Add item"
          onSubmit={async (body) => {
            const ok = await send('/api/inventory', 'POST', body)
            if (!ok) return
            toast.success('Item added')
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
        returnFocusSelector={open ? `[data-item-id="${open.id}"] a` : undefined}
        title={open?.name ?? 'Item'}
        status={open?.low ? <Badge tone="warning">Low stock</Badge> : null}
        tab={panel.tab}
        onTabChange={panel.setTab}
        tabs={
          open
            ? [
                { value: 'count', label: 'Count', content: <CountTab key={`c-${open.id}-${open.onHand}`} row={open} onChanged={reload} /> },
                { value: 'restock', label: 'Restock', content: <RestockTab key={`o-${open.id}`} row={open} data={data} /> },
                { value: 'details', label: 'Details', content: <DetailsTab key={`d-${open.id}`} row={open} vendors={data.vendors} onChanged={reload} onRetired={async () => { await reload(); panel.close() }} /> },
                { value: 'history', label: 'History', content: <HistoryTab key={`h-${open.id}-${open.onHand}`} id={open.id} unit={open.unit} /> },
              ]
            : undefined
        }
      >
        <p className="text-ink">This item isn&apos;t in your list.</p>
      </SidePanel>
    </>
  )
}

function CountTab({ row, onChanged }: { row: InventoryRow; onChanged: () => Promise<void> }) {
  const [count, setCount] = React.useState(fmt(row.onHand))
  const [note, setNote] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        try {
          const ok = await send(`/api/inventory/${row.id}`, 'PATCH', { action: 'count', count, expected: row.onHand, note })
          if (ok) {
            toast.success(ok.changed ? 'Count saved' : 'Same count, nothing changed')
            await onChanged()
          }
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className="panel-facts">
        <PanelFact label="On hand now">{fmt(row.onHand)} {row.unit}</PanelFact>
        <PanelFact label="Low at">{row.lowAt === null ? 'Not set' : `${fmt(row.lowAt)} ${row.unit}`}</PanelFact>
      </div>
      <Field label={`New count (${row.unit})`}>{(p) => <Input {...p} value={count} onChange={(e) => setCount(e.target.value)} inputMode="decimal" required />}</Field>
      <Field label="Note (optional)">{(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Shelf count" />}</Field>
      <PanelActions>
        <Button type="submit" loading={saving}>Save count</Button>
      </PanelActions>
    </form>
  )
}

function RestockTab({ row, data }: { row: InventoryRow; data: InventoryData }) {
  const [vendorId, setVendorId] = React.useState(row.defaultVendorId ?? '')
  const [made, setMade] = React.useState<{ text: string; taskId: string | null } | null>(null)
  const [saving, setSaving] = React.useState(false)
  // This item, plus the other low items that usually come from the same vendor: one list, ticked by default.
  const candidates = data.rows.filter((r) => r.id === row.id || (r.low && vendorId && r.defaultVendorId === vendorId))
  const [picked, setPicked] = React.useState<Record<string, string>>(() => ({ [row.id]: fmt(row.orderQty) }))
  React.useEffect(() => {
    setPicked((p) => {
      const next = { ...p }
      for (const r of candidates) if (next[r.id] === undefined && r.id !== row.id) next[r.id] = fmt(r.orderQty)
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendorId])

  if (made) {
    return (
      <div className="flex flex-col gap-3 text-ink">
        <p className="font-semibold">{made.taskId ? 'Restock list ready. A task to place the order is in your Tasks.' : 'Restock list ready.'}</p>
        <pre className="whitespace-pre-wrap break-words rounded-ui border border-surface-line bg-surface p-3 font-sans text-ink">{made.text}</pre>
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(made.text)
              toast.success('Copied')
            } catch {
              toast.error('Could not copy. Select the text and copy it.')
            }
          }}
        >
          Copy list
        </Button>
        <Button variant="secondary" onClick={() => setMade(null)}>Back</Button>
      </div>
    )
  }
  const chosen = candidates.filter((r) => picked[r.id] !== undefined && picked[r.id] !== '__off')
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        try {
          const ok = await send(`/api/inventory/${row.id}/restock`, 'POST', { vendorId: vendorId || null, items: chosen.map((r) => ({ id: r.id, quantity: picked[r.id] })) })
          if (ok && typeof ok.text === 'string') setMade({ text: ok.text, taskId: typeof ok.taskId === 'string' ? ok.taskId : null })
        } finally {
          setSaving(false)
        }
      }}
    >
      <p className="text-ui-sm text-ink">Makes a list to send your vendor and a task to place the order. Purchase orders for shop stock are coming.</p>
      <Field label="Vendor">
        {(p) => (
          <Select {...p} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">No vendor</option>
            {data.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </Select>
        )}
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-ui-sm font-semibold text-ink">Items</legend>
        {candidates.map((r) => {
          const on = picked[r.id] !== undefined && picked[r.id] !== '__off'
          return (
            <div key={r.id} className="flex items-center gap-2 rounded-ui border border-surface-line bg-surface p-2">
              <label className="flex min-h-tap min-w-0 flex-1 items-center gap-2 text-ink">
                <Checkbox
                  checked={on}
                  disabled={r.id === row.id}
                  onChange={(e) => {
                    const v = e.target.checked
                    setPicked((p) => ({ ...p, [r.id]: v ? fmt(r.orderQty) : '__off' }))
                  }}
                />
                <span className="min-w-0 break-words">{r.name}</span>
              </label>
              <Input aria-label={`Amount of ${r.name}`} className="w-24" inputMode="decimal" value={on ? picked[r.id] : ''} disabled={!on} onChange={(e) => setPicked((p) => ({ ...p, [r.id]: e.target.value }))} />
              <span className="w-12 shrink-0 text-ui-sm text-ink">{r.unit}</span>
            </div>
          )
        })}
      </fieldset>
      <PanelActions>
        <Button type="submit" loading={saving} disabled={chosen.length === 0}>Make restock list</Button>
      </PanelActions>
    </form>
  )
}

function DetailsTab({ row, vendors, onChanged, onRetired }: { row: InventoryRow; vendors: InventoryData['vendors']; onChanged: () => Promise<void>; onRetired: () => Promise<void> }) {
  const [retiring, setRetiring] = React.useState(false)
  return (
    <div className="flex flex-col gap-6">
      <ItemForm
        vendors={vendors}
        row={row}
        submitLabel="Save changes"
        onSubmit={async (body) => {
          const ok = await send(`/api/inventory/${row.id}`, 'PATCH', { action: 'update', ...body })
          if (ok) {
            toast.success('Saved')
            await onChanged()
          }
        }}
      />
      <Button
        variant="secondary"
        loading={retiring}
        onClick={async () => {
          const yes = await confirmDialog({ title: `Stop tracking ${row.name}?`, description: 'It leaves the list and Today. Its history is kept.', confirmLabel: 'Stop tracking', cancelLabel: 'Keep it', destructive: true })
          if (!yes) return
          setRetiring(true)
          const ok = await send(`/api/inventory/${row.id}`, 'PATCH', { action: 'retire' })
          setRetiring(false)
          if (ok) await onRetired()
        }}
      >
        Stop tracking this item
      </Button>
    </div>
  )
}

function HistoryTab({ id, unit }: { id: string; unit: string }) {
  const [rows, setRows] = React.useState<CountChange[] | null>(null)
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    let live = true
    fetch(`/api/inventory/${id}/history`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: { rows: CountChange[] }) => { if (live) setRows(j.rows) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])
  if (failed) return <p className="text-ink">Could not load the history. Close and try again.</p>
  if (!rows) return <p className="text-ink">Loading…</p>
  if (rows.length === 0) return <p className="text-ink">No count changes yet.</p>
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((r) => (
        <li key={r.id} className="rounded-ui border border-surface-line bg-surface p-3 text-ink">
          <div className="font-semibold">{fmt(r.oldCount)} → {fmt(r.newCount)} {unit}</div>
          <div className="text-ui-sm">{r.when}{r.byName ? ` · ${r.byName}` : ''}</div>
          {r.note ? <div className="text-ui-sm">{r.note}</div> : null}
        </li>
      ))}
    </ul>
  )
}

function ItemForm({ vendors, row, create, submitLabel, onSubmit }: { vendors: InventoryData['vendors']; row?: InventoryRow; create?: boolean; submitLabel: string; onSubmit: (body: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = React.useState(row?.name ?? '')
  const [unit, setUnit] = React.useState(row?.unit ?? 'each')
  const [onHand, setOnHand] = React.useState('0')
  const [lowAt, setLowAt] = React.useState(row?.lowAt === null || row?.lowAt === undefined ? '' : fmt(row.lowAt))
  const [reorder, setReorder] = React.useState(row?.reorderQty ? fmt(row.reorderQty) : '')
  const [vendorId, setVendorId] = React.useState(row?.defaultVendorId ?? '')
  const [notes, setNotes] = React.useState(row?.notes ?? '')
  const [saving, setSaving] = React.useState(false)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        setSaving(true)
        try {
          await onSubmit({ name, unit, lowAt: lowAt === '' ? null : lowAt, reorderQty: reorder === '' ? null : reorder, defaultVendorId: vendorId || null, notes, ...(create ? { onHand } : {}) })
        } finally {
          setSaving(false)
        }
      }}
    >
      <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder="Trimmer line .095" />}</Field>
      <Field label="Counted in">{(p) => <Input {...p} value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={20} required placeholder="each, bag, box" />}</Field>
      {create ? <Field label="How many you have now">{(p) => <Input {...p} value={onHand} onChange={(e) => setOnHand(e.target.value)} inputMode="decimal" />}</Field> : null}
      <Field label="Low at (optional)" hint="At or under this, it shows as low stock on Today.">{(p) => <Input {...p} value={lowAt} onChange={(e) => setLowAt(e.target.value)} inputMode="decimal" />}</Field>
      <Field label="Usual order amount (optional)">{(p) => <Input {...p} value={reorder} onChange={(e) => setReorder(e.target.value)} inputMode="decimal" />}</Field>
      <Field label="Usual vendor (optional)">
        {(p) => (
          <Select {...p} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">None</option>
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Notes (optional)">{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}</Field>
      <PanelActions cancel={create}>
        <Button type="submit" loading={saving} disabled={!name.trim()}>{submitLabel}</Button>
      </PanelActions>
    </form>
  )
}
