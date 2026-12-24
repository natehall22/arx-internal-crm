'use client'

import { useCallback, useEffect, useState } from 'react'

import PdfPages from '@/components/signing/PdfPages'
import { supplierDisplayState, type MaterialsState } from '@/lib/job-materials-state'
import { MATERIAL_ORDER_UPDATED_EVENT } from '@/lib/materials-order-overrides'
import { isAddOnLineKey } from '@/lib/materials-order-addons'
import { NEW_PURCHASE_ORDER_EVENT } from '@/lib/purchase-orders'
import { fetchSupplierOrders, type SupplierOrdersFetch } from '@/lib/supplier-orders-client'
import type { SupplierOrdersView, SupplierCard, SupplierOrderPreview } from '@/lib/supplier-orders'

type Preview = Omit<SupplierOrderPreview, 'pdf' | 'sheet'> & { hasPdf: boolean }

const SHOWN_LABEL: Record<ReturnType<typeof supplierDisplayState>, string> = {
  draft: 'Draft',
  sent: 'Sent',
  received: 'Received',
  changed: 'Changed since sent',
  needs_cancellation: 'Needs cancellation',
  cancelled: 'Cancelled',
}

/**
 * Supplier orders: one card per supplier, a preview of exactly what would go out, and an explicit
 * "Send to <supplier>" button. Nothing here (or anywhere else) sends without that click.
 */
