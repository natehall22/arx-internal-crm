'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import * as React from 'react'

import LeftoverBillDialog from '@/components/ops/LeftoverBillDialog'
import { LotBudgetText } from '@/components/ops/LotBudget'
import { Button } from '@/components/ui'
import { agreementLabel, coveredLabel } from '@/lib/development-agreements'
import type { LotBudget } from '@/lib/lot-budget'
import { billedOnText, coversText, type CrossLotLink } from '@/lib/lot-po-billing'
import type { LotJobInfo } from '@/lib/lot-job-info'
import type { LotPallets } from '@/lib/lot-pallets'
import { palletsSummary } from '@/lib/lot-pallets'
import type { LotWorkLine } from '@/lib/lot-work'
import { catalogUnitCents, unitAllowsFraction, unitLabel } from '@/lib/price-list'

type CatalogItem = { id: string; name: string; unit: string; unitPriceCents: number | null; options: Array<{ key: string; label: string; priceCents: number | null }>; breaks?: Array<{ minQty: number; priceCents: number | null }>; smallOrder?: { belowQty: number; priceCents: number | null; label: string } | null }
type Loaded = { pallets?: (LotPallets & { atText: string | null }) | null; lines: Array<LotWorkLine & { crewAtText?: string | null }>; workToBillCents: number | null; po: string | null; canEdit: boolean; mayChangePrice: boolean; catalog: CatalogItem[]; /** null = hidden (no money access, or no database column yet); value null = not known. */ budget?: { value: LotBudget | null; canEdit: boolean } | null; /** Invoices billed across lots; null = hidden (no money access or no database column yet). */ crossLot?: { out: CrossLotLink[]; in: CrossLotLink[] } | null }

const money = (c: number | null) => (c == null ? '' : (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }))
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (ymd: string) => `${MONTHS[Number(ymd.slice(5, 7)) - 1] ?? ''} ${Number(ymd.slice(8, 10))}`
const field = 'min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-gray-900'

/**
 * A builder's lot job: the development agreement that covers it (no quote, signature or deposit here), the builder's PO # (needed before
 * it can be invoiced only when the builder requires one), and the priced work added as it goes. Prices come from the builder's price list on the server; only people with
 * money access see or change dollars.
 */
