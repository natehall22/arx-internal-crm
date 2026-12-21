'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { DOOR_SALE_CANCEL_STATEMENT } from '@/lib/contracts/terms'
import { dollars as money } from '@/lib/soft-wash'
import { saveRepStep, tokenFromQuoteUrl } from '@/lib/soft-wash-rep-step'

/**
 * "Sell soft wash" on a canvass pin (lib/soft-wash-db.ts `sellSoftWashAtPin` behind POST /api/canvass/soft-wash). The rep confirms the
 * homeowner's name / phone / email (prefilled from the pin), picks the wash day from the sub's open days, keeps the standard price or
 * types a bigger one for a very large house, then opens the signing page for the homeowner to sign with a finger.
 *
 * Double tap / retry: a ref is armed before the first await, and the request key is kept per pin AND per answer set in sessionStorage,
 * so a reopened sheet that sends the same sale again gets the same quote and link back instead of a second sale. Nothing about money
 * is stored on the device (the key and a hash of the inputs only).
 */
type Day = { date: string; label: string }
type Setup = { enabled: boolean; reason: string | null; priceCents?: number; priceLabel?: string; days: Day[] }
type Done = { url: string; dateLabel: string; priceCents: number; proposalNumber: string | null }


function newKey(): string {
  const a = new Uint8Array(16)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** One key per pin and answer set: the same answers again (a retry) reuse it; changed answers are a new sale. */
function keyFor(leadId: string, answers: string): string {
  const slot = `softwash-key:${leadId}`
  try {
    const raw = sessionStorage.getItem(slot)
    const saved = raw ? (JSON.parse(raw) as { key?: string; answers?: string }) : null
    if (saved?.key && saved.answers === answers) return saved.key
    const key = newKey()
    sessionStorage.setItem(slot, JSON.stringify({ key, answers }))
    return key
  } catch {
    return newKey()
  }
}

export default function SoftWashSell({ leadId, name, phone, email, address }: { leadId: string; name: string; phone: string; email: string; address: string }) {
  const [setup, setSetup] = useState<Setup | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let live = true
    void fetch('/api/canvass/soft-wash', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Setup | null) => { if (live && d) setSetup(d) })
      .catch(() => null)
    return () => { live = false }
  }, [])

  if (!setup) return null
  if (!setup.enabled) return setup.reason ? <p className="text-sm text-gray-900">Soft wash: {setup.reason}</p> : null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl border-2 border-sky-700 bg-white px-4 text-base font-semibold text-sky-900 active:bg-sky-50">
        <span aria-hidden>💧</span> Sell soft wash
      </button>
      {/* Portal: the pin modal is a <form>; Enter in the sheet must never submit the pin. */}
      {open ? createPortal(<SoftWashSheet setup={setup} leadId={leadId} initial={{ name, phone, email }} address={address} onClose={() => setOpen(false)} />, document.body) : null}
    </>
  )
}

