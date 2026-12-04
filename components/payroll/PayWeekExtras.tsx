'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { formatDate, formatMoney } from '@/lib/format'
import type { PayWeekAdvance } from '@/lib/payroll-pay-week'
import { EXPORT_CHOICES, EXPORT_PROVIDER_LABEL, type ExportChoice } from '@/lib/payroll-provider-export'

const API = '/api/admin/payroll/pay-week'
const send = async (path: string, method: string, payload: unknown) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body?.error || 'Something went wrong')
  return body
}
const selectCls = 'min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 text-ui-base text-ink'

/** Advances still being repaid, with Record / Stop (owners). Taking money back is a pay line; nothing here is a loan ledger. */
export function AdvancesSection({ advances, directory, canEdit, draft, onChanged }: { advances: PayWeekAdvance[]; directory: Array<{ id: string; name: string }>; canEdit: boolean; draft: boolean; onChanged: () => void }) {
  const [open, setOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [f, setF] = React.useState({ userId: '', amount: '', mode: 'full', value: '', note: '', startWeek: 'this', payOnCheck: false, belowMinimumOk: false })
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }))
  const save = async () => {
    setBusy(true)
    try {
      await send('advance', 'POST', { ...f, amount: Number(f.amount), value: f.value === '' ? null : Number(f.value) })
      toast.success(f.payOnCheck ? 'Added to this week’s check' : 'Advance recorded')
      setOpen(false)
      setF({ userId: '', amount: '', mode: 'full', value: '', note: '', startWeek: 'this', payOnCheck: false, belowMinimumOk: false })
      onChanged()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const act = async (id: string, action: string, ask?: string) => {
    if (ask && !window.confirm(ask)) return
    try {
      await send('advance', 'PATCH', { id, action })
      onChanged()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  if (advances.length === 0 && !canEdit) return null
  return (
    <section aria-labelledby="adv-h">
      <h2 id="adv-h" className="mb-2 text-ui-lg font-semibold text-ink">Advances</h2>
      {advances.length > 0 ? (
        <div className="rounded-ui border border-surface-line bg-surface">
          {advances.map((a) => (
            <div key={a.id} className="border-b border-surface-line p-4 last:border-b-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold text-ink">{a.name}</span>
                <span className="tabular-nums font-semibold text-ink">{formatMoney(a.outstanding)} still owed</span>
              </div>
              <p className="text-ui-sm text-ink-muted">{formatMoney(a.amount)} given {a.givenOn}{a.note ? ` · ${a.note}` : ''} · {a.rule}</p>
              {a.thisWeek > 0 ? <p className="text-ui-base text-ink">{draft ? 'Comes out of this check' : 'Came out of this check'}: {formatMoney(a.thisWeek)}</p> : null}
              {a.limited ? <p className="text-ui-base font-semibold text-ink">Not all of it can come out this week.</p> : null}
              {canEdit ? (
                <div className="mt-1 flex flex-wrap gap-3">
                  {a.limited && !a.belowMinimumOk ? <button type="button" onClick={() => act(a.id, 'allow_below_minimum', 'Allow this advance to take their check below the weekly minimum?')} className="min-h-tap text-ui-base font-semibold text-brand-700 underline underline-offset-2">Allow below the minimum</button> : null}
                  {a.belowMinimumOk ? <button type="button" onClick={() => act(a.id, 'block_below_minimum')} className="min-h-tap text-ui-base font-semibold text-brand-700 underline underline-offset-2">Protect the minimum again</button> : null}
                  <button type="button" onClick={() => act(a.id, 'cancel', `Stop taking this back? ${formatMoney(a.outstanding)} will be written off.`)} className="min-h-tap text-ui-base font-semibold text-brand-700 underline underline-offset-2">Stop recovering</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {canEdit ? <Button className="mt-2" variant="secondary" onClick={() => setOpen(true)}>Record an advance</Button> : null}
      <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o) }}>
        <DialogContent title="Record an advance" description="Money given ahead of pay. It comes back out of future checks by the rule you pick, as a line on the check.">
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Who
            <select value={f.userId} onChange={(e) => set('userId', e.target.value)} className={selectCls}>
              <option value="">Choose a person</option>
              {directory.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Amount
            <Input type="number" inputMode="decimal" step="0.01" value={f.amount} onChange={(e) => set('amount', e.target.value)} placeholder="e.g. 500" />
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Take it back
            <select value={f.mode} onChange={(e) => set('mode', e.target.value)} className={selectCls}>
              <option value="full">All of it, as soon as the check allows</option>
              <option value="fixed">A fixed amount each week</option>
              <option value="percent">A percent of each check</option>
            </select>
          </label>
          {f.mode !== 'full' ? (
            <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">{f.mode === 'fixed' ? 'Dollars each week' : 'Percent of each check'}
              <Input type="number" inputMode="decimal" step="0.01" value={f.value} onChange={(e) => set('value', e.target.value)} />
            </label>
          ) : null}
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Why (optional)
            <Input value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} />
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Starts coming out
            <select value={f.startWeek} disabled={f.payOnCheck} onChange={(e) => set('startWeek', e.target.value)} className={selectCls}>
              <option value="this">This pay run</option>
              <option value="next">Next pay run</option>
            </select>
          </label>
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink"><input type="checkbox" className="h-5 w-5" checked={f.payOnCheck} onChange={(e) => set('payOnCheck', e.target.checked)} />Pay it on this week&apos;s check (otherwise it was paid outside payroll)</label>
          <label className="flex min-h-tap items-center gap-3 text-ui-base text-ink"><input type="checkbox" className="h-5 w-5" checked={f.belowMinimumOk} onChange={(e) => set('belowMinimumOk', e.target.checked)} />OK to take their check below the weekly minimum</label>
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!f.userId || !(Number(f.amount) > 0) || (f.mode !== 'full' && !(Number(f.value) > 0))} onClick={save}>Save advance</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

type Check = { people: number; total: number; missing: Array<{ userId: string; name: string; why: string }>; adp: { coCode: string; codes: Record<string, string>; advance: { onCheck: string; offCheck: string } } }

/**
 * The export area of the Pay this week header: ONE button for the company's payroll provider (an approved week), and a "More"
 * menu with everything rarer — the raw CSV, the other provider's file, the advance settings and the provider choice (owners)
 * and "How this is calculated". ADP asks for the file numbers / company code first.
 */
export function PayWeekExports({ periodId, draft, provider, canEditCodes, csvHref, onHelp, onProviderChanged }: { periodId: string; draft: boolean; provider: ExportChoice | null; canEditCodes: boolean; csvHref: string; onHelp: () => void; onProviderChanged: (p: ExportChoice) => void }) {
  const [open, setOpen] = React.useState(false)
  const [check, setCheck] = React.useState<Check | null>(null)
  const [ids, setIds] = React.useState<Record<string, string>>({})
  const [co, setCo] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [tax, setTax] = React.useState<{ onCheck: string; offCheck: string } | null>(null)
  const base = `${API}/export?period=${periodId}`
  const moreRef = React.useRef<HTMLDetailsElement>(null)
  const closeMore = () => moreRef.current?.removeAttribute('open')
  // The More menu is a <details>: close it on an outside press (mouse or touch) and on Escape.
  React.useEffect(() => {
    const away = (e: PointerEvent) => { if (moreRef.current && !moreRef.current.contains(e.target as Node)) closeMore() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMore() }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [])
  const [pick, setPick] = React.useState(false)
  const choose = async (p: ExportChoice) => {
    closeMore()
    try {
      await send('export', 'POST', { provider: p })
      onProviderChanged(p)
      setPick(false)
      toast.success(`Pay file set to ${EXPORT_PROVIDER_LABEL[p]}`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const download = (p: ExportChoice) => {
    closeMore()
    if (p === 'adp') void openAdp()
    else if (p === 'gusto') window.location.href = `${base}&format=gusto`
    else window.location.href = csvHref
  }
  const openTax = async () => {
    closeMore()
    const r = await fetch(`${base}&format=gusto&check=1`, { cache: 'no-store' })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) return toast.error(body?.error || 'Could not load the settings')
    setCheck(body)
    setTax(body.adp.advance)
  }
  const saveTax = async () => {
    if (!check || !tax) return
    setBusy(true)
    try {
      await send('export', 'POST', { coCode: check.adp.coCode, codes: check.adp.codes, advance: tax })
      toast.success('Saved')
      setTax(null)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const openAdp = async () => {
    const r = await fetch(`${base}&format=adp&check=1`, { cache: 'no-store' })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) return toast.error(body?.error || 'Could not check the file')
    setCheck(body)
    setCo(body.adp.coCode)
    if (body.missing.length === 0) window.location.href = `${base}&format=adp`
    else setOpen(true)
  }
  const saveAndDownload = async () => {
    setBusy(true)
    try {
      for (const [userId, employeeId] of Object.entries(ids)) if (employeeId.trim()) await send('people', 'PATCH', { userId, employeeId })
      if (canEditCodes && co.trim() !== check?.adp.coCode) await send('export', 'POST', { coCode: co, codes: check?.adp.codes, advance: check?.adp.advance })
      setOpen(false)
      window.location.href = `${base}&format=adp`
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const item = 'flex min-h-tap w-full items-center px-3 text-left text-ui-base text-ink hover:bg-surface-subtle'
  return (
    <>
      {!draft ? (
        <Button size="sm" onClick={() => (provider ? download(provider) : canEditCodes ? setPick(true) : download('csv'))}>
          {provider ? `Download for ${EXPORT_PROVIDER_LABEL[provider]}` : 'Download pay file'}
        </Button>
      ) : null}
      <details ref={moreRef} className="relative">
        <summary className="inline-flex min-h-tap cursor-pointer list-none items-center rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink">More</summary>
        <div className="absolute right-0 z-20 mt-1 w-64 rounded-ui border border-surface-line bg-surface py-1 shadow-lg">
          <a href={csvHref} className={item} onClick={closeMore}>Download raw CSV</a>
          {canEditCodes ? <button type="button" className={item} onClick={() => { closeMore(); setPick(true) }}>{provider ? 'Change payroll company' : 'Choose payroll company'}</button> : null}
          {canEditCodes && !draft ? <button type="button" className={item} onClick={openTax}>Advance export settings</button> : null}
          <button type="button" className={item} onClick={() => { closeMore(); onHelp() }}>How this is calculated</button>
        </div>
      </details>
      <Dialog open={pick} onOpenChange={setPick}>
        <DialogContent title="Which payroll company do you use?" description="Saved once. Pay this week then has one download button for it.">
          <div className="flex flex-col gap-2">
            {EXPORT_CHOICES.map((c) => (
              <Button key={c} variant="secondary" className="min-h-tap justify-start" onClick={async () => { await choose(c); if (!draft) download(c) }}>
                {EXPORT_PROVIDER_LABEL[c]}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={tax !== null} onOpenChange={(o) => { if (!o) setTax(null) }}>
        <DialogContent title="Advances in the provider file" description="How the file shows money taken back for an advance. Confirm with your accountant before the first live run.">
          {tax ? (
            <>
              <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Advance paid on a check (taken back later)
                <select value={tax.onCheck} onChange={(e) => setTax({ ...tax, onCheck: e.target.value })} className={selectCls}>
                  <option value="reduce_earnings">Reduce that week's earnings (not taxed twice)</option>
                  <option value="deduction">After-tax deduction</option>
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">Advance paid outside payroll
                <select value={tax.offCheck} onChange={(e) => setTax({ ...tax, offCheck: e.target.value })} className={selectCls}>
                  <option value="deduction">After-tax deduction</option>
                  <option value="reduce_earnings">Reduce that week's earnings</option>
                </select>
              </label>
            </>
          ) : null}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setTax(null)}>Cancel</Button>
            <Button loading={busy} onClick={saveTax}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Before the ADP file" description="ADP needs each person's file number and your company code. Fill what is missing; it is remembered.">
          {check?.missing.some((m) => !m.userId) ? (
            <label className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">ADP company code
              <Input value={co} disabled={!canEditCodes} onChange={(e) => setCo(e.target.value)} maxLength={12} />
              {!canEditCodes ? <span className="text-ui-sm font-normal text-ink-muted">An owner sets this.</span> : null}
            </label>
          ) : null}
          {check?.missing.filter((m) => m.userId).map((m) => (
            <label key={m.userId} className="flex flex-col gap-1.5 text-ui-sm font-semibold text-ink">{m.name} · file number
              <Input value={ids[m.userId] ?? ''} onChange={(e) => setIds((x) => ({ ...x, [m.userId]: e.target.value }))} maxLength={40} />
            </label>
          ))}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} onClick={saveAndDownload}>Save and download</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

type SheetRow = import('@/lib/payroll-pay-sheet').PaySheetRow
type SheetEntry = { userId: string; filename: string; sheet: { person: string; payDate: string; rows: SheetRow[]; total: number; carried: number; preview: boolean; showMath: boolean; notes?: string[] } }
type SheetBundle = { companyName: string; colors: { primary: string; accent: string; text: string; light: string }; generatedOn: string; logoHref: string | null; entries: SheetEntry[] }

/** One person's pay sheet in the page (landscape-style: a header band, a bordered table, a total block). Fed by the same sheet objects the PDF is drawn from. */
function SheetCard({ bundle, entry, pdfHref }: { bundle: SheetBundle; entry: SheetEntry; pdfHref: string }) {
  const { sheet } = entry
  const { colors } = bundle
  return (
    <section className="relative overflow-hidden rounded-ui border border-surface-line bg-white text-black" aria-label={`Pay sheet for ${sheet.person}`}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-white" style={{ backgroundColor: colors.primary }}>
        {bundle.logoHref ? (
          <span className="flex h-12 items-center rounded-ui bg-white px-2">
            {/* natural aspect ratio: fit inside a box, never stretch */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={bundle.logoHref} alt="" className="max-h-9 w-auto max-w-[8rem] object-contain" />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="text-ui-lg font-bold">{bundle.companyName}</p>
          <p className="text-ui-sm">Pay sheet</p>
        </div>
        <div className="text-right">
          <p className="text-ui-lg font-bold">{sheet.person}</p>
          <p className="text-ui-sm">Pay date {formatDate(sheet.payDate)}</p>
          {sheet.preview ? <p className="text-ui-sm">Preview made {formatDate(bundle.generatedOn)}</p> : null}
        </div>
      </div>
      {sheet.preview ? <p className="px-4 pt-3 text-ui-sm font-bold uppercase tracking-wide text-black">Preview - not final</p> : null}
      <div className="hidden overflow-x-auto p-4 sm:block">
        <table className="w-full border border-black/30 text-left text-ui-sm text-black">
          <thead style={{ backgroundColor: colors.light }}>
            <tr>
              <th className="p-2">Job · customer · address</th><th className="p-2">Pay type</th>
              {sheet.showMath ? <th className="p-2">How</th> : null}
              <th className="p-2 text-right">Amount</th><th className="p-2 text-right">Running total</th>
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((r, i) => (
              <tr key={i} className="border-t border-black/20">
                <td className="break-words p-2">{r.job || [r.customer, r.address].filter(Boolean).join(' · ')}</td><td className="p-2">{r.payType}</td>
                {sheet.showMath ? <td className="p-2">{r.math ?? ''}</td> : null}
                <td className="p-2 text-right tabular-nums">{formatMoney(r.amount)}</td><td className="p-2 text-right tabular-nums">{formatMoney(r.running)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-2 p-4 sm:hidden">
        {sheet.rows.map((r, i) => (
          <li key={i} className="rounded-ui border border-black/30 p-3 text-ui-sm text-black">
            <div className="flex justify-between gap-3"><span className="font-semibold">{r.payType}</span><span className="font-semibold tabular-nums">{formatMoney(r.amount)}</span></div>
            {r.job || r.customer || r.address ? <p className="break-words">{r.job || [r.customer, r.address].filter(Boolean).join(' · ')}</p> : null}
            {sheet.showMath && r.math ? <p>{r.math}</p> : null}
            <p>Running total {formatMoney(r.running)}</p>
          </li>
        ))}
      </ul>
      {sheet.notes?.length ? (
        <div className="px-4 pb-2 text-ui-sm text-black">
          <p className="font-semibold">Notes</p>
          <ul className="mt-1 flex flex-col gap-1">{sheet.notes.map((n, i) => <li key={i} className="break-words">{n}</li>)}</ul>
        </div>
      ) : null}
      {sheet.carried > 0 ? <p className="px-4 text-ui-sm text-black">{formatMoney(sheet.carried)} is carried to next week (a check cannot go below $0).</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <Button asChild variant="secondary" size="sm"><a href={pdfHref}>Download PDF</a></Button>
        <div className="flex items-center gap-4 rounded-ui px-4 py-3 text-white" style={{ backgroundColor: colors.primary }}>
          <span className="text-ui-sm font-bold">TOTAL TO PAY</span>
          <span className="text-ui-xl font-bold tabular-nums">{formatMoney(sheet.total)}</span>
        </div>
      </div>
    </section>
  )
}

/**
 * Pay sheets in the page: an approved week's real ones, or a PREVIEW of the open week. Each person's sheet is shown here (the same sheet
 * objects the PDF is drawn from) with Download PDF per person and one zip for everyone.
 */
export function PaySheetButton({ periodId, draft }: { periodId: string; draft: boolean }) {
  const [open, setOpen] = React.useState(false)
  const [bundle, setBundle] = React.useState<SheetBundle | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const base = `${API}/pay-sheet?period=${periodId}${draft ? '&preview=1' : ''}`
  const show = async () => {
    setOpen(true)
    setError(null)
    setBundle(null)
    try {
      const r = await fetch(`${base}&format=json`)
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body?.error || 'Could not load the pay sheets')
      setBundle(body as SheetBundle)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <>
      <Button variant="secondary" size="sm" onClick={show}>{draft ? 'Preview pay sheets' : 'Pay sheets'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={draft ? 'Pay sheets (preview)' : 'Pay sheets'} className="sm:max-w-5xl">
          {error ? <p className="text-ui-base text-black">{error}</p> : !bundle ? <p className="text-ui-base text-black">Loading…</p> : (
            <div className="flex flex-col gap-4">
              {bundle.entries.map((e) => <SheetCard key={e.userId} bundle={bundle} entry={e} pdfHref={`${base}&user=${e.userId}`} />)}
            </div>
          )}
          <DialogFooter className="sticky bottom-0 -mx-5 mt-auto border-t border-surface-line bg-surface px-5 pt-3">
            <Button variant="secondary" onClick={() => setOpen(false)}>Close</Button>
            <Button asChild><a href={base}>Download all (zip)</a></Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