export default function LotJobCard({ jobId, info, canEdit, collapsed = false }: { jobId: string; info: LotJobInfo; canEdit: boolean; /** Job page: one line ("PO-7781 · No work added") until opened. */ collapsed?: boolean }) {
  const covered = coveredLabel(info.agreement)
  const [data, setData] = React.useState<Loaded | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [po, setPo] = React.useState(info.po ?? '')
  const [savedPo, setSavedPo] = React.useState(info.po ?? '')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState<string | null>(null)
  const [adding, setAdding] = React.useState(false)
  const [pal, setPal] = React.useState<{ used: string; note: string } | null>(null)
  /** The automatic small-order charge being re-priced: line id + the amount and reason typed. */
  const [chargeEdit, setChargeEdit] = React.useState<{ id: string; price: string; reason: string } | null>(null)
  const [budgetInput, setBudgetInput] = React.useState('')
  /** A line's quantity being changed (office; before it is billed). */
  const [qtyEdit, setQtyEdit] = React.useState<{ id: string; qty: string } | null>(null)
  const [leftoverOpen, setLeftoverOpen] = React.useState(false)
  const [form, setForm] = React.useState({ itemId: '', optionKey: '', qty: '1', date: '', price: '', reason: '' })

  const load = React.useCallback(async () => {
    const res = await fetch(`/api/ops/jobs/${jobId}/lot-work`, { cache: 'no-store' })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(d.error ?? 'Could not load the work')
      return
    }
    setError(null)
    setData(d as Loaded)
  }, [jobId])
  React.useEffect(() => {
    void load()
  }, [load])

  const call = async (url: string, method: string, body?: unknown): Promise<boolean> => {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg(d.error ?? 'Something went wrong')
        return false
      }
      return true
    } finally {
      setBusy(false)
    }
  }

  const savePo = async () => {
    if (await call(`/api/ops/jobs/${jobId}`, 'PATCH', { customer_po: po })) {
      setSavedPo(po.trim())
      setMsg('PO saved')
      void load()
    }
  }
  // The builder's budget on this lot's PO: one writer for the board and this card. Blank clears it ("not known"), never $0.
  const saveBudget = async (budget: string | null) => {
    if (await call('/api/ops/developments/budget', 'POST', { jobIds: [jobId], budget })) {
      setBudgetInput('')
      setMsg(budget == null ? 'Budget cleared' : 'Budget saved')
      void load()
    }
  }
  const budget = data?.budget ?? null
  const item = data?.catalog.find((i) => i.id === form.itemId)
  const addLine = async () => {
    const qty = Number(form.qty)
    const priceCents = form.price.trim() === '' ? undefined : Math.round(Number(form.price) * 100)
    const ok = await call(`/api/ops/jobs/${jobId}/lot-work`, 'POST', { itemId: form.itemId, optionKey: form.optionKey || undefined, qty, lineDate: form.date || undefined, priceCents, reason: form.reason || undefined })
    if (ok) {
      setForm({ itemId: '', optionKey: '', qty: '1', date: '', price: '', reason: '' })
      setAdding(false)
      void load()
    }
  }
  const savePallets = async () => {
    if (!pal) return
    if (await call(`/api/ops/jobs/${jobId}/pallets`, 'PUT', { used: pal.used, note: pal.note })) {
      setPal(null)
      setMsg('Pallets saved')
      void load()
    }
  }
  const billIt = async () => {
    if (await call(`/api/ops/jobs/${jobId}/invoices`, 'POST', { invoice_kind: 'lot_work' })) {
      setMsg('Invoice made. Open Money to send it.')
      void load()
    }
  }

  // Only a builder whose "Requires a PO to invoice" is on asks for the PO (default off: it never blocks).
  const needPo = info.poRequired && !savedPo.trim()
  // Items a crew added in the field that are not billed yet: the office checks them before billing (shown by "Bill this work").
  const crewToCheck = (data?.lines ?? []).filter((l) => l.crewLabel && !l.invoiceId).length
  const Fold: React.ElementType = collapsed ? 'details' : React.Fragment
  return (
    <section className={collapsed ? 'border-t border-surface-line pt-1' : 'mt-3 rounded-lg border border-gray-200 bg-white p-3 sm:p-4'} data-testid="lot-job-card" aria-label="Lot job">
      <Fold {...(collapsed ? { open: !covered || needPo || undefined } : {})}>
      {collapsed ? (
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 text-base font-semibold text-gray-900 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            {[savedPo || 'No PO #', !data ? null : data.lines.length === 0 ? 'No work added' : `${data.lines.length} on this lot`, crewToCheck > 0 ? `${crewToCheck} crew-added ${crewToCheck === 1 ? 'item' : 'items'} to check` : null].filter(Boolean).join(' · ')}
          </span>
          <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 [[open]>summary>&]:rotate-90" strokeWidth={1.75} />
        </summary>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" data-testid="lot-agreement">
        {covered ? (
          <p className="rounded-lg border border-emerald-700 bg-emerald-50 px-3 py-2 text-sm font-semibold text-gray-900" data-testid="lot-covered">{covered}</p>
        ) : (
          <>
            <p className="rounded-lg border border-amber-600 bg-amber-50 px-3 py-2 text-sm font-semibold text-gray-900" data-testid="lot-needed">
              {info.agreement.state === 'sent' ? `Development agreement for ${info.community}: ${agreementLabel(info.agreement)}` : `No signed development agreement for ${info.community}`}
            </p>
            {info.sendHref ? (
              <Link href={info.sendHref} className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 px-3 text-sm font-semibold text-brand-800 underline" data-testid="lot-send-agreement">
                Send development agreement
              </Link>
            ) : null}
          </>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1 text-sm font-semibold text-gray-900">
          Builder PO #
          <input className={field} value={po} maxLength={60} onChange={(e) => setPo(e.target.value)} disabled={!canEdit} />
        </label>
        {canEdit ? (
          <button type="button" className="min-h-[44px] rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400" disabled={busy || po.trim() === savedPo.trim()} onClick={() => void savePo()}>
            Save PO
          </button>
        ) : null}
      </div>
      {needPo ? <p className="mt-1 text-sm font-semibold text-gray-900" data-testid="lot-po-needed">The builder’s PO # is needed before this lot can be invoiced.</p> : null}
      {budget ? (
        <div className="mt-3 flex flex-col gap-2" data-testid="lot-budget-block">
          {budget.value ? <LotBudgetText budget={budget.value} /> : <p className="text-sm text-gray-900">No builder budget set for this PO.</p>}
          {budget.canEdit ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex flex-1 flex-col gap-1 text-sm font-semibold text-gray-900">
                Builder budget ($)
                <input className={field} inputMode="decimal" value={budgetInput} placeholder={budget.value?.budgetCents != null ? String(budget.value.budgetCents / 100) : '2500'} onChange={(e) => setBudgetInput(e.target.value)} data-testid="lot-budget-input" />
              </label>
              <Button type="button" disabled={busy || !budgetInput.trim()} onClick={() => void saveBudget(budgetInput)}>
                Save budget
              </Button>
              {budget.value ? (
                <button type="button" className="min-h-[44px] rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-900" disabled={busy} onClick={() => void saveBudget(null)}>
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {data?.crossLot && (data.crossLot.out.length > 0 || data.crossLot.in.length > 0) ? (
        <ul className="mt-3 flex flex-col gap-1 rounded-ui border border-gray-200 p-3" data-testid="lot-cross-po">
          {data.crossLot.out.map((l) => (
            <li key={`o-${l.invoiceId}`} className="break-words text-sm text-gray-900" data-testid="lot-billed-on">
              <span className="font-semibold">{l.invoiceNumber ?? 'Draft invoice'}:</span> {billedOnText(l.lotLabel, l.po)}
            </li>
          ))}
          {data.crossLot.in.map((l) => (
            <li key={`i-${l.invoiceId}`} className="break-words text-sm text-gray-900" data-testid="lot-covers">
              <span className="font-semibold">{l.invoiceNumber ?? 'Draft invoice'}:</span> {coversText(l.lotLabel)} (billed on this lot’s PO)
            </li>
          ))}
        </ul>
      ) : null}

      {data?.pallets?.ready && (data.pallets.sold > 0 || data.pallets.used != null) ? (
        <div className="mt-3 rounded-lg border border-gray-200 p-3" data-testid="lot-pallets">
          <p className="text-base font-bold text-gray-900" data-testid="lot-pallets-summary">{palletsSummary(data.pallets)}</p>
          {data.pallets.used != null && (data.pallets.byLabel || data.pallets.atText) ? (
            <p className="text-sm text-gray-900">{[data.pallets.byLabel, data.pallets.atText].filter(Boolean).join(' · ')}</p>
          ) : null}
          {data.pallets.note ? <p className="break-words text-sm text-gray-900">Note: {data.pallets.note}</p> : null}
          {canEdit && data.canEdit ? (
            pal ? (
              <div className="mt-2 flex flex-col gap-2">
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                  Pallets used
                  <input className={field} inputMode="decimal" value={pal.used} onChange={(e) => setPal({ ...pal, used: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                  Note (optional)
                  <input className={field} maxLength={300} value={pal.note} onChange={(e) => setPal({ ...pal, note: e.target.value })} />
                </label>
                <div className="flex gap-2">
                  <Button type="button" disabled={busy || pal.used.trim() === ''} onClick={() => void savePallets()}>
                    Save pallets
                  </Button>
                  <button type="button" className="min-h-[44px] rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-900" onClick={() => setPal(null)}>Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" className="mt-2 min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-900" onClick={() => setPal({ used: data.pallets?.used == null ? '' : String(data.pallets.used), note: data.pallets?.note ?? '' })} data-testid="lot-pallets-edit">
                {data.pallets.used == null ? 'Enter pallets used' : 'Change pallets used'}
              </button>
            )
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 border-t border-gray-200 pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-bold text-gray-900">Work on this lot</h2>
          {data?.workToBillCents != null && !(collapsed && data.workToBillCents === 0) ? <p className="text-base font-bold text-gray-900" data-testid="work-to-bill">Work to bill: {money(data.workToBillCents)}</p> : null}
        </div>
        {error ? <p className="mt-2 text-sm text-gray-900" role="alert">{error}</p> : null}
        {data && data.lines.length === 0 ? <p className="mt-2 text-sm text-gray-900">No work added yet.</p> : null}
        <ul className="mt-2 divide-y divide-gray-200">
          {(data?.lines ?? []).map((l) => (
            <li key={l.id} className="flex flex-col gap-1 py-2" data-testid="lot-line">
              <p className="break-words text-sm font-semibold text-gray-900">{l.description}</p>
              <p className="text-sm text-gray-900">
                {l.qty} {l.unit ? unitLabel(l.unit) : ''} · {day(l.lineDate)}
                {l.addedByName ? ` · ${l.addedByName}` : ''}
                {l.totalCents != null ? ` · ${money(l.unitPriceCents)} each · ${money(l.totalCents)}` : ''}
              </p>
              {l.crewLabel ? (
                <p className="self-start rounded-ui border border-amber-600 bg-amber-50 px-2 py-0.5 text-sm font-semibold text-gray-900" data-testid="lot-crew-tag">
                  {['Added by crew', l.crewLabel, l.crewAtText].filter(Boolean).join(' · ')}
                </p>
              ) : null}
              {l.note ? <p className="break-words text-sm text-gray-900">Note: {l.note}</p> : null}
              {l.priceReason ? <p className="text-sm text-gray-900">Price changed: {l.priceReason}</p> : null}
              {l.auto && !l.invoiceId ? (
                <>
                  <p className="text-sm text-gray-900">Added automatically for a small amount. It follows the quantity above.</p>
                  {canEdit && data?.mayChangePrice ? (
                    chargeEdit?.id === l.id ? (
                      <div className="flex flex-col gap-2 rounded-ui border border-gray-300 p-2" data-testid="lot-charge-edit">
                        <label className="text-sm font-semibold text-gray-900">
                          Charge for this lot
                          <input className={field} inputMode="decimal" value={chargeEdit.price} onChange={(e) => setChargeEdit({ ...chargeEdit, price: e.target.value })} />
                        </label>
                        <label className="text-sm font-semibold text-gray-900">
                          Why is it different?
                          <input className={field} maxLength={300} value={chargeEdit.reason} onChange={(e) => setChargeEdit({ ...chargeEdit, reason: e.target.value })} />
                        </label>
                        <div className="flex gap-2">
                          <button type="button" className="min-h-[44px] rounded-ui bg-brand-700 px-4 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400" disabled={busy || chargeEdit.price.trim() === '' || !Number.isFinite(Number(chargeEdit.price))} onClick={async () => { if (await call(`/api/ops/jobs/${jobId}/lot-work/${l.id}`, 'PATCH', { priceCents: Math.round(Number(chargeEdit.price) * 100), reason: chargeEdit.reason })) { setChargeEdit(null); await load() } }}>
                            Save amount
                          </button>
                          <button type="button" className="min-h-[44px] rounded-ui border border-gray-300 px-4 text-sm font-semibold text-gray-900" onClick={() => setChargeEdit(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" className="min-h-[44px] self-start rounded-ui border border-gray-300 px-3 text-sm font-semibold text-gray-900" onClick={() => setChargeEdit({ id: l.id, price: l.unitPriceCents != null ? String(l.unitPriceCents / 100) : '', reason: l.priceReason ?? '' })}>
                        Change amount
                      </button>
                    )
                  ) : null}
                </>
              ) : l.locked ? (
                <p className="text-sm font-semibold text-gray-900">On an invoice</p>
              ) : canEdit ? (
                qtyEdit?.id === l.id ? (
                  <div className="flex flex-wrap items-end gap-2" data-testid="lot-qty-edit">
                    <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                      Quantity
                      <input className="min-h-[44px] w-28 rounded-ui border border-gray-300 bg-white px-3 text-base text-gray-900" inputMode="decimal" value={qtyEdit.qty} onChange={(e) => setQtyEdit({ ...qtyEdit, qty: e.target.value })} />
                    </label>
                    <Button type="button" disabled={busy || !(Number(qtyEdit.qty) > 0)} onClick={async () => { if (await call(`/api/ops/jobs/${jobId}/lot-work/${l.id}`, 'PATCH', { qty: Number(qtyEdit.qty) })) { setQtyEdit(null); await load() } }}>
                      Save
                    </Button>
                    <Button type="button" variant="secondary" onClick={() => setQtyEdit(null)}>Cancel</Button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => setQtyEdit({ id: l.id, qty: String(l.qty) })}>
                      Change quantity
                    </Button>
                    <button type="button" className="min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-900" disabled={busy} onClick={() => void call(`/api/ops/jobs/${jobId}/lot-work/${l.id}`, 'DELETE').then((ok) => { if (ok) void load() })}>
                      Remove
                    </button>
                  </div>
                )
              ) : null}
            </li>
          ))}
        </ul>

        {canEdit && data ? (
          adding ? (
            <div className="mt-3 flex flex-col gap-2 rounded-lg border border-gray-200 p-3" data-testid="lot-add-form">
              <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                Item
                <select className={field} value={form.itemId} onChange={(e) => setForm({ ...form, itemId: e.target.value, optionKey: '' })}>
                  <option value="">Pick from the price list</option>
                  {data.catalog.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                      {i.unit ? ` (${unitLabel(i.unit)})` : ''}
                      {i.unitPriceCents != null && i.options.length === 0 ? ` · ${money(i.unitPriceCents)}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              {item && item.options.length > 0 ? (
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                  Size
                  <select className={field} value={form.optionKey} onChange={(e) => setForm({ ...form, optionKey: e.target.value })}>
                    <option value="">Pick a size</option>
                    {item.options.map((o) => (
                      <option key={o.key} value={o.key}>
                        {o.label}
                        {o.priceCents != null ? ` · ${money(o.priceCents)}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                  Quantity
                  <input className={field} inputMode="decimal" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} aria-describedby="qty-hint" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                  Date
                  <input className={field} type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                </label>
              </div>
              <p id="qty-hint" className="text-sm text-gray-900">{item && unitAllowsFraction(item.unit) ? 'Part amounts are fine (1.5).' : 'Whole numbers.'} Leave the date blank for today.</p>
              {item && item.breaks && item.breaks.length > 0 && item.breaks[0].priceCents != null ? (
                <p className="text-sm text-gray-900" data-testid="lot-breaks-hint">
                  Price breaks: {item.breaks.map((b) => `${b.minQty}+ at ${money(b.priceCents)}`).join(', ')}.
                  {catalogUnitCents({ unitPriceCents: item.unitPriceCents, options: item.options, breaks: item.breaks.map((b) => ({ minQty: b.minQty, price: (b.priceCents ?? 0) / 100 })) }, form.optionKey || null, Number(form.qty)) != null ? ` At ${form.qty || 0}: ${money(catalogUnitCents({ unitPriceCents: item.unitPriceCents, options: item.options, breaks: item.breaks.map((b) => ({ minQty: b.minQty, price: (b.priceCents ?? 0) / 100 })) }, form.optionKey || null, Number(form.qty)))} each.` : ''}
                </p>
              ) : null}
              {item?.smallOrder && Number(form.qty) > 0 && Number(form.qty) < item.smallOrder.belowQty ? (
                <p className="text-sm text-gray-900" data-testid="lot-small-order-hint">
                  Under {item.smallOrder.belowQty} on this lot adds a {item.smallOrder.label.toLowerCase()}{item.smallOrder.priceCents != null ? ` of ${money(item.smallOrder.priceCents)}` : ''}, once.
                </p>
              ) : null}
              {data.mayChangePrice ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                    Different price (each), optional
                    <input className={field} inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
                  </label>
                  {form.price.trim() ? (
                    <label className="flex flex-col gap-1 text-sm font-semibold text-gray-900">
                      Why is it different?
                      <input className={field} value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
                    </label>
                  ) : null}
                </div>
              ) : null}
              <div className="flex gap-2">
                <button type="button" className="min-h-[44px] rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400" disabled={busy || !form.itemId} onClick={() => void addLine()}>
                  Add work
                </button>
                <button type="button" className="min-h-[44px] rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-900" onClick={() => setAdding(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="mt-3 min-h-[44px] rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-900" onClick={() => setAdding(true)} data-testid="lot-add-work">
              + Add work
            </button>
          )
        ) : null}

        {data?.workToBillCents != null && data.workToBillCents > 0 ? (
          <div className="mt-3">
            <button type="button" className="min-h-[44px] rounded-lg bg-brand-800 px-4 text-sm font-semibold text-white disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400" disabled={busy || needPo} onClick={() => void billIt()} data-testid="lot-bill">
              Bill this work
            </button>
            {crewToCheck > 0 ? <span className="ml-2 text-sm font-semibold text-gray-900" data-testid="lot-crew-to-check">{`${crewToCheck} crew-added ${crewToCheck === 1 ? 'item' : 'items'} to check`}</span> : null}
            <Button type="button" variant="secondary" className="mt-2 sm:ml-2 sm:mt-0" disabled={busy} onClick={() => setLeftoverOpen(true)} data-testid="lot-bill-leftover">
              Bill leftover from PO
            </Button>
            <LeftoverBillDialog open={leftoverOpen} onOpenChange={setLeftoverOpen} jobId={jobId} lines={data.lines} onDone={(m) => { setMsg(m); void load() }} />
            {needPo ? <p className="mt-1 text-sm text-gray-900">Add the builder’s PO # first.</p> : null}
            {/* A note only: billing is never refused on the budget (the builder's own software has the real number). */}
            {budget?.value?.status === 'over' || budget?.value?.status === 'low' ? (
              <p className="mt-1 text-sm font-semibold text-gray-900" data-testid="lot-budget-note">
                {budget.value.status === 'over' ? 'This lot is already over the builder’s budget.' : 'This lot is low on the builder’s budget.'} You can still bill it.
              </p>
            ) : null}
          </div>
        ) : null}
        {msg ? <p className="mt-2 text-sm font-semibold text-gray-900" role="status">{msg}</p> : null}
      </div>
      </Fold>
    </section>
  )
}
