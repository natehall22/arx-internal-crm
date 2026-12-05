'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'

import { toast } from '@/components/ui/toast'

type Option = { userId: string; name: string; provider: 'google' | 'microsoft'; accountEmail: string | null; shareEmail: string | null }
type State = { canChange: boolean; current: Option | null; currentProblem: string | null; upcomingInstalls: number | null; options: Option[] }

const KIND = { google: 'Google', microsoft: 'Outlook' } as const
const label = (o: Option) => `${o.name} — ${KIND[o.provider]}${o.accountEmail ? ` (${o.accountEmail})` : ''}`

/**
 * "Crews share their calendar with": the one company account install events are written to and free/busy is read as.
 * Everyone who sees the page sees it; only owners get the picker.
 */
export default function InstallAccountCard({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<State | null>(null)
  const [pick, setPick] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Set after a refusal that the owner may override: the typed reason is then required. */
  const [overriding, setOverriding] = useState(false)
  const [reason, setReason] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/subs/install-account', { credentials: 'same-origin' })
      if (!res.ok) return
      const data = (await res.json()) as State
      setState(data)
      setPick(data.current?.userId ?? '')
      setOverriding(false)
      setReason('')
    } catch {
      /* card stays hidden */
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (!state) return null
  const { current } = state
  const changed = pick !== '' && pick !== (current?.userId ?? '')
  const reasonMissing = overriding && reason.trim().length < 5

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/subs/install-account', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: pick, ...(overriding ? { overrideReason: reason } : {}) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Could not save. Try again.')
        if (data.canOverride) setOverriding(true)
        return
      }
      toast('Saved')
      await load()
      onChanged?.()
    } catch {
      setError('Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mb-6 rounded-xl border bg-white p-4 shadow-sm" aria-labelledby="install-account-heading">
      <h2 id="install-account-heading" className="text-lg font-semibold text-gray-900">Crews share their calendar with</h2>
      <p className="mt-1 text-sm text-gray-700">
        Installs are put on this person&apos;s calendar, and crews share their busy times with the same calendar so we don&apos;t double-book them.
      </p>

      <p className="mt-3 text-base text-gray-900">
        {current ? <><strong>{current.name}</strong> — {KIND[current.provider]}{current.accountEmail ? ` (${current.accountEmail})` : ''}</> : <strong>Nobody picked yet</strong>}
      </p>
      {current?.provider === 'google' && !state.currentProblem && (
        <p className="mt-1 text-sm text-gray-700">
          Crews share with {current.shareEmail ?? 'that address'} — make sure that&apos;s the Google account {current.name} connected.
        </p>
      )}
      {state.currentProblem && <p className="mt-1 text-sm text-red-700">{state.currentProblem}</p>}
      {state.canChange && !state.currentProblem && (state.upcomingInstalls ?? 0) > 0 && (
        <p className="mt-1 text-sm text-gray-700">
          {state.upcomingInstalls} upcoming install{state.upcomingInstalls === 1 ? ' is' : 's are'} on this calendar. If you change it, their invites stay on this calendar.
        </p>
      )}

      {state.canChange ? (
        <div className="mt-3 space-y-3">
          <label htmlFor="install-account-select" className="block text-sm font-medium text-gray-900">Pick who crews share with</label>
          <select
            id="install-account-select"
            value={pick}
            onChange={(e) => { setPick(e.target.value); setOverriding(false); setError(null) }}
            className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-gray-900"
          >
            <option value="">{state.options.length ? 'Choose a person…' : 'Nobody has a calendar connected yet'}</option>
            {state.options.map((o) => <option key={o.userId} value={o.userId}>{label(o)}</option>)}
          </select>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          {overriding && (
            <div>
              <label htmlFor="install-account-reason" className="block text-sm font-medium text-gray-900">Why change it anyway?</label>
              <input
                id="install-account-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-300 px-3 text-base text-gray-900"
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={!changed || saving || reasonMissing}
              className="min-h-[44px] rounded-lg bg-brand-700 px-4 text-sm font-medium text-white disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300"
            >
              {saving ? 'Saving…' : overriding ? 'Change anyway' : 'Save'}
            </button>
            <Link href="/admin/scheduling" className="inline-flex min-h-[44px] items-center text-sm font-medium text-brand-800 underline">
              Connect a calendar
            </Link>
          </div>
          <p className="text-sm text-gray-700">
            The person you pick connects their own calendar first (Google or Outlook). If you change this, crews need to share with the new account.
          </p>
        </div>
      ) : (
        <p className="mt-2 text-sm text-gray-700">Only an owner can change this.</p>
      )}
    </section>
  )
}
