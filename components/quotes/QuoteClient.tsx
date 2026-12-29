'use client'

import CompanyMark from '@/components/CompanyMark'
import { MissingHint, Need, useMissing } from '@/components/customer/missing'
import { CustomerContact, CUSTOMER_LINK, CUSTOMER_PRIMARY, CUSTOMER_SECONDARY } from '@/components/customer/ui'
import { formatDate } from '@/lib/format'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { customerPageVars } from '@/lib/company-look'
import { quantityWithUnit } from '@/lib/price-list'
import { PhotoBanner } from '@/components/ui/photo-banner'
import SignaturePad from '@/components/contracts/SignaturePad'
import DoorCardStep from '@/components/quotes/DoorCardStep'
import { priceQuote } from '@/lib/quotes/pricing'
import { QUOTE_HOLD_WORDS, quoteAgreeLabel, quoteDueText, quoteTaxRows, usd } from '@/lib/quotes/customer-wording'
import type { CustomerPrice, QuoteView } from '@/lib/quotes/load'
import { DOOR_SALE_CANCEL_STATEMENT } from '@/lib/contracts/terms'
import { readRepStep, clearRepStep, type RepStep } from '@/lib/soft-wash-rep-step'
import { shrinkImage } from '@/lib/photo-shrink'

/** A line's price as its own wording states it ("$45 per visit"), or '' when it does not state one plainly. Never worked out. */
function eachPrice(detail: string): string {
  const first = detail.split(' · ')[0]
  return /^\$[\d,]+(\.\d\d)? per (visit|month|year)( \+ tax)?$/.test(first) ? first : ''
}

/** The price beside the button for a quote with no one-time total: one chosen line only, else nothing. */
function statedPrice(chosen: Array<{ detail: string }>, drawn: boolean): { wash?: string; each?: string } {
  if (chosen.length !== 1) return {}
  const parts = chosen[0].detail.split(' · ')
  if (drawn && parts[parts.length - 1] === 'due after the wash' && /^\$[\d,]+(\.\d\d)?$/.test(parts[0])) return { wash: `${parts[0]} · due after the wash` }
  return { each: eachPrice(chosen[0].detail) }
}

/** "3 hours" / "12 yd" for a line bought in more than one: nothing for a single item. */
const qtyLabel = quantityWithUnit

const money = usd

/** A price request that has not answered by now is a failure the customer can retry. */
const PRICE_TIMEOUT_MS = 10_000

/**
 * The customer's quote page (`/q/<token>`, no login, the company's brand only). Tick the optional items and the total, tax
 * and deposit update at once (the SAME pricing function the server re-checks at approval); type your name, tick to agree,
 * Approve. After approval: a receipt and a Pay deposit button (the existing Stripe pay page). Phone first, black text,
 * 44px+ tap targets, inputs 16px+.
 */
