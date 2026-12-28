'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { QrCode } from '@/components/ui/QrCode'

/**
 * Two-step sign-in, the person's own (rules: lib/mfa.ts). ONE component for the sign-in step (/two-step: enter the code, or set
 * up an app when it is required) and for Settings → Two-step sign-in. Talks only to /api/auth/mfa.
 */
type Status = {
  required: boolean
  enrolled: boolean
  need: 'ok' | 'challenge' | 'enroll'
  passed: boolean
  graceEndsAt: string | null
  graceEndsLabel: string | null
  backupCodesLeft: number
}

type Setup = { factorId: string; secret: string; uri: string | null }

const INK = 'text-[#1A1917]'
const inputCls = `w-full rounded-ui border border-[#8a877d] bg-white px-4 py-3 text-[20px] tracking-[0.2em] ${INK} placeholder:text-[#5A544A] focus:outline-none focus:ring-2 focus:ring-[#2c2c2a]`

async function call(body: Record<string, unknown>): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch('/api/auth/mfa', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  if (!res) return { ok: false, status: 0, data: { error: 'No connection. Try again.' } }
  return { ok: res.ok, status: res.status, data: ((await res.json().catch(() => ({}))) as Record<string, unknown>) ?? {} }
}

export default function TwoStepPanel({ mode, next = '/today' }: { mode: 'gate' | 'settings'; next?: string }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [code, setCode] = useState('')
  const [useBackup, setUseBackup] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/auth/mfa', { cache: 'no-store' }).catch(() => null)
    if (!res) return setLoadError('No connection. Try again.')
    if (res.status === 401) return void (window.location.href = `/login?next=${encodeURIComponent(next)}`)
    if (!res.ok) return setLoadError(res.status === 403 ? 'Not available here.' : 'Could not load. Try again.')
    setStatus((await res.json()) as Status)
  }, [next])
  useEffect(() => {
    void load()
  }, [load])

  /** One tap at a time (armed before the first await). */
  async function run(fn: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await fn()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const leave = () => {
    // A full page load, so the server reads the upgraded session cookie.
    window.location.href = next
  }

  const startSetup = () =>
    run(async () => {
      const r = await call({ action: 'enroll' })
      if (!r.ok) return setError(String(r.data.error ?? 'Could not start set-up.'))
      setCode('')
      setSetup({ factorId: String(r.data.factorId), secret: String(r.data.secret ?? ''), uri: typeof r.data.uri === 'string' ? r.data.uri : null })
    })

  const confirmSetup = () =>
    run(async () => {
      if (!setup) return
      const r = await call({ action: 'verify', factorId: setup.factorId, code })
      if (!r.ok) return setError(String(r.data.error ?? 'That code did not work.'))
      setSetup(null)
      setCode('')
      const list = Array.isArray(r.data.backupCodes) ? (r.data.backupCodes as string[]) : null
      if (list?.length) setCodes(list)
      else if (mode === 'gate') leave()
      await load()
    })

  const signInWithCode = () =>
    run(async () => {
      const r = await call({ action: 'verify', code })
      if (!r.ok) return setError(String(r.data.error ?? 'That code did not work.'))
      leave()
    })

  const signInWithBackup = () =>
    run(async () => {
      const r = await call({ action: 'recover', code })
      if (!r.ok) return setError(String(r.data.error ?? 'That backup code did not work.'))
      setUseBackup(false)
      setCode('')
      toast.success('Backup code used. Set up your new phone now.')
      await load()
      const s = await call({ action: 'enroll' })
      if (s.ok) setSetup({ factorId: String(s.data.factorId), secret: String(s.data.secret ?? ''), uri: typeof s.data.uri === 'string' ? s.data.uri : null })
    })

  const newCodes = () =>
    run(async () => {
      const r = await call({ action: 'backup_codes' })
      if (!r.ok) return setError(String(r.data.error ?? 'Could not make new codes.'))
      setCodes(r.data.backupCodes as string[])
      await load()
    })

  const removeApp = (thenSetUp: boolean) =>
    run(async () => {
      const r = await call({ action: 'remove' })
      if (!r.ok) return setError(String(r.data.error ?? 'Could not change it.'))
      await load()
      if (thenSetUp) {
        const s = await call({ action: 'enroll' })
        if (s.ok) setSetup({ factorId: String(s.data.factorId), secret: String(s.data.secret ?? ''), uri: typeof s.data.uri === 'string' ? s.data.uri : null })
      } else toast.success('Two-step sign-in is off.')
    })

  if (loadError) return <p className={`text-[16px] ${INK}`}>{loadError}</p>
  if (!status) return <p className={`text-[16px] ${INK}`}>Loading…</p>

  const codeField = (placeholder: string, numeric: boolean) => (
    <input
      className={inputCls}
      value={code}
      onChange={(e) => setCode(e.target.value)}
      inputMode={numeric ? 'numeric' : 'text'}
      autoComplete={numeric ? 'one-time-code' : 'off'}
      autoCapitalize="characters"
      autoFocus
      placeholder={placeholder}
      aria-label={numeric ? '6-digit code' : 'Backup code'}
      maxLength={numeric ? 7 : 11}
    />
  )
  const errorLine = error ? <p role="alert" className="text-[16px] font-semibold text-[#9b1c1c]">{error}</p> : null

  // 1. Backup codes, shown once.
  if (codes) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Save your backup codes</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <p className={`text-[16px] leading-relaxed ${INK}`}>If you lose your phone, each code lets you in once so you can set up a new one. Keep them somewhere safe, like your password manager. You will not see them again.</p>
            <ul className={`grid grid-cols-2 gap-2 rounded-ui border border-[#8a877d] bg-white p-4 font-mono text-[17px] ${INK}`}>
              {codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button variant="secondary" className="min-h-[44px]" onClick={() => void navigator.clipboard?.writeText(codes.join('\n')).then(() => toast.success('Copied'))}>
                Copy codes
              </Button>
              <Button className="min-h-[44px]" onClick={() => (mode === 'gate' ? leave() : setCodes(null))}>
                I saved them
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    )
  }

  // 2. Setting up an app.
  if (setup) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Set up your authenticator app</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <ol className={`list-decimal space-y-2 pl-5 text-[16px] leading-relaxed ${INK}`}>
              <li>Open Google Authenticator, Authy, 1Password or Microsoft Authenticator on your phone.</li>
              <li>Add an account and scan this code.</li>
              <li>Type the 6-digit code the app shows.</li>
            </ol>
            {setup.uri ? (
              <div className="flex justify-center">
                <QrCode value={setup.uri} size={208} label="Code to scan with your authenticator app" />
              </div>
            ) : null}
            {setup.secret ? (
              <p className={`text-[15px] ${INK}`}>
                Can’t scan? Enter this key in the app: <span className="break-all font-mono font-semibold">{setup.secret}</span>
              </p>
            ) : null}
            {codeField('123456', true)}
            {errorLine}
            <Button className="min-h-[48px] w-full" loading={busy} disabled={code.replace(/\s/g, '').length !== 6} onClick={confirmSetup}>
              Confirm
            </Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  // 3. Signing in: enter the code (or a backup code).
  if (status.need === 'challenge') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{useBackup ? 'Use a backup code' : 'Enter your code'}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <p className={`text-[16px] leading-relaxed ${INK}`}>
              {useBackup ? 'Type one of the backup codes you saved. Your old phone will be removed and you will set up a new one.' : 'Open your authenticator app and type the 6-digit code for this account.'}
            </p>
            {codeField(useBackup ? 'ABCDE-FGHJK' : '123456', !useBackup)}
            {errorLine}
            <Button className="min-h-[48px] w-full" loading={busy} disabled={!code.trim()} onClick={useBackup ? signInWithBackup : signInWithCode}>
              {useBackup ? 'Use backup code' : 'Continue'}
            </Button>
            <button
              type="button"
              className={`min-h-[44px] text-left text-[16px] font-semibold underline ${INK}`}
              onClick={() => {
                setUseBackup((v) => !v)
                setCode('')
                setError(null)
              }}
            >
              {useBackup ? 'Use my authenticator app instead' : 'Lost your phone? Use a backup code'}
            </button>
            <p className={`text-[15px] ${INK}`}>No backup codes? Ask an owner to reset your two-step sign-in.</p>
          </div>
        </CardContent>
      </Card>
    )
  }

  // 4. Not set up (required now, required soon, or optional) — or set up and passed (Settings).
  return (
    <Card>
      <CardHeader>
        <CardTitle>Two-step sign-in</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {status.enrolled ? (
            <>
              <p className={`text-[17px] font-semibold ${INK}`}>On. You enter a code from your phone when you sign in.</p>
              <p className={`text-[16px] ${INK}`}>Backup codes left: {status.backupCodesLeft}</p>
              {errorLine}
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <Button variant="secondary" className="min-h-[44px]" loading={busy} onClick={newCodes}>
                  New backup codes
                </Button>
                <Button variant="secondary" className="min-h-[44px]" loading={busy} onClick={() => removeApp(true)}>
                  Switch to a new phone
                </Button>
                {!status.required ? (
                  <Button variant="secondary" className="min-h-[44px]" loading={busy} onClick={() => removeApp(false)}>
                    Turn off
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <p className={`text-[16px] leading-relaxed ${INK}`}>
                {status.need === 'enroll'
                  ? 'Your role needs two-step sign-in. Set it up now to keep using the CRM. It takes about a minute.'
                  : status.required
                    ? `Your role needs two-step sign-in.${status.graceEndsLabel ? ` Set it up by ${status.graceEndsLabel}.` : ''} It takes about a minute.`
                    : 'Add a code from your phone when you sign in, so a stolen password is not enough to get in.'}
              </p>
              <p className={`text-[15px] ${INK}`}>You will need an authenticator app on your phone, such as Google Authenticator, Authy or 1Password.</p>
              {errorLine}
              <Button className="min-h-[48px] w-full sm:w-auto" loading={busy} onClick={startSetup}>
                Set up two-step sign-in
              </Button>
              {mode === 'gate' && status.need === 'ok' ? (
                <button type="button" className={`min-h-[44px] text-left text-[16px] font-semibold underline ${INK}`} onClick={leave}>
                  Not now
                </button>
              ) : null}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