export default function SupplierOrdersCard({ jobId, onChanged, onState, onRoofWork }: { jobId: string; onChanged?: () => void; onRoofWork?: (roofWork: boolean) => void; /** The job's one materials answer, every time it loads or changes. */ onState?: (state: MaterialsState) => void }) {
  const [view, setView] = useState<(SupplierOrdersView & { canSend?: boolean; materialsState?: MaterialsState }) | null>(null)
  const [setupMissing, setSetupMissing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<{ vendorId: string; kind: 'order' | 'cancellation' } | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [deliveryDate, setDeliveryDate] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  /** The card (by its current supplier) whose supplier is being switched. */
  const [switching, setSwitching] = useState<string | null>(null)

  const load = useCallback(async () => {
    let res: SupplierOrdersFetch
    try {
      res = await fetchSupplierOrders(jobId)
    } catch {
      return setError('Could not load supplier orders')
    }
    const json = res.json as any // the GET answer (SupplierOrdersView + canSend + materialsState), checked below
    if (!res.ok) return setError(json.error || 'Could not load supplier orders')
    if (json.setupMissing) return setSetupMissing(json.message)
    // A malformed answer must never take the whole job page down.
    if (!json.rollup || !Array.isArray(json.cards)) return setError('Could not load supplier orders')
    setView(json)
    if (json.materialsState) onState?.(json.materialsState)
    if (typeof json.roofWork === 'boolean') onRoofWork?.(json.roofWork)
    setDeliveryDate((d) => d || json.defaultDeliveryDate || '')
  }, [jobId, onState, onRoofWork])

  useEffect(() => {
    void load()
  }, [load])

  // A quantity, exclude or per-line supplier change on the Materials Order List moves lines between these cards: reload.
  useEffect(() => {
    const onUpdated = (e: Event) => {
      if ((e as CustomEvent<{ jobId?: string }>).detail?.jobId === jobId) void load()
    }
    window.addEventListener(MATERIAL_ORDER_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(MATERIAL_ORDER_UPDATED_EVENT, onUpdated)
  }, [jobId, load])

  const loadPreview = useCallback(
    async (vendorId: string, kind: 'order' | 'cancellation', date: string, noteText: string) => {
      const qs = new URLSearchParams({ vendorId, kind, deliveryDate: date, note: noteText })
      const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders/preview?${qs}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(json.error || 'Could not build the preview')
        setPreview(null)
        return
      }
      setError(null)
      setPreview(json.preview)
    },
    [jobId]
  )

  const openPreview = (vendorId: string, kind: 'order' | 'cancellation') => {
    setOpen({ vendorId, kind })
    setConfirm(null)
    void loadPreview(vendorId, kind, deliveryDate, note)
  }

  const sentMyself = async (card: SupplierCard) => {
    if (!window.confirm(`Record that you sent this order to ${card.supplierName} yourself?`)) return
    const post = (confirmResend: boolean) =>
      fetch(`/api/ops/jobs/${jobId}/supplier-orders/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendorId: card.vendorId, kind: 'order', manual: true, deliveryDate: null, confirmResend }),
      })
    setBusy(true)
    try {
      let res = await post(false)
      let json = await res.json().catch(() => ({}))
      if (res.status === 409 && json.needsConfirm) {
        if (!window.confirm(json.confirmMessage)) return
        res = await post(true)
        json = await res.json().catch(() => ({}))
      }
      if (!res.ok) return setError(json.error || 'Could not record it. Try again.')
      setError(null)
      await load()
      onChanged?.()
    } finally {
      setBusy(false)
    }
  }

  const send = async (confirmResend: boolean) => {
    if (!open || !preview) return
    setBusy(true)
    const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendorId: open.vendorId,
        kind: open.kind,
        deliveryDate: deliveryDate || null,
        note: note || null,
        previewToken: preview.previewToken,
        confirmResend,
      }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (res.status === 409 && json.needsConfirm) return setConfirm(json.confirmMessage)
    if (!res.ok) return setError(json.error || 'Not sent. Try again or download and email it yourself.')
    setOpen(null)
    setPreview(null)
    setConfirm(null)
    setError(null)
    await load()
    onChanged?.()
  }

  if (setupMissing) return <p className="text-[#2c2c2a]">{setupMissing}</p>
  if (!view) return error ? <p className="text-[#a32d2d]">{error}</p> : null

  const btn = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#5f5e5a] bg-white px-4 py-2 text-sm font-semibold text-[#2c2c2a] disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300'
  const primary = 'inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#2b0a3d] px-4 py-2 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400 sm:w-auto'
  const field = 'block w-full min-h-[44px] rounded-lg border border-[#8a877d] bg-white px-3 py-2 text-base text-[#2c2c2a]'
  const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const pdfUrl = (vendorId: string) => `/api/ops/jobs/${jobId}/supplier-orders/preview?vendorId=${vendorId}&kind=order&deliveryDate=${deliveryDate}&format=pdf`

  /** One tap: save where this card's trades are bought, then reload in place. Never sends anything. */
  const switchSupplier = async (card: SupplierCard, vendorId: string) => {
    if (!card.supplierPick || vendorId === card.vendorId) return
    setSwitching(card.vendorId)
    const patch = async (trade: string, source: string | null, to: string | null) => {
      try {
        const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trade, material_source: source, vendor_id: to }),
        })
        const json = await res.json().catch(() => ({}))
        return res.ok ? null : (json.error as string) || 'Could not change the supplier. Try again.'
      } catch {
        return 'Could not change the supplier. Check your connection and try again.'
      }
    }
    try {
      const done: { trade: string; source: string | null; hadOverride: boolean }[] = []
      let failed: string | null = null
      for (const t of card.supplierPick.trades) {
        failed = await patch(t.trade, t.source, vendorId)
        if (failed) break
        done.push(t)
      }
      if (failed) {
        // Put back what already moved so the card is never split across two suppliers.
        let restored = true
        for (const t of done) if (await patch(t.trade, t.source, t.hadOverride ? card.vendorId : null)) restored = false
        setError(restored ? failed : 'Supplier only partly changed — pick again')
      } else {
        setError(null)
      }
      await load()
      onChanged?.()
    } finally {
      setSwitching(null)
    }
  }

  const markReceived = async (card: SupplierCard, received: boolean) => {
    setBusy(true)
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders/received`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendorId: card.vendorId, received }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return setError(json.error || 'Could not save. Try again.')
      setError(null)
      await load()
      onChanged?.()
    } finally {
      setBusy(false)
    }
  }

  /** A second supplier is a purchase order: open the Purchase orders card's own editor. */
  const addSupplier = () => {
    const opened = !window.dispatchEvent(new CustomEvent(NEW_PURCHASE_ORDER_EVENT, { detail: { jobId }, cancelable: true }))
    setError(opened ? null : 'Could not open a new order here. Use the Purchase orders section below.')
  }

  const hasLines = view.cards.length > 0 || view.nonPo.length > 0 || view.unassigned.length > 0

  return (
    <section className={!hasLines && view.cards.length === 0 ? 'flex flex-wrap items-center gap-x-3 gap-y-2 text-[#2c2c2a]' : 'text-[#2c2c2a]'} aria-label="Supplier orders">
      <h3 className="mb-2 text-base font-semibold sm:text-lg max-sm:flex-1">Supplier orders</h3>
      {view.blockers.map((b) => (
        <p key={b} className="mb-2 text-sm text-[#a32d2d] max-sm:order-last max-sm:basis-full">{b}</p>
      ))}
      {view.warnings.map((w) => (
        <p key={w} className="mb-2 text-sm text-[#7a4b00] max-sm:order-last max-sm:basis-full">{w}</p>
      ))}
      {!hasLines && <p className="mb-2 min-w-0 flex-1 basis-40 text-sm max-sm:order-last max-sm:flex-none max-sm:basis-full">Nothing is listed automatically for this job.</p>}
      {hasLines && view.rollup?.summary && <p className="mb-2 text-sm font-medium">{view.rollup.summary}</p>}
      <ul className="m-0 flex list-none flex-col gap-3 p-0 empty:hidden">
        {view.cards.map((c) => {
          const shown = supplierDisplayState(c)
          const chip = shown === 'received' ? 'bg-emerald-100 text-emerald-900' : shown === 'sent' ? 'bg-blue-100 text-blue-900' : shown === 'draft' ? 'bg-gray-100 text-[#2c2c2a]' : 'bg-amber-100 text-amber-900'
          const sendLabel =
            shown === 'changed' ? `Send updated order to ${c.supplierName}`
            : shown === 'sent' || shown === 'received' ? `Send again to ${c.supplierName}`
            : shown === 'draft' ? `Send order to ${c.supplierName}`
            : `Review & send to ${c.supplierName}`
          return (
            <li key={c.vendorId} className="rounded-lg border border-[#d3d1c7] bg-white p-3 sm:p-4">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {c.supplierPick && view.canSend ? (
                  <select
                    aria-label="Supplier"
                    className="min-h-[44px] max-w-full rounded-lg border border-[#8a877d] bg-white px-3 py-2 text-base font-semibold text-[#2c2c2a] disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                    value={c.vendorId}
                    disabled={switching !== null || busy}
                    onChange={(e) => void switchSupplier(c, e.target.value)}
                  >
                    {c.supplierPick.options.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                ) : (
                  <strong className="text-base">{c.supplierName}</strong>
                )}
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${chip}`}>{SHOWN_LABEL[shown]}</span>
                <span className="text-xs text-[#57574f]">{c.poNumber}</span>
              </div>
              {(c.lastSentAt || c.receivedAt) && (
                <p className="mt-1 break-words text-sm text-[#2c2c2a]">
                  {c.lastSentAt && <>Sent {when(c.lastSentAt)}{c.lastSentTo ? ` to ${c.lastSentTo}` : ''}</>}
                  {c.lastSentAt && c.receivedAt ? ' · ' : ''}
                  {c.receivedAt && <>Received {when(c.receivedAt)}</>}
                </p>
              )}
              {c.lines.length > 0 && (
                <details className="mt-2 text-sm">
                  <summary className="min-h-[44px] cursor-pointer py-2 font-medium">{c.lines.length} item{c.lines.length === 1 ? '' : 's'}</summary>
                  <ul className="m-0 ml-5 list-disc pb-1">
                    {c.lines.map((l) => (
                      <li key={l.key} className="break-words">{l.label}{l.qty ? ` — ${l.qty}` : ''}</li>
                    ))}
                  </ul>
                </details>
              )}
              {c.blockers.map((b) => (
                <p key={b} className="my-1 text-sm text-[#a32d2d]">{b}</p>
              ))}
              {view.canSend && (
                <div className="mt-2 flex flex-col gap-2">
                  <button type="button" className={shown === 'draft' || shown === 'changed' ? primary : btn} onClick={() => openPreview(c.vendorId, 'order')} disabled={view.jobCancelled}>
                    {sendLabel}
                  </button>
                  <div className="flex flex-wrap gap-2">
                    {c.lines.length > 0 && <a className={btn} href={pdfUrl(c.vendorId)} target="_blank" rel="noopener noreferrer">View PDF</a>}
                    {c.lines.length > 0 && <a className={btn} href={pdfUrl(c.vendorId)} download>Download</a>}
                    <a className={btn} href={`/ops/jobs/${jobId}/sheets`}>Edit</a>
                    {shown === 'sent' && (
                      <button type="button" className={btn} disabled={busy} onClick={() => markReceived(c, true)}>Mark received</button>
                    )}
                    {shown === 'received' && (
                      <button type="button" className={btn} disabled={busy} onClick={() => markReceived(c, false)}>Undo received</button>
                    )}
                    {shown !== 'sent' && shown !== 'received' && (
                      <button type="button" className={btn} disabled={busy || view.jobCancelled} onClick={() => sentMyself(c)}>I sent it myself</button>
                    )}
                    {c.canCancel && (
                      <button type="button" className={btn} onClick={() => openPreview(c.vendorId, 'cancellation')}>Review cancellation</button>
                    )}
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {view.canSend && !view.jobCancelled && (
        <button type="button" className={`${btn} ${!hasLines && view.cards.length === 0 ? 'mb-2' : 'mt-3 w-full sm:w-auto'}`} onClick={addSupplier}>
          {view.cards.length > 0 ? '+ Add another supplier' : '+ Add items'}
        </button>
      )}
      {view.unassigned.some((l) => isAddOnLineKey(l.key)) && (
        <p className="mt-2 rounded-ui bg-amber-50 px-3 py-2 text-sm text-[#7a4b00]">
          No supplier yet: {view.unassigned.filter((l) => isAddOnLineKey(l.key)).map((l) => `${l.label}${l.qty ? ` (${l.qty})` : ''}`).join(', ')}. Pick one under “Order from” on the Materials Order List, or give the item a usual supplier in the price book.
        </p>
      )}
      {view.nonPo.map((g) => (
        <p key={`${g.source}-${g.trade}`} className="mt-2 rounded-lg bg-[#f2f1ee] px-3 py-2 text-sm">{g.label}</p>
      ))}

      {open && (
        <div className="fixed inset-0 z-[100] flex items-end bg-black/50 sm:items-center sm:justify-center sm:p-4" role="dialog" aria-modal="true">
          <div className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white sm:max-w-xl sm:rounded-xl">
            <div className="flex-1 overflow-y-auto p-4">
              {!preview && !error && <p className="text-sm">Loading the preview…</p>}
              {!preview && error && <p className="text-sm text-[#a32d2d]">{error}</p>}
              {preview && (<>
              <h4 className="m-0 text-base font-semibold">{preview.sendButtonLabel}</h4>
              <p className="my-2 break-words text-sm">
                To: {preview.email.to}{preview.email.cc.length > 0 && <> · Cc: {preview.email.cc.join(', ')}</>}
                <br />
                Subject: {preview.email.subject}
              </p>
              {preview.changes.length > 0 && (
                <ul className="mb-2 ml-5 list-disc text-sm">
                  {preview.changes.map((ch) => <li key={ch}>{ch}</li>)}
                </ul>
              )}
              <label className="my-2 block text-sm font-medium">
                Delivery date
                <input
                  className={field}
                  type="date"
                  value={deliveryDate}
                  onChange={(e) => {
                    setDeliveryDate(e.target.value)
                    void loadPreview(open.vendorId, open.kind, e.target.value, note)
                  }}
                />
              </label>
              <label className="my-2 block text-sm font-medium">
                Note to supplier
                <input
                  className={field}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  onBlur={() => loadPreview(open.vendorId, open.kind, deliveryDate, note)}
                />
              </label>
              {preview.hasPdf && (
                <div aria-label="Purchase order preview" className="h-[50dvh] w-full overflow-y-auto rounded border border-[#d3d1c7] bg-[#f1efe8] p-2">
                  <PdfPages source={`/api/ops/jobs/${jobId}/supplier-orders/preview?vendorId=${open.vendorId}&kind=${open.kind}&deliveryDate=${deliveryDate}&format=pdf`} />
                </div>
              )}
              {preview.blockers.map((b) => (
                <p key={b} className="text-sm text-[#a32d2d]">{b}</p>
              ))}
              {confirm && <p className="text-sm font-semibold text-[#7a4b00]">{confirm}</p>}
              {error && <p className="text-sm text-[#a32d2d]">{error}</p>}
              </>)}
            </div>
            <div className="flex flex-col-reverse gap-2 border-t border-[#e6e4dc] bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end">
              <button type="button" className={btn} onClick={() => { setOpen(null); setPreview(null); setConfirm(null) }}>Close</button>
              <button
                type="button"
                className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center rounded-lg bg-[#2b0a3d] px-4 py-2 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                disabled={busy || !preview || preview.blockers.length > 0}
                onClick={() => send(!!confirm)}
              >
                {busy ? 'Sending…' : confirm ? 'Yes, send anyway' : preview?.sendButtonLabel ?? 'Send'}
              </button>
            </div>
          </div>
        </div>
      )}
      {error && !open && <p className="text-sm text-[#a32d2d]">{error}</p>}
    </section>
  )
}
