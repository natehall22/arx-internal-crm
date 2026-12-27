'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Nav from '@/components/Nav'

type Period = {
  id: string
  period_label: string
  cutoff_at: string
  lock_at: string
  scheduled_pay_date: string
  status: string
  locked_at: string | null
  paid_at: string | null
}

function statusBadge(status: string) {
  const map: Record<string, string> = {
    open: 'bg-green-100 text-green-800',
    locked: 'bg-amber-100 text-amber-900',
    paid: 'bg-brand-100 text-brand-900',
    cancelled: 'bg-gray-100 text-gray-600',
  }
  return map[status] || 'bg-gray-100 text-gray-700'
}

export default function PayrollPeriodsPage() {
  const router = useRouter()
  const [periods, setPeriods] = useState<Period[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [actionLoading, setActionLoading] = useState<string | null>(null)

  const [label, setLabel] = useState('')
  const [cutoffAt, setCutoffAt] = useState('')
  const [payDate, setPayDate] = useState('')
  const [creating, setCreating] = useState(false)
  // Phone only: the form is behind a "New period" button at the top; a computer always shows it.
  const [formOpen, setFormOpen] = useState(false)
  const [created, setCreated] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/admin/payroll/periods')
      if (res.status === 401) {
        router.push('/login')
        return
      }
      if (!res.ok) {
        setError('Failed to load periods')
        return
      }
      const j = await res.json()
      setPeriods(j.periods || [])
    } catch {
      setError('Failed to load periods')
    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => {
    load()
  }, [load])

  const createPeriod = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    setError('')
    setCreated(false)
    try {
      const res = await fetch('/api/admin/payroll/periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          period_label: label,
          cutoff_at: new Date(cutoffAt).toISOString(),
          lock_at: new Date(cutoffAt).toISOString(),
          scheduled_pay_date: payDate,
        }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setError((j as { error?: string }).error || 'Create failed')
        return
      }
      setLabel('')
      setCutoffAt('')
      setPayDate('')
      setFormOpen(false)
      setCreated(true)
      await load()
    } finally {
      setCreating(false)
    }
  }

  const runAction = async (id: string, action: string) => {
    setActionLoading(`${id}-${action}`)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/admin/payroll/periods/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((j as { error?: string; message?: string }).error || (j as { message?: string }).message || 'Action failed')
        return
      }
      const message = (j as { message?: string }).message
      if (message) setNotice(message)
      await load()
    } finally {
      setActionLoading(null)
    }
  }

  const renderActions = (p: Period) => (
    <>
        <Link
          href={`/admin/payroll/${p.id}/hours`}
          className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center px-3 sm:px-0 text-brand-800 hover:text-brand-900 text-sm sm:text-xs font-medium"
        >
          Hours
        </Link>
        <Link
          href={`/admin/payroll/statements?period_id=${p.id}`}
          className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center px-3 sm:px-0 text-brand-800 hover:text-brand-900 text-sm sm:text-xs font-medium"
        >
          Statements
        </Link>
        {p.status === 'open' && (
          <button
            type="button"
            disabled={actionLoading === `${p.id}-lock`}
            onClick={() => runAction(p.id, 'lock')}
            className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center px-3 sm:px-0 text-sm sm:text-xs font-medium text-amber-800 hover:text-amber-900 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
          >
            Lock
          </button>
        )}
        {p.status === 'locked' && (
          <button
            type="button"
            disabled={actionLoading === `${p.id}-mark_paid`}
            onClick={() => runAction(p.id, 'mark_paid')}
            className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center px-3 sm:px-0 text-sm sm:text-xs font-medium text-brand-800 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
          >
            Mark paid
          </button>
        )}
        {p.status === 'open' && (
          <button
            type="button"
            disabled={actionLoading === `${p.id}-cancel`}
            onClick={() => runAction(p.id, 'cancel')}
            className="inline-flex min-h-[44px] sm:min-h-0 items-center justify-center px-3 sm:px-0 text-sm sm:text-xs text-gray-700 hover:text-gray-900 disabled:bg-gray-200 disabled:text-ink disabled:cursor-not-allowed"
          >
            {actionLoading === `${p.id}-cancel` ? 'Cancelling…' : 'Cancel'}
          </button>
        )}
    </>
  )

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-7xl mx-auto px-4 py-8">
        <Link href="/admin/payroll" className="inline-flex min-h-[44px] items-center text-brand-800 hover:text-brand-900 text-sm font-medium">
          ← Payroll hub
        </Link>

        <div className="bg-white rounded-xl shadow-sm border p-6 sm:p-8 mt-6 max-sm:mt-2 max-sm:p-3">
          <h1 className="look-h1 text-ui-title text-ink">Pay periods</h1>
          <p className="text-gray-600 mt-2 text-sm max-w-2xl">
            Create weekly or semi-monthly windows, enter hours, lock when ready, then mark paid.
          </p>

          {error && (
            <p role="alert" className={`mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2${formOpen ? ' max-sm:hidden' : ''}`}>
              {error}
            </p>
          )}
          {notice && (
            <p className="mt-4 text-sm text-[#2c2c2a] bg-green-50 border border-green-200 rounded-lg px-3 py-2">
              {notice}
            </p>
          )}

          <button
            type="button"
            aria-expanded={formOpen}
            onClick={() => { setFormOpen((open) => !open); setCreated(false) }}
            className="mt-3 min-h-[44px] w-full rounded-lg bg-brand-800 px-4 py-2 text-sm font-medium text-white sm:hidden"
          >
            {formOpen ? 'Close' : 'New period'}
          </button>
          {created && (
            <p role="status" className="mt-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-[#2c2c2a] sm:hidden">
              Pay period created.
            </p>
          )}

          <form onSubmit={createPeriod} className={`mt-6 grid grid-cols-1 gap-4 max-sm:mt-3 sm:grid-cols-3 border rounded-lg p-4 bg-gray-50/50${formOpen ? '' : ' max-sm:hidden'}`}>
            <label className="text-sm">
              <span className="text-[#2c2c2a]">Label</span>
              <input
                required
                className="mt-1 w-full min-h-[44px] rounded border border-gray-400 px-3 py-2 text-base text-[#2c2c2a]"
                placeholder="2026-W22"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label className="text-sm">
              <span className="text-[#2c2c2a]">Cutoff (local → UTC)</span>
              <input
                required
                type="datetime-local"
                className="mt-1 w-full min-h-[44px] rounded border border-gray-400 px-3 py-2 text-base text-[#2c2c2a]"
                value={cutoffAt}
                onChange={(e) => setCutoffAt(e.target.value)}
              />
            </label>
            <label className="text-sm">
              <span className="text-[#2c2c2a]">Pay date</span>
              <input
                required
                type="date"
                className="mt-1 w-full min-h-[44px] rounded border border-gray-400 px-3 py-2 text-base text-[#2c2c2a]"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
              />
            </label>
            <div className="sm:col-span-3">
              {error && (
                <p role="alert" className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 sm:hidden">
                  {error}
                </p>
              )}
              <button
                type="submit"
                disabled={creating}
                className="min-h-[44px] w-full sm:w-auto px-4 py-2 bg-brand-800 text-white rounded-lg text-sm font-medium hover:bg-brand-900 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
              >
                {creating ? 'Creating…' : 'Create period'}
              </button>
            </div>
          </form>

          <ul className="mt-8 space-y-3 max-sm:mt-3 sm:hidden">
            {loading ? (
              <li className="text-center text-gray-600 py-6">Loading…</li>
            ) : periods.length === 0 ? (
              <li className="text-center text-gray-600 py-6">No periods yet.</li>
            ) : (
              periods.map((p) => (
                <li key={p.id} className="rounded-lg border bg-white p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#2c2c2a]">{p.period_label}</span>
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusBadge(p.status)}`}>{p.status}</span>
                  </div>
                  <p className="mt-1 text-sm text-[#2c2c2a]">Cutoff {new Date(p.cutoff_at).toLocaleString()}</p>
                  <p className="text-sm text-[#2c2c2a]">Pay date {p.scheduled_pay_date}</p>
                  <div className="mt-2 flex flex-wrap gap-1">{renderActions(p)}</div>
                </li>
              ))
            )}
          </ul>

          <div className="mt-8 hidden overflow-x-auto border rounded-lg sm:block">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-600">
                <tr>
                  <th className="px-3 py-2">Label</th>
                  <th className="px-3 py-2">Cutoff</th>
                  <th className="px-3 py-2">Pay date</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-gray-700">
                      Loading…
                    </td>
                  </tr>
                ) : periods.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-gray-700">
                      No periods yet.
                    </td>
                  </tr>
                ) : (
                  periods.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2 font-medium">{p.period_label}</td>
                      <td className="px-3 py-2 tabular-nums text-gray-600">
                        {new Date(p.cutoff_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2">{p.scheduled_pay_date}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusBadge(p.status)}`}
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-2">{renderActions(p)}</div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}
