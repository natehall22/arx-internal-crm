'use client'

import { useCallback, useEffect, useState } from 'react'

import { CUSTOMER_LINK, CUSTOMER_PRIMARY, CUSTOMER_SECONDARY } from '@/components/customer/ui'
import { QrCode } from '@/components/ui/QrCode'

type State = 'off' | 'ask' | 'saved' | 'on_file' | 'closed'
const CHECK_EVERY_MS = 4000

/**
 * "Save a card for payment", right after a door sale is signed on the rep's phone (web; the iPhone twin is SaveCardStep.swift). The
 * customer saves the card on their OWN phone; this screen only learns that one is saved. Anyone who is not the rep who made the sale
 * gets nothing here. Never queued: with no signal it says so. Skip is always there.
 */
export default function DoorCardStep({ token }: { token: string }) {
  const [state, setState] = useState<State>('off')
  const [when, setWhen] = useState('')
  const [canText, setCanText] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [busy, setBusy] = useState<'qr' | 'text' | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cannotCheck, setCannotCheck] = useState(false)

  const read = useCallback(async (check: boolean): Promise<void> => {
    const res = await fetch(`/api/canvass/door-card?token=${encodeURIComponent(token)}${check ? '&check=1' : ''}`, { cache: 'no-store' }).catch(() => null)
    if (!res || res.status >= 500 || (check && res.status === 401)) return setCannotCheck(true)
    setCannotCheck(false)
    if (!res.ok) return setState((s) => (s === 'saved' ? s : check ? 'closed' : 'off'))
    const d = (await res.json().catch(() => null)) as { state?: State; when?: string; canText?: boolean } | null
    if (!d?.state) return
    // A saved card stays saved: an older check that lands late cannot bring the code back.
    setState((s) => (s === 'saved' ? s : (d.state as State)))
    if (d.when) setWhen(d.when)
    if (d.canText !== undefined) setCanText(d.canText)
  }, [token])

  useEffect(() => void read(false), [read])
  const asking = state === 'ask' && !skipped
  useEffect(() => {
    if (!asking) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const next = () => {
      timer = setTimeout(async () => {
        if (!document.hidden) await read(true)
        if (live) next()
      }, CHECK_EVERY_MS)
    }
    next()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [asking, read])

  async function give(mode: 'qr' | 'text') {
    if (busy) return
    setBusy(mode)
    setError(null)
    const res = await fetch('/api/canvass/door-card', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, mode }) }).catch(() => null)
    const d = res ? ((await res.json().catch(() => ({}))) as { url?: string; message?: string; error?: string }) : {}
    setBusy(null)
    if (!res) return setError('No signal. Nothing was sent. Check your signal and try again.')
    if (!res.ok) {
      setError(d.error || 'That didn’t work. Try again.')
      return void read(true)
    }
    if (d.url) setUrl(d.url)
    if (d.message) setSent(d.message)
  }

  if (skipped) return null
  if (state === 'off') return cannotCheck ? <Box><p className="text-base text-ink">No signal, so a card can’t be saved right now. The sale is safe.</p><button type="button" onClick={() => void read(false)} className={CUSTOMER_LINK}>Try again</button></Box> : null
  if (state === 'saved') return <Box><p role="status" className="text-xl font-semibold text-ink">✓ Card saved</p></Box>
  if (state === 'on_file') return <Box><p className="text-base text-ink">This customer already has a card on file, and it pays for this. If that is not this person, tell the office before the work.</p></Box>
  if (state === 'closed') return <Box><p className="text-base text-ink">A card can’t be saved here any more. The office can send the customer a link.</p></Box>
  return (
    <Box>
      <h2 className="text-xl font-semibold text-ink">Save a card for payment</h2>
      <p className="mt-1 text-base text-ink">Representative: the customer does this on their own phone. We charge {when}. Nothing today.</p>
      {url ? (
        <div className="mt-4 text-center">
          <div className="flex justify-center"><QrCode value={url} size={260} label="Save a card QR code" /></div>
          <p className="mt-2 text-base text-ink">The customer scans this with their phone’s camera.</p>
        </div>
      ) : (
        <button type="button" onClick={() => void give('qr')} disabled={busy !== null} className={`${CUSTOMER_PRIMARY} mt-4 w-full`}>{busy === 'qr' ? 'Opening…' : 'Show QR code'}</button>
      )}
      {sent ? (
        <p role="status" className="mt-3 text-base font-semibold text-ink">{sent}</p>
      ) : canText ? (
        <button type="button" onClick={() => void give('text')} disabled={busy !== null} className={`${CUSTOMER_SECONDARY} mt-3 w-full`}>{busy === 'text' ? 'Sending…' : 'Text the link'}</button>
      ) : null}
      {error ? <p role="alert" className="mt-3 text-base font-semibold text-[#9b1c1c]">{error}</p> : null}
      {cannotCheck ? <p className="mt-3 text-base font-semibold text-ink">Can’t check right now if the card was saved. Check your signal.</p> : null}
      <button type="button" onClick={() => setSkipped(true)} className={`${CUSTOMER_LINK} mt-2`}>Skip</button>
    </Box>
  )
}

function Box({ children }: { children: React.ReactNode }) {
  return <section aria-label="Save a card for payment" data-testid="door-card-step" className="mt-5 rounded-xl border border-[#211F1D] p-4">{children}</section>
}
