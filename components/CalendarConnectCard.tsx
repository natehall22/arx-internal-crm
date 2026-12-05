'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { confirmDialog } from '@/components/ui/confirm-dialog'

type Provider = 'google' | 'microsoft'
type Connection = { provider: Provider; expires_at: string; account_email: string | null } | null

/** Official Google "G" mark (four colours), as used on Google's own sign-in buttons. */
function GoogleMark() {
  return (
    <svg className="h-6 w-6" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  )
}

/** Official Microsoft four-square mark in its brand colours. */
function MicrosoftMark() {
  return (
    <svg className="h-6 w-6" viewBox="0 0 23 23" aria-hidden="true">
      <path fill="#F25022" d="M1 1h10v10H1z" />
      <path fill="#7FBA00" d="M12 1h10v10H12z" />
      <path fill="#00A4EF" d="M1 12h10v10H1z" />
      <path fill="#FFB900" d="M12 12h10v10H12z" />
    </svg>
  )
}

function Row(props: {
  logo: ReactNode
  name: string
  detail: string
  connected: boolean
  connectLabel: string
  busy: boolean
  onConnect: () => void
  onDisconnect: () => void
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-white">{props.logo}</span>
        <div>
          <p className="font-medium text-gray-900">{props.name}</p>
          <p className="text-sm text-gray-700">{props.detail}</p>
        </div>
      </div>
      {props.connected ? (
        <button
          type="button"
          onClick={props.onDisconnect}
          disabled={props.busy}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-red-200 px-4 sm:w-44 sm:shrink-0 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
        >
          Disconnect
        </button>
      ) : (
        <button
          type="button"
          onClick={props.onConnect}
          disabled={props.busy}
          className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-gray-300 sm:w-44 sm:shrink-0 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300"
        >
          {props.logo}
          {props.connectLabel}
        </button>
      )}
    </div>
  )
}

/**
 * THE calendar connect card (Settings → Calendar and Admin → Scheduling): Google, and Outlook when the server has it
 * configured. One calendar per user, so connecting one asks first when the other is connected. Only the screen changes;
 * the OAuth start routes (/api/auth/google, /api/auth/microsoft) and the disconnect route are the existing ones.
 */
export default function CalendarConnectCard({ onChange }: { onChange?: (provider: Provider | null) => void }) {
  const [outlookAvailable, setOutlookAvailable] = useState(false)
  const [connection, setConnection] = useState<Connection>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The parent's callback may change every render; keep the latest one without re-running the load.
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/settings', { credentials: 'same-origin' })
      if (!res.ok) return
      const data = await res.json()
      setOutlookAvailable(Boolean(data.microsoftAvailable))
      const next: Connection = data.calendarConnection ?? (data.googleToken ? { provider: 'google', expires_at: data.googleToken.expires_at, account_email: null } : null)
      setConnection(next)
      onChangeRef.current?.(next?.provider ?? null)
    } catch {
      /* the rows stay as they were */
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const other = (p: Provider) => (p === 'google' ? 'Outlook' : 'Google')
  const connect = async (provider: Provider) => {
    if (connection && connection.provider !== provider) {
      const ok = await confirmDialog({
        title: `Connect ${provider === 'google' ? 'Google' : 'Outlook'}? This disconnects your ${other(provider)} Calendar. Only one calendar can be connected at a time.`,
        destructive: true,
      })
      if (!ok) return
    }
    window.location.href = provider === 'google' ? '/api/auth/google' : '/api/auth/microsoft'
  }

  const disconnect = async (provider: Provider) => {
    const label = provider === 'google' ? 'Google' : 'Outlook'
    if (!(await confirmDialog({ title: `Disconnect ${label} Calendar?`, destructive: true }))) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/settings?provider=${provider}`, { method: 'DELETE', credentials: 'same-origin' })
      if (!res.ok) throw new Error('failed')
      await load()
    } catch {
      setError(`Could not disconnect ${label}. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  const googleOn = connection?.provider === 'google'
  const outlookOn = connection?.provider === 'microsoft'
  return (
    <div className="mb-6 space-y-4 rounded-lg bg-gray-50 p-4">
      <Row
        logo={<GoogleMark />}
        name="Google Calendar"
        detail={!loaded ? 'Checking…' : googleOn ? 'Connected' : 'Not connected'}
        connected={googleOn}
        connectLabel="Connect Google"
        busy={busy || !loaded}
        onConnect={() => void connect('google')}
        onDisconnect={() => void disconnect('google')}
      />
      {outlookAvailable ? (
        <Row
          logo={<MicrosoftMark />}
          name="Outlook Calendar (Microsoft 365)"
          detail={!loaded ? 'Checking…' : outlookOn ? `Connected${connection?.account_email ? ` as ${connection.account_email}` : ''}` : 'Not connected'}
          connected={outlookOn}
          connectLabel="Connect Outlook"
          busy={busy || !loaded}
          onConnect={() => void connect('microsoft')}
          onDisconnect={() => void disconnect('microsoft')}
        />
      ) : null}
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
    </div>
  )
}
