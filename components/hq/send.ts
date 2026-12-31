'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

/** One HQ save at a time: sends it, reads the page again, and keeps what was typed when it did not work. */
export function useHqSend() {
  const router = useRouter()
  const running = useRef(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ at: string; text: string } | null>(null)
  async function send(at: string, url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Record<string, unknown> | null> {
    if (running.current) return null
    running.current = true
    setBusy(at)
    setError(null)
    try {
      const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (res.status === 401) {
        window.location.assign('/hq/login')
        return null
      }
      if (!res.ok) {
        setError({ at, text: typeof j.error === 'string' ? j.error : 'Could not save. Try again.' })
        return null
      }
      router.refresh()
      return j
    } catch {
      setError({ at, text: 'No connection. Try again.' })
      return null
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  return { send, busy, errorAt: (at: string) => (error?.at === at ? error.text : null) }
}
