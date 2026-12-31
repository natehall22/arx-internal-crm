'use client'

import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { QrCode } from '@/components/ui/QrCode'

/**
 * HQ's code step. Not the company panel (components/two-step/TwoStepPanel.tsx): that one offers backup codes, "not now" and turning it off,
 * none of which HQ has, and it is every company's sign-in, which HQ must not touch.
 */
export default function TwoStep({ need }: { need: 'challenge' | 'enroll' }) {
  const [setup, setSetup] = useState<{ factorId: string; secret: string; uri: string | null } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)

  async function call(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    if (running.current) return null
    running.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/hq/two-step', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (res.status === 401) window.location.assign('/hq/login')
      else if (!res.ok) setError(typeof j.error === 'string' ? j.error : 'That did not work. Try again.')
      return res.ok ? j : null
    } catch {
      setError('No connection. Try again.')
      return null
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  async function start() {
    const j = await call({ action: 'enroll' })
    if (j) setSetup({ factorId: String(j.factorId), secret: String(j.secret ?? ''), uri: typeof j.uri === 'string' ? j.uri : null })
  }
  async function check(e: React.FormEvent) {
    e.preventDefault()
    // A full page load, so the server reads the new session.
    if (await call({ action: 'verify', code, factorId: setup?.factorId })) window.location.assign('/hq')
  }

  const wrong = error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null
  if (need === 'enroll' && !setup) {
    return (
      <div className="flex flex-col gap-4">
        <p>HQ always asks for a code from your phone. You need an authenticator app, such as Google Authenticator or 1Password.</p>
        {wrong}
        <Button size="lg" loading={busy} onClick={() => void start()}>Set it up</Button>
      </div>
    )
  }
  return (
    <form onSubmit={(e) => void check(e)} className="flex flex-col gap-4">
      {setup ? (
        <>
          <p>Scan this with your authenticator app, then type the code it shows.</p>
          {setup.uri ? <div className="flex justify-center"><QrCode value={setup.uri} size={208} label="Code to scan with your authenticator app" /></div> : null}
          {setup.secret ? <p>Can&rsquo;t scan? Enter this key: <span className="break-all font-mono font-semibold">{setup.secret}</span></p> : null}
        </>
      ) : null}
      <Field label="6-digit code">{(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus />}</Field>
      {wrong}
      <Button type="submit" size="lg" loading={busy} disabled={code.replace(/\s/g, '').length !== 6}>Continue</Button>
    </form>
  )
}