export default function QuoteClient({ token, view, held }: { token: string; view: QuoteView | null; /** Held on the server (`quoteHold`): the company only, no quote. */ held?: { why: keyof typeof QUOTE_HOLD_WORDS; company: QuoteView['company'] } }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set([...(view?.options.filter((o) => o.defaultOn).map((o) => o.id) ?? []), ...(view?.recurring.filter((r) => r.optional && r.defaultOn).map((r) => r.id) ?? [])]))
  const [name, setName] = useState(view?.drawnSignature ? view.customerName : '')
  const [signature, setSignature] = useState<string | null>(null)
  const [agree, setAgree] = useState(false)
  const [termsOpen, setTermsOpen] = useState(false)
  const [busy, setBusy] = useState<'approve' | 'deposit' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const [askText, setAskText] = useState('')
  const [askState, setAskState] = useState<'idle' | 'sending' | 'sent'>('idle')
  // Signing on the rep's phone (`?here=1`, opened from "Sign here on my phone"): what the rep entered rides in this tab's sessionStorage.
  const [rep, setRep] = useState<RepStep | null>(null)
  const [consent, setConsent] = useState(false)
  const [code, setCode] = useState('')
  const [codeState, setCodeState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [codeNote, setCodeNote] = useState<string | null>(null)
  const [photo, setPhoto] = useState<string | null>(null)
  useEffect(() => {
    if (!view?.inPerson || !token) return
    if (new URLSearchParams(window.location.search).get('here') === '1') setRep(readRepStep(token))
  }, [view, token])
  const here = !!(rep && view?.inPerson)
  // Just signed on the rep's phone: offer "Save a card for payment" (the route answers only the signed-in rep who made the sale).
  const [signedHere, setSignedHere] = useState(false)
  useEffect(() => setSignedHere(new URLSearchParams(window.location.search).get('here') === 'signed'), [])

  // Line prices off: the browser has no prices to add up, so the server says what each selection costs.
  const pickedKey = Array.from(picked).sort().join(',')
  const [served, setServed] = useState(() => ({ key: pickedKey, price: view?.price }))
  const [priceTry, setPriceTry] = useState(0)
  const updating = !!view?.hideLinePrices && !view.approval && served.key !== pickedKey
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const priceFailed = updating && failedKey === pickedKey
  // The office edited the quote while this page was open: the page reloads, says so, and keeps the typed name.
  const [changed, setChanged] = useState(false)
  useEffect(() => {
    try {
      const kept = window.sessionStorage.getItem(`quote-changed:${token}`)
      if (kept === null) return
      window.sessionStorage.removeItem(`quote-changed:${token}`)
      if (kept) setName(kept)
      setChanged(true)
    } catch {
      // No storage: the reloaded page shows the new quote without the note.
    }
  }, [token])
  const typed = useRef(name)
  typed.current = name
  const reloadChanged = useCallback(() => {
    try {
      window.sessionStorage.setItem(`quote-changed:${token}`, typed.current)
    } catch {
      // No storage: reload anyway.
    }
    window.location.reload()
  }, [token])
  useEffect(() => {
    if (!updating) return
    const stop = new AbortController()
    let left = false
    const timer = window.setTimeout(() => stop.abort(), PRICE_TIMEOUT_MS)
    setFailedKey(null)
    void (async () => {
      const res = await fetch(`/api/q/${token}/price`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectedIds: pickedKey ? pickedKey.split(',') : [] }), signal: stop.signal }).catch(() => null)
      const data = res?.ok ? ((await res.json().catch(() => null)) as { price?: CustomerPrice; fingerprint?: string } | null) : null
      window.clearTimeout(timer)
      if (left) return
      // Closed, approved or the link ended: the reloaded page says which.
      if (res?.status === 409 || res?.status === 404) return window.location.reload()
      if (!data?.price) return setFailedKey(pickedKey)
      if (data.fingerprint !== view!.fingerprint) return reloadChanged()
      setServed({ key: pickedKey, price: data.price })
    })()
    return () => {
      left = true
      window.clearTimeout(timer)
      stop.abort()
    }
  }, [updating, pickedKey, priceTry, token, view, reloadChanged])

  /** Ticking changes what is being agreed to, so the agree box is unticked again. */
  function choose(id: string, on: boolean) {
    setAgree(false)
    setPicked((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const local = useMemo(
    () =>
      view && !view.hideLinePrices
        ? priceQuote({ lines: view.lines, selectedOptionalIds: picked, discountPercent: view.discountPercent, discountAmount: view.discountAmount, tax: view.tax, smallOrderRules: view.smallOrderRules })
        : null,
    [view, picked]
  )
  const price = view?.hideLinePrices ? served.price : local ? { totalCents: local.totalCents, discountCents: local.discountCents, taxRows: quoteTaxRows(local, view!.tax), autoLines: local.autoLines } : null
  // What approving needs, in the order it is checked (the hook runs before the early returns below).
  const need = (filled: boolean, key: string, label: string, message: string) => (filled ? [] : [{ key, label, message }])
  const todo = useMissing(
    !view ? [] : [
      ...need(name.trim().length >= 2, 'name', 'your name', 'Your name is missing.'),
      ...need(!view.drawnSignature || !!signature, 'signature', 'your signature', 'Sign with your finger in the box to approve'),
      ...need(!view.inPerson || consent, 'consent', 'agree to sign electronically', 'Please check the box to agree to sign electronically'),
      ...need(!(here && view.inPerson?.codeRequired) || code.replace(/\D/g, '').length === 6, 'code', 'the code', 'Type the 6-digit code from your email'),
      ...need(agree, 'agree', 'check the box', 'Please check the box to agree'),
    ]
  )
  if (held) {
    return (
      <Shell company={held.company}>
        {held.why === 'saving' ? <SavingNotice token={token} /> : <h1 className="text-xl font-semibold text-[#2c2c2a]">{QUOTE_HOLD_WORDS.unpriced}</h1> /* ui-ok: customer page, the company's look */}
        <CustomerContact phone={held.company.phone} email={null} className="mt-4 !justify-start" />
      </Shell>
    )
  }
  if (!view || !price) return <Shell><h1 className="text-xl font-semibold text-[#2c2c2a]">This link isn’t active</h1><p className="mt-2 text-base text-[#2c2c2a]">Please contact the company that sent it for a new link.</p></Shell>

  const due = quoteDueText({ hasOneTime: view.hasOneTime, totalCents: price.totalCents, deposit: { mode: view.depositMode, percent: view.depositPercent, fixedCents: view.depositFixedCents } })

  if (view.state === 'expired' || view.state === 'unavailable') {
    return (
      <Shell company={view.company}>
        <h1 className="text-xl font-semibold text-[#2c2c2a]">{view.state === 'expired' ? 'This quote has expired' : 'This quote is no longer open'}</h1>
        <p className="mt-2 text-base text-[#2c2c2a]">Please contact us and we’ll send you an updated one.</p>
        <CustomerContact phone={view.company.phone} email={view.company.email} className="mt-4 !justify-start" />
      </Shell>
    )
  }

  async function approve() {
    setError(null)
    if (updating) return
    if (view!.doorNotice === null) return setError('This agreement can’t be signed online yet. Please contact us.')
    if (todo.missing.length > 0) return todo.ask()
    setBusy('approve')
    const common = { typedName: name, selectedIds: Array.from(picked), fingerprint: view!.fingerprint, agreed: true, ...(view!.drawnSignature ? { signature } : {}) }
    const res = await fetch(here ? '/api/canvass/soft-wash/in-person' : `/api/q/${token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(here ? { ...common, ...repBody(), action: 'sign', consent: { accepted: true, version: view!.inPerson!.disclosure.version }, code, photo } : { ...common, ...(view!.inPerson ? { consent: { accepted: consent, version: view!.inPerson.disclosure.version } } : {}) }),
    }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; changed?: boolean; saveCard?: boolean }) : {}
    if (!res || !res.ok) {
      setBusy(null)
      if (data.changed) return reloadChanged()
      return setError(data.error || 'Something went wrong. Please try again.')
    }
    setDone(true)
    if (here) {
      clearRepStep(token)
      window.location.replace(`/q/${token}${data.saveCard ? '?here=signed' : ''}`)
      return
    }
    window.location.reload()
  }

  function repBody() {
    return { token, customerEmail: rep!.email, customerPhone: rep!.phone, gps: rep!.gps }
  }

  async function sendCode() {
    setError(null)
    setCodeState('sending')
    const res = await fetch('/api/canvass/soft-wash/in-person', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...repBody(), action: 'code' }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; sentTo?: string }) : {}
    if (!res || !res.ok) {
      setCodeState('idle')
      return setError(data.error || 'No connection. Try again.')
    }
    setCodeState('sent')
    setCodeNote(`Code sent to ${data.sentTo ?? 'your email'}. It works for 10 minutes.`)
  }

  async function takePhoto(file: File | undefined) {
    if (!file) return
    try {
      const blob = await shrinkImage(file)
      const url = await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = bad; r.readAsDataURL(blob) })
      setPhoto(url)
    } catch {
      setError('That photo could not be used. Take it again or skip it.')
    }
  }

  async function sendChanges() {
    setError(null)
    if (!askText.trim()) return setError('Write what you would like changed first.')
    setAskState('sending')
    const res = await fetch(`/api/q/${token}/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: askText }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {}
    if (!res || !res.ok) {
      setAskState('idle')
      return setError(data.error || 'Something went wrong. Please try again or call us.')
    }
    setAskState('sent')
  }

  async function payDeposit() {
    setError(null)
    setBusy('deposit')
    const res = await fetch(`/api/q/${token}/deposit`, { method: 'POST' }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { url?: string; error?: string }) : {}
    if (!res || !res.ok || !data.url) {
      setBusy(null)
      return setError(data.error || 'Something went wrong. Please try again.')
    }
    window.location.assign(data.url)
  }

  const a = view.approval
  const chosenRecurring = view.recurring.filter((r) => !r.optional || picked.has(r.id))
  const barPrice = statedPrice(chosenRecurring, !!view.drawnSignature)
  // Beside a one-time total: every chosen recurring line's price, so none is approved unseen. One that cannot be read = none shown.
  const plus = chosenRecurring.map((r) => eachPrice(r.detail))
  const plusText = plus.length > 0 && plus.every(Boolean) ? plus.map((p) => `+ ${p}`).join(', ') : ''
  const totalText = !updating ? money(price.totalCents) : priceFailed ? 'Not updated' : 'Updating…'
  const retry = priceFailed ? (
    <div role="alert" data-testid="price-failed" className="flex flex-wrap items-center justify-between gap-x-3 py-1">
      <span className="text-base font-semibold text-[#9b1c1c]">We could not update your total.</span>
      <button type="button" onClick={() => { setFailedKey(null); setPriceTry((n) => n + 1) }} className={`${CUSTOMER_LINK} px-2`}>Retry</button>
    </div>
  ) : null

  return (
    <Shell company={view.company} bottomBar={!a}>
      <div className="min-w-0">
      <h1 className="text-2xl font-semibold text-[#2c2c2a]">Your {(view.company.word || 'quote').toLowerCase()} from {view.company.name}</h1>
      <p className="mt-1 text-base font-semibold text-[#2c2c2a]">{view.title}{view.number ? ` · ${view.number}` : ''}</p>
      {view.customerName || view.address ? <p className="mt-1 text-base text-[#2c2c2a]">{[view.customerName ? `For ${view.customerName}` : '', view.address].filter(Boolean).join(' · ')}</p> : null}
      {view.scope ? <p className="mt-3 whitespace-pre-line text-base text-[#2c2c2a]">{view.scope}</p> : null}
      {changed && !a ? <p role="status" className="mt-4 rounded-ui border border-[#211F1D] bg-[#f1efe8] p-3 text-base font-semibold text-[#2c2c2a]">We changed this quote while you had it open. Please look it over again before you approve.</p> : null}

      {a ? (
        <div className="mt-5 rounded-xl border border-[#1f7a3d] bg-[#e8f5ec] p-4">
          <h2 className="text-xl font-semibold text-[#2c2c2a]">Approved — thank you!</h2>
          <p className="mt-1 text-base text-[#2c2c2a]">Approved by {a.typedName} on {formatDate(a.approvedAt)}.</p>
          {a.copyHref ? <p className="mt-2"><a href={a.copyHref} className="inline-flex min-h-[44px] items-center text-base font-semibold underline underline-offset-4">Download your approved copy (PDF)</a></p> : null}
          {a.chosenNames.length > 0 ? <p className="mt-2 text-base text-[#2c2c2a]">Included: {a.chosenNames.join(', ')}</p> : null}
          {view.hasOneTime ? <p className="mt-2 text-lg font-semibold text-[#2c2c2a]">Total {money(a.totalCents)}</p> : null}
          {a.depositState === 'paid' ? <p className="mt-1 text-base font-semibold text-[#2c2c2a]">Deposit {money(a.depositCents)} paid. Thank you!</p> : null}
          {a.depositState === 'due' ? (
            <>
              <p className="mt-1 text-base text-[#2c2c2a]">A deposit of {money(a.depositCents)} is due.</p>
              {a.canPayOnline ? (
                <button type="button" onClick={() => void payDeposit()} disabled={busy !== null} className={`${CUSTOMER_PRIMARY} mt-3 w-full`}>
                  {busy === 'deposit' ? 'Opening…' : `Pay ${money(a.depositCents)} deposit`}
                </button>
              ) : (
                <p className="mt-1 text-base text-[#2c2c2a]">We’ll be in touch about paying it.</p>
              )}
            </>
          ) : null}
          {a.depositState === 'pending' ? <p className="mt-1 text-base text-[#2c2c2a]">We’re finishing setting this up. Please check back in a few minutes.</p> : null}
          {error ? <p role="alert" className="mt-2 text-base font-semibold text-[#9b1c1c]">{error}</p> : null}
        </div>
      ) : null}

      {a && signedHere ? <DoorCardStep token={token} /> : null}

      {view.required.length > 0 ? (
        <section className="mt-6" aria-label="Included">
          <h2 className="text-lg font-semibold text-[#2c2c2a]">Included</h2>
          <ul className="mt-2 divide-y divide-[#e5e3dc] rounded-xl border border-[#d6d3c9]">
            {view.required.map((l) => (
              <li key={l.id} className="flex items-start justify-between gap-3 p-3">
                <LineWithPhoto src={l.imageUrl} alt={l.name}><span className="text-base text-[#2c2c2a]"><span className="font-semibold">{l.name}</span>{qtyLabel(l.quantity, l.unit) ? <span data-testid="line-qty" className="block text-sm">Quantity: {qtyLabel(l.quantity, l.unit)}</span> : null}{l.description ? <span className="block text-sm">{l.description}</span> : null}</span></LineWithPhoto>
                {l.cents === undefined ? null : <span className="shrink-0 text-base font-semibold tabular-nums text-[#2c2c2a]">{money(l.cents)}</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.options.length > 0 ? (
        <section className="mt-6" aria-label="Optional extras">
          <h2 className="text-lg font-semibold text-[#2c2c2a]">{a ? 'Optional extras' : 'Optional extras — check what you want'}</h2>
          <ul className="mt-2 space-y-2">
            {view.options.map((o) => {
              const on = a ? a.chosenNames.includes(o.name) : picked.has(o.id)
              return (
                <li key={o.id}>
                  <label className={`flex min-h-[56px] items-start gap-3 rounded-xl border p-3 ${on ? 'border-[#211F1D] bg-[#f1efe8]' : 'border-[#d6d3c9]'} ${a ? '' : 'cursor-pointer'}`}>
                    <input
                      type="checkbox"
                      className="mt-1 h-6 w-6 shrink-0 accent-[var(--cust-btn,#211f1d)]"
                      checked={on}
                      disabled={!!a}
                      onChange={(e) => choose(o.id, e.target.checked)}
                    />
                    <LineWithPhoto src={o.imageUrl} alt={o.name} grow><span className="text-base text-[#2c2c2a]"><span className="font-semibold">{o.name}</span>{qtyLabel(o.quantity, o.unit) ? <span data-testid="line-qty" className="block text-sm">Quantity: {qtyLabel(o.quantity, o.unit)}</span> : null}{o.description ? <span className="block text-sm">{o.description}</span> : null}</span></LineWithPhoto>
                    {o.cents === undefined ? null : <span className="shrink-0 text-base font-semibold tabular-nums text-[#2c2c2a]">{money(o.cents)}</span>}
                  </label>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {view.hasOneTime ? (
      <section className="mt-6 rounded-xl bg-[#f1efe8] p-4" aria-label="Total" aria-live="polite">
        {a ? null : (
          <>
            {view.hideLinePrices ? price.autoLines.map((l) => <Row key={l.id} label={l.name} value="Added to total" />) : local!.autoLines.map((l) => <Row key={l.id} label={l.name} value={money(l.cents)} />)}
            {local ? <Row label="Subtotal" value={money(local.subtotalCents)} /> : null}
            {price.discountCents > 0 ? <Row label="Discount" value={`-${money(price.discountCents)}`} /> : null}
            {updating ? null : price.taxRows.map((r) => <Row key={r.label} label={r.label} value={money(r.cents)} />)}
          </>
        )}
        <div className="flex items-baseline justify-between pt-1">
          <span className="text-lg font-semibold text-[#2c2c2a]">Total</span>
          <span data-testid="quote-total" className="text-3xl font-semibold tabular-nums text-[#2c2c2a]">{a ? money(a.totalCents) : totalText}</span>
        </div>
        {retry}
        {!a && !updating && due && due.cents > 0 ? <Row label={due.label} value={money(due.cents)} bold /> : null}
      </section>
      ) : null}

      {view.recurring.length > 0 ? (
        <section className="mt-6" aria-label="Recurring service">
          <h2 className="text-lg font-semibold text-[#2c2c2a]">{view.drawnSignature ? 'Your service' : 'Recurring service'}</h2>
          <ul className="mt-2 space-y-2">
            {view.recurring.map((r) => {
              const on = !r.optional || (a ? a.chosenNames.includes(r.name) : picked.has(r.id))
              return (
                <li key={r.id}>
                  {/* With a photo the banner sits INSIDE the label (tapping it ticks an optional plan) and the label clips it to the same corners. */}
                  <label className={`${r.imageUrl ? 'block overflow-hidden' : 'flex min-h-[56px] items-start gap-3 p-3'} rounded-xl border ${on ? 'border-[#211F1D] bg-[#f1efe8]' : 'border-[#d6d3c9]'} ${r.optional && !a ? 'cursor-pointer' : ''}`}>
                    {r.imageUrl ? <PhotoBanner src={r.imageUrl} alt={r.name} /> : null}
                    <span className={r.imageUrl ? 'flex min-h-[56px] items-start gap-3 p-3' : 'contents'}>
                      {r.optional ? (
                        <input
                          type="checkbox"
                          className="mt-1 h-6 w-6 shrink-0 accent-[var(--cust-btn,#211f1d)]"
                          checked={on}
                          disabled={!!a}
                          onChange={(e) => choose(r.id, e.target.checked)}
                        />
                      ) : null}
                      <span className="flex-1 text-base text-[#2c2c2a]">
                        <span className="font-semibold">{r.name}</span>
                        <span data-testid="recurring-detail" className="block text-base">{r.detail}</span>
                        {r.description ? <span className="block text-sm">{r.description}</span> : null}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {view.recurringTerms.map((t) => <p key={t} className="mt-2 text-base text-[#2c2c2a]">{t}</p>)}
        </section>
      ) : null}

      {!a ? (
        <>
          {view.terms ? (
            <section className="mt-5">
              <button type="button" onClick={() => setTermsOpen(!termsOpen)} aria-expanded={termsOpen} className={CUSTOMER_LINK}>
                {termsOpen ? 'Hide terms' : 'Read the terms'}
              </button>
              {termsOpen ? <p className="mt-2 whitespace-pre-line rounded-lg border border-[#d6d3c9] p-3 text-sm text-[#2c2c2a]">{view.terms}</p> : null}
            </section>
          ) : null}
          <section className="mt-5" aria-label="Ask for changes">
            {askState === 'sent' ? (
              <p role="status" className="rounded-lg border border-[#1f7a3d] bg-[#e8f5ec] p-3 text-base font-semibold text-[#2c2c2a]">Thanks. We got your message and will get back to you.</p>
            ) : askOpen ? (
              <div>
                <label className="block">
                  <span className="text-base font-semibold text-[#2c2c2a]">What would you like changed?</span>
                  <textarea value={askText} onChange={(e) => setAskText(e.target.value)} rows={4} maxLength={1500} className="mt-1 w-full rounded-lg border border-[#a8a69f] p-3 text-base text-[#2c2c2a]" />
                </label>
                <div className="mt-2 flex gap-3">
                  <button type="button" onClick={() => void sendChanges()} disabled={askState === 'sending'} className={`${CUSTOMER_SECONDARY} flex-1`}>{askState === 'sending' ? 'Sending…' : 'Send to us'}</button>
                  <button type="button" onClick={() => setAskOpen(false)} className="min-h-[48px] px-4 text-base font-semibold text-[#2c2c2a]">Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setAskOpen(true)} className={`${CUSTOMER_SECONDARY} w-full`}>Ask for changes</button>
            )}
          </section>
          {view.doorNotice ? <DoorNotice n={view.doorNotice} /> : null}
          {view.doorNotice === null ? <p role="alert" className="mt-5 rounded-ui border border-[#9b1c1c] p-3 text-base font-semibold text-[#9b1c1c]">This agreement can’t be signed online yet. Please contact us.</p> : null}
          {view.inPerson ? (
            <section className="mt-5 rounded-ui border border-[#211F1D] p-4" aria-label="Sign electronically" data-testid="in-person">
              {here ? <p className="text-base font-semibold text-[#2c2c2a]">Signing on our representative’s phone</p> : null}
              <h2 className="mt-1 text-lg font-semibold text-[#2c2c2a]">{view.inPerson!.disclosure.heading}</h2>
              {view.inPerson!.disclosure.paragraphs.map((p) => <p key={p} className="mt-2 text-base text-[#2c2c2a]">{p}</p>)}
              <Need name="consent" flag={todo.flag('consent')}>
              <label className="mt-3 flex min-h-[44px] items-start gap-3 text-base text-[#2c2c2a]">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-6 w-6 shrink-0 accent-[var(--cust-btn,#211f1d)]" />
                <span>{view.inPerson!.disclosure.checkboxLabel}</span>
              </label>
              </Need>
              {here && view.inPerson!.codeRequired ? (
                <div className="mt-4">
                  <p className="text-base text-[#2c2c2a]">We’ll email a 6-digit code to <span className="font-semibold">{rep!.sentTo}</span>. Type it here to sign.</p>
                  <button type="button" onClick={() => void sendCode()} disabled={codeState === 'sending'} className={`${CUSTOMER_SECONDARY} mt-2 w-full`}>
                    {codeState === 'sending' ? 'Sending…' : codeState === 'sent' ? 'Send a new code' : 'Send my code'}
                  </button>
                  {codeNote ? <p role="status" className="mt-2 text-base text-[#2c2c2a]">{codeNote}</p> : null}
                  <Need name="code" flag={todo.flag('code')}>
                  <label className="mt-3 block">
                    <span className="text-base font-semibold text-[#2c2c2a]">Code</span>
                    <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" className="mt-1 min-h-[48px] w-full rounded-ui border border-[#a8a69f] bg-white px-3 text-xl tracking-[0.3em] text-[#2c2c2a]" />
                  </label>
                  </Need>
                </div>
              ) : null}
              {here ? <label className="mt-4 block">
                <span className="text-base font-semibold text-[#2c2c2a]">Take a photo (optional)</span>
                <input type="file" accept="image/*" capture="environment" onChange={(e) => void takePhoto(e.target.files?.[0])} className="mt-1 block min-h-[48px] w-full text-base text-[#2c2c2a]" />
              </label> : null}
              {here && photo ? <p className="mt-1 text-base text-[#2c2c2a]">Photo added.</p> : null}
            </section>
          ) : null}
          <section className="mt-5" aria-label="Approve">
            {view.doorNotice ? <p className="mb-3 text-base font-bold text-[#2c2c2a]" data-testid="cancel-statement">{DOOR_SALE_CANCEL_STATEMENT}</p> : null}
            <Need name="name" flag={todo.flag('name')}>
            <label className="block">
              <span className="text-base font-semibold text-[#2c2c2a]">{view.drawnSignature ? 'Your full name' : 'Type your full name to approve'}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className="mt-1 min-h-[48px] w-full rounded-lg border border-[#a8a69f] bg-white px-3 text-base text-[#2c2c2a]" />
            </label>
            </Need>
            {view.drawnSignature ? (
              <Need name="signature" flag={todo.flag('signature')}>
              <div className="mt-3" data-testid="quote-signature">
                <span className="text-base font-semibold text-[#2c2c2a]">Sign with your finger</span>
                <div className="mt-1">
                  <SignaturePad onChange={setSignature} value={signature} />
                </div>
              </div>
              </Need>
            ) : null}
            <Need name="agree" flag={todo.flag('agree')}>
            <label className="mt-3 flex min-h-[44px] items-start gap-3 text-base text-[#2c2c2a]">
              <input type="checkbox" checked={agree} disabled={updating} onChange={(e) => setAgree(e.target.checked)} className="mt-1 h-6 w-6 shrink-0 accent-[var(--cust-btn,#211f1d)]" />
              <span>{updating && view.hasOneTime ? `I approve this quote${view.terms ? ' and agree to the terms' : ''}.` : quoteAgreeLabel({ hasOneTime: view.hasOneTime, drawnSignature: !!view.drawnSignature, hasRecurring: view.recurring.length > 0, hasTerms: !!view.terms, totalCents: price.totalCents })}</span>
            </label>
            </Need>
          </section>
        </>
      ) : null}

      <CustomerContact phone={view.company.phone} email={view.company.email} className="mt-6 border-t border-[#e5e3dc] pt-4" />

      </div>

      {!a ? (
        // One element, two places: a bar at the bottom of a phone, a card that stays in view at the right from lg.
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-[#d6d3c9] bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:sticky lg:top-6 lg:rounded-2xl lg:border lg:p-5 lg:shadow-sm" data-testid="approve-bar">
          {retry ? <div className="mx-auto max-w-xl">{retry}</div> : null}
          {error ? <p role="alert" className="mx-auto mb-2 max-w-xl text-base font-semibold text-[#9b1c1c]">{error}</p> : null}
          <div className="mx-auto flex max-w-xl flex-col lg:flex-col-reverse">
          {view.doorNotice === null || done ? null : <MissingHint missing={todo.missing} onGo={() => todo.ask()} className="justify-center" />}
          <div className="flex items-center gap-3 lg:flex-col lg:items-stretch">
            <div className="min-w-0 flex-1 text-[#2c2c2a]">{view.hasOneTime ? <><div className="text-sm font-semibold">Total</div><div className="text-xl font-semibold tabular-nums lg:text-3xl">{totalText}</div>{plusText ? <div data-testid="bar-plus" className="text-base font-semibold tabular-nums">{plusText}</div> : null}</> : barPrice.wash ? <div data-testid="bar-price" className="text-base font-semibold">{barPrice.wash}</div> : <>{barPrice.each ? <div data-testid="bar-price" className="text-lg font-semibold tabular-nums">{barPrice.each}</div> : null}<div className="text-base font-semibold">{due?.label}</div></>}</div>
            <button type="button" onClick={() => void approve()} disabled={busy !== null || done || updating} className={`${CUSTOMER_PRIMARY} flex-1 lg:w-full lg:flex-none`}>
              {busy === 'approve' ? 'Approving…' : 'Approve'}
            </button>
          </div>
          </div>
        </div>
      ) : null}
    </Shell>
  )
}

/** The door-sale Notice of Cancellation (16 CFR 429), filled in as if signed now: seller, transaction day, cancel-by day. */
function DoorNotice({ n }: { n: NonNullable<QuoteView['doorNotice']> }) {
  return (
    <section className="mt-5 rounded-ui border border-[#2c2c2a] p-4" aria-label="Notice of cancellation" data-testid="door-notice">
      <h2 className="text-lg font-bold uppercase text-[#2c2c2a]">{n.title}</h2>
      <p className="mt-2 text-base font-bold text-[#2c2c2a]">Date of transaction: {n.transactionDate}</p>
      {n.paragraphs.map((p) => <p key={p} className="mt-2 text-base font-bold text-[#2c2c2a]">{p}</p>)}
      <p className="mt-2 whitespace-pre-line text-base font-bold text-[#2c2c2a]">{n.seller.join('\n')}</p>
      <p className="mt-2 text-base font-bold text-[#2c2c2a]">{n.deadlineLine}.</p>
      <p className="mt-2 text-base text-[#2c2c2a]">Two copies of this notice come with your signed agreement.</p>
    </section>
  )
}

/** A one-time line's text, with its price-book photo (a fixed 64px square, so the page does not jump) when it has one. No photo = the text exactly as before. */
function LineWithPhoto({ src, alt, grow, children }: { src?: string; alt: string; grow?: boolean; children: React.ReactNode }) {
  if (!src) return grow ? <span className="flex-1">{children}</span> : <>{children}</>
  return (
    <span className="flex min-w-0 flex-1 items-start gap-3">
      <img src={src} alt={alt} width={64} height={64} loading="lazy" decoding="async" className="h-16 w-16 shrink-0 rounded-ui bg-[#f1efe8] object-cover" />
      <span className="min-w-0 flex-1">{children}</span>
    </span>
  )
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex justify-between py-0.5 text-base text-[#2c2c2a]">
      <span className={bold ? 'font-semibold' : ''}>{label}</span>
      <span className={`tabular-nums ${bold ? 'font-semibold' : ''}`}>{value}</span>
    </div>
  )
}

/** A save is half way: reload once by itself, and if it is still so, ask them to try again (never a reload loop). */
function SavingNotice({ token }: { token: string }) {
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const key = `quote-saving:${token}`
    try {
      if (Date.now() - Number(window.sessionStorage.getItem(key)) < 60_000) return setStuck(true)
    } catch {
      return setStuck(true)
    }
    const timer = window.setTimeout(() => {
      try {
        window.sessionStorage.setItem(key, String(Date.now()))
      } catch {
        return setStuck(true)
      }
      window.location.reload()
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [token])
  return <h1 role="status" className="text-xl font-semibold text-[#2c2c2a]">{stuck ? 'We could not finish that just now. Please try again in a moment.' : QUOTE_HOLD_WORDS.saving}</h1> // ui-ok: customer page, the company's look
}

function Shell({ children, company, bottomBar }: { children: React.ReactNode; company?: QuoteView['company']; bottomBar?: boolean }) {
  return (
    <main style={customerPageVars(company?.color)} className={`mx-auto min-h-screen max-w-xl bg-white px-4 py-5 text-[#2c2c2a] ${bottomBar ? 'pb-32 lg:max-w-5xl lg:px-6 lg:pb-10' : 'pb-10'}`}>
      {company ? (
        <header className="mb-4 flex items-center gap-3">
          <CompanyMark name={company.name} logoHref={company.logoHref} />
        </header>
      ) : null}
      {bottomBar ? <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-8">{children}</div> : children}
    </main>
  )
}
