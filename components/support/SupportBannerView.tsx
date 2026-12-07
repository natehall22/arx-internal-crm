'use client'

import { useState } from 'react'

/**
 * The red bar shown on EVERY page while a support session is live. Presentational (props only) so the mobile checks can render it
 * without a server; `SupportBanner` (server) supplies the company, user and level it reads from the session.
 */
export default function SupportBannerView({ company, user, level }: { company: string; user: string; level: 'view' | 'full' }) {
  const [busy, setBusy] = useState<'exit' | 'upgrade' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function call(path: '/api/support/exit' | '/api/support/upgrade') {
    setBusy(path === '/api/support/exit' ? 'exit' : 'upgrade')
    setError(null)
    try {
      const res = await fetch(path, { method: 'POST' })
      if (!res.ok) throw new Error('failed')
      // Exit names where to go next (the platform screen on hq, or this address's home); anything else falls back to home.
      const j = (await res.json().catch(() => ({}))) as { redirect?: unknown }
      const next = typeof j.redirect === 'string' && (j.redirect === '/' || j.redirect.startsWith('https://')) ? j.redirect : '/'
      window.location.assign(path === '/api/support/exit' ? next : window.location.pathname)
    } catch {
      setError(path === '/api/support/exit' ? 'Could not exit' : 'Could not switch')
      setBusy(null)
    }
  }

  return (
    <div role="status" data-support-banner className="sticky top-0 z-[60] flex flex-wrap items-center gap-x-3 gap-y-2 bg-red-700 px-3 py-2 text-[14px] font-semibold text-white">
      <span className="min-w-0 flex-1 basis-60">
        Support access — viewing {company} as {user} ({level === 'full' ? 'full' : 'view only'}).
        {error ? <span className="ml-2 underline">{error}</span> : null}
      </span>
      {level === 'view' ? (
        <button type="button" disabled={busy !== null} onClick={() => void call('/api/support/upgrade')} className="min-h-[44px] rounded-lg border border-white px-4 text-[14px] font-semibold text-white disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-300">
          Switch to full
        </button>
      ) : null}
      <button type="button" disabled={busy !== null} onClick={() => void call('/api/support/exit')} className="min-h-[44px] rounded-lg bg-white px-4 text-[14px] font-semibold text-red-800 disabled:bg-gray-100 disabled:text-gray-600">
        Exit
      </button>
    </div>
  )
}
