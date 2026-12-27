'use client'

import { useEffect } from 'react'

import { HEARTBEAT_MIN_INTERVAL_MS } from '@/lib/team-status'

/**
 * "This person has the CRM open" for Team status (lib/team-status.ts): one small POST when a page becomes visible and then once a
 * minute while it stays visible. Nothing while the tab is hidden or the phone is locked. The server writes at most once a minute
 * whatever the client sends (lib/team-status-server.ts recordHeartbeat). Mounted by Nav (every CRM page renders it). Renders nothing.
 */
// Outside the component: every page draws its own Nav, so a new page must not send again inside the same minute.
let last = 0

export default function Heartbeat() {
  useEffect(() => {
    const beat = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - last < HEARTBEAT_MIN_INTERVAL_MS) return
      last = now
      fetch('/api/me/heartbeat', { method: 'POST', keepalive: true }).catch(() => undefined)
    }
    beat()
    const timer = window.setInterval(beat, HEARTBEAT_MIN_INTERVAL_MS)
    document.addEventListener('visibilitychange', beat)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', beat)
    }
  }, [])
  return null
}