function SoftWashSheet({ setup, leadId, initial, address, onClose }: { setup: Setup; leadId: string; initial: { name: string; phone: string; email: string }; address: string; onClose: () => void }) {
  const [name, setName] = useState(initial.name)
  const [phone, setPhone] = useState(initial.phone)
  const [email, setEmail] = useState(initial.email)
  const [date, setDate] = useState('')
  const [big, setBig] = useState(false)
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Done | null>(null)
  const lock = useRef(false)
  const standard = setup.priceCents ?? 30000

  async function sell() {
    if (lock.current) return
    lock.current = true
    setError(null)
    const priceCents = big ? Math.round(Number(custom.replace(/[$,\s]/g, '')) * 100) : null
    if (name.trim().length < 2) { lock.current = false; return setError('Enter the homeowner’s name') }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { lock.current = false; return setError('Enter the homeowner’s email (the pay link goes there)') }
    if (!date) { lock.current = false; return setError('Pick the wash day') }
    if (big && (!Number.isFinite(priceCents) || (priceCents ?? 0) < standard)) { lock.current = false; return setError(`A big house price can’t be less than ${money(standard)}`) }
    setBusy(true)
    const answers = JSON.stringify([name.trim(), phone.trim(), email.trim().toLowerCase(), date, priceCents])
    const res = await fetch('/api/canvass/soft-wash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId, name, phone, email, date, priceCents, requestKey: keyFor(leadId, answers) }),
    }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as Partial<Done> & { error?: string }) : {}
    setBusy(false)
    lock.current = false
    if (!res || !res.ok || !data.url) return setError(data.error || 'No connection. Check your signal and tap Sell again.')
    setDone({ url: data.url, dateLabel: data.dateLabel ?? date, priceCents: data.priceCents ?? standard, proposalNumber: data.proposalNumber ?? null })
  }

  function close() {
    // A finished sale frees the key: the next sale at this house is a new one.
    if (done) try { sessionStorage.removeItem(`softwash-key:${leadId}`) } catch { /* private mode */ }
    onClose()
  }

  const input = 'mt-1 min-h-[48px] w-full rounded-xl border border-gray-400 bg-white px-3 text-base text-gray-900'
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50" role="dialog" aria-modal="true" aria-label="Sell soft wash">
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white text-gray-900">
        <div className="flex items-center justify-between border-b bg-gray-50 px-4 py-3">
          <h2 className="text-lg font-semibold text-gray-900">Sell soft wash</h2>
          <button type="button" onClick={close} className="min-h-[44px] px-3 text-base font-semibold text-gray-900 underline">Close</button>
        </div>
        {done ? (
          <SignChoice done={done} email={email} phone={phone} />
        ) : (
          <div className="space-y-4 overflow-y-auto p-4 pb-safe">
            {address ? <p className="text-base text-gray-900">{address}</p> : null}
            <label className="block text-sm font-medium text-gray-900">Homeowner name
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className={input} />
            </label>
            <label className="block text-sm font-medium text-gray-900">Email (the pay link goes here)
              <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" className={input} />
            </label>
            <label className="block text-sm font-medium text-gray-900">Phone
              <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" className={input} />
            </label>
            <label className="block text-sm font-medium text-gray-900">Wash day
              <select value={date} onChange={(e) => setDate(e.target.value)} className={input}>
                <option value="">{setup.days.length ? 'Pick a day' : 'No open days — ask the office'}</option>
                {setup.days.map((d) => <option key={d.date} value={d.date}>{d.label}</option>)}
              </select>
            </label>
            <div className="rounded-xl border border-gray-300 p-3">
              <p className="text-base font-semibold text-gray-900">Price: {big ? 'custom' : `${money(standard)} (most houses)`}</p>
              <label className="mt-2 flex min-h-[44px] items-center gap-3 text-base text-gray-900">
                <input type="checkbox" className="h-6 w-6" checked={big} onChange={(e) => setBig(e.target.checked)} />
                Very large house — custom price
              </label>
              {big ? (
                <label className="mt-2 block text-sm font-medium text-gray-900">Price ($, at least {money(standard)})
                  <input value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="decimal" className={input} />
                </label>
              ) : null}
            </div>
            {error ? <p role="alert" className="text-base font-semibold text-red-800">{error}</p> : null}
            <button type="button" onClick={() => void sell()} disabled={busy} className="min-h-[56px] w-full rounded-xl bg-sky-800 px-4 text-lg font-bold text-white active:bg-sky-900 disabled:bg-gray-200 disabled:text-gray-900">
              {busy ? 'Saving…' : 'Sell soft wash'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * After the sale: "Sign here on my phone" (the customer signs on this phone: the rep confirms the customer's OWN email + mobile and
 * that the cancellation rights were read aloud, then hands the phone over) or "Send link" (the customer signs on their own phone).
 */
function SignChoice({ done, email: soldEmail, phone: soldPhone }: { done: Done; email: string; phone: string }) {
  const [step, setStep] = useState<'choose' | 'here'>('choose')
  const [email, setEmail] = useState(soldEmail.trim())
  const [phone, setPhone] = useState(soldPhone.trim())
  const [readAloud, setReadAloud] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const token = tokenFromQuoteUrl(done.url)
  const input = 'mt-1 min-h-[48px] w-full rounded-xl border border-gray-400 bg-white px-3 text-base text-gray-900'

  async function sendLink() {
    setNote(null)
    try {
      if (navigator.share) await navigator.share({ url: done.url })
      else {
        await navigator.clipboard.writeText(done.url)
        setNote('Link copied. Paste it in a text to the homeowner.')
      }
    } catch {
      /* share sheet closed */
    }
  }

  function position(): Promise<{ lat: number; lng: number; accuracyM: number | null } | null> {
    return new Promise((ok) => {
      if (!navigator.geolocation) return ok(null)
      navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy ?? null }), () => ok(null), { timeout: 5000, maximumAge: 60_000 })
    })
  }

  async function handOver() {
    if (busy) return
    setError(null)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter the homeowner’s own email')
    if (!readAloud) return setError('Read the cancellation rights aloud, then tick the box')
    setBusy(true)
    const gps = await position()
    const res = await fetch('/api/canvass/soft-wash/in-person', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'check', token, customerEmail: email, customerPhone: phone, readAloud: true, gps }) }).catch(() => null)
    const data = res ? ((await res.json().catch(() => ({}))) as { error?: string; sentTo?: string }) : {}
    setBusy(false)
    if (!res || !res.ok) return setError(data.error || 'No connection. Check your signal and try again.')
    saveRepStep(token, { email: email.trim().toLowerCase(), phone: phone.trim() || null, readAloud: true, gps, sentTo: data.sentTo ?? '' })
    window.location.assign(`/q/${token}?here=1`)
  }

  if (step === 'here') {
    return (
      <div className="space-y-4 overflow-y-auto p-4 pb-safe" data-testid="sign-here-step">
        <label className="block text-sm font-medium text-gray-900">Homeowner’s own email (required)
          <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="off" className={input} />
        </label>
        <label className="block text-sm font-medium text-gray-900">Homeowner’s mobile
          <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="off" className={input} />
        </label>
        <div className="rounded-xl border-2 border-gray-900 p-3">
          <p className="text-sm font-semibold text-gray-900">Read this to the homeowner:</p>
          <p className="mt-1 text-base font-bold text-gray-900">{DOOR_SALE_CANCEL_STATEMENT}</p>
          <label className="mt-3 flex min-h-[44px] items-center gap-3 text-base text-gray-900">
            <input type="checkbox" className="h-6 w-6 shrink-0" checked={readAloud} onChange={(e) => setReadAloud(e.target.checked)} />
            I read the cancellation rights aloud
          </label>
        </div>
        {/* 16 CFR 429.1: the notice must be in the language of the sale. No checked Spanish text yet (owner to supply): off. */}
        <label className="flex min-h-[44px] items-start gap-3 text-base text-gray-900">
          <input type="checkbox" className="mt-1 h-6 w-6 shrink-0" disabled checked={false} readOnly aria-describedby="sw-spanish-note" />
          <span>
            Sale made in Spanish
            <span id="sw-spanish-note" className="block text-sm text-gray-900">Not available yet: the Spanish notice has to be checked first. If you sold in Spanish, call the office before the homeowner signs.</span>
          </span>
        </label>
        {error ? <p role="alert" className="text-base font-semibold text-red-800">{error}</p> : null}
        <button type="button" onClick={() => void handOver()} disabled={busy} className="min-h-[56px] w-full rounded-xl bg-sky-800 px-4 text-lg font-bold text-white active:bg-sky-900 disabled:bg-gray-200 disabled:text-gray-900">
          {busy ? 'Checking…' : 'Hand the phone to the homeowner'}
        </button>
        <button type="button" onClick={() => setStep('choose')} className="min-h-[44px] w-full text-base font-semibold text-gray-900 underline">Back</button>
      </div>
    )
  }
  return (
    <div className="space-y-4 overflow-y-auto p-4">
      <p className="text-base text-gray-900">Saved. How will the homeowner sign?</p>
      <p className="text-base text-gray-900"><span className="font-semibold">{done.dateLabel}</span> · {money(done.priceCents)} · due after the wash</p>
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => setStep('here')} className="min-h-[56px] rounded-xl bg-sky-800 px-3 text-base font-bold text-white active:bg-sky-900">
          Sign here on my phone
        </button>
        <button type="button" onClick={() => void sendLink()} className="min-h-[56px] rounded-xl border-2 border-gray-900 bg-white px-3 text-base font-bold text-gray-900">
          Send link
        </button>
      </div>
      {note ? <p role="status" className="text-base text-gray-900">{note}</p> : null}
    </div>
  )
}
