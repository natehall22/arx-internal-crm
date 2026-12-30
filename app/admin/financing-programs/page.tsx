'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Nav from '@/components/Nav'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { toast } from '@/components/ui/toast'
import { confirmDialog, useLeaveForm } from '@/components/ui/confirm-dialog'

interface FinancingProgram {
  id: string
  lender_name: string
  financing_rate: number
  term_months: number
  dealer_fee_percent: number
  sort_order: number
  active: boolean
}

/** "144 months (12 years)"; years only when it comes out even. */
function termWords(months: number) {
  const years = months / 12
  return `${months} months${Number.isInteger(years) && years > 0 ? ` (${years} year${years === 1 ? '' : 's'})` : ''}`
}

export default function AdminFinancingProgramsPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [programs, setPrograms] = useState<FinancingProgram[]>([])
  const [saving, setSaving] = useState(false)
  const [showModal, setShowModal] = useState(false)
  const [editing, setEditing] = useState<FinancingProgram | null>(null)
  const [form, setForm] = useState({
    lender_name: '',
    financing_rate: '9.99',
    term_months: '60',
    dealer_fee_percent: '0',
    sort_order: '0',
  })

  useEffect(() => {
    loadPrograms()
  }, [])

  const loadPrograms = async () => {
    try {
      const res = await fetch('/api/admin/financing-programs')
      if (res.status === 401) {
        router.push('/login')
        return
      }
      if (res.status === 403) {
        router.push('/dashboard')
        return
      }
      setLoadFailed(!res.ok)
      if (!res.ok) return
      const data = await res.json()
      setPrograms(data.programs || [])
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }

  const openNew = () => {
    setEditing(null)
    setForm({
      lender_name: '',
      financing_rate: '9.99',
      term_months: '60',
      dealer_fee_percent: '0',
      sort_order: '0',
    })
    setShowModal(true)
  }

  const openEdit = (p: FinancingProgram) => {
    setEditing(p)
    setForm({
      lender_name: p.lender_name,
      financing_rate: String(p.financing_rate),
      term_months: String(p.term_months),
      dealer_fee_percent: String(p.dealer_fee_percent),
      sort_order: String(p.sort_order),
    })
    setShowModal(true)
  }

  const save = async () => {
    setSaving(true)
    try {
      const body = editing
        ? {
            id: editing.id,
            lender_name: form.lender_name.trim(),
            financing_rate: parseFloat(form.financing_rate) || 0,
            term_months: parseInt(form.term_months, 10) || 60,
            dealer_fee_percent: parseFloat(form.dealer_fee_percent) || 0,
            sort_order: parseInt(form.sort_order, 10) || 0,
          }
        : {
            lender_name: form.lender_name.trim(),
            financing_rate: parseFloat(form.financing_rate) || 0,
            term_months: parseInt(form.term_months, 10) || 60,
            dealer_fee_percent: parseFloat(form.dealer_fee_percent) || 0,
            sort_order: parseInt(form.sort_order, 10) || 0,
          }

      const res = await fetch('/api/admin/financing-programs', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(err.error || 'Save failed')
        return
      }
      setShowModal(false)
      await loadPrograms()
    } finally {
      setSaving(false)
    }
  }

  const deactivate = async (id: string) => {
    if (!(await confirmDialog({ title: 'Deactivate this program?' , destructive: true }))) return
    const res = await fetch(`/api/admin/financing-programs?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    if (res.ok) await loadPrograms()
  }

  const modal = useLeaveForm(showModal, saving, () => setShowModal(false))

  if (loading) {
    return (
      <div className="min-h-screen bg-surface-subtle">
        <Nav />
        <div className="flex justify-center py-24">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-700" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div className="max-w-5xl mx-auto px-4 py-4 sm:py-8">
        <div className="flex items-center justify-between mb-8 max-sm:mb-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
          <div>
            <SettingsBackLink />
            <h1 className="look-h1 text-ui-title text-ink">Financing programs</h1>
            <p className="text-ink mt-1">
              The loans you can offer on a quote. The dealer fee is internal: customers and reps never see it on a quote.
            </p>
          </div>
          <button
            type="button"
            onClick={openNew}
            className="min-h-tap shrink-0 whitespace-nowrap px-4 py-2 bg-brand-700 text-white rounded-lg font-medium hover:bg-brand-800"
          >
            Add program
          </button>
        </div>

        {loadFailed ? (
          <LoadFailed what="financing programs" onRetry={() => { setLoading(true); void loadPrograms() }} />
        ) : (
        <div className="look-card rounded-card border border-surface-line bg-surface shadow-card overflow-hidden">
          <table className="min-w-full divide-y divide-surface-line max-sm:block">
            <thead className="bg-gray-50 max-sm:hidden">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-medium text-ink">Lender</th>
                <th className="px-4 py-3 text-left text-sm font-medium text-ink">APR</th>
                <th className="px-4 py-3 text-left text-sm font-medium text-ink">Term</th>
                <th className="px-4 py-3 text-left text-sm font-medium text-ink">Dealer fee (internal)</th>
                <th className="px-4 py-3 text-left text-sm font-medium text-ink">Status</th>
                <th className="px-4 py-3 text-right text-sm font-medium text-ink">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-line max-sm:block">
              {programs.map((p) => (
                <tr key={p.id} className={`max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-4 max-sm:px-3 max-sm:py-2 max-sm:[&>td]:p-0 ${p.active ? '' : 'bg-surface-subtle'}`}>
                  <td className="px-4 py-3 text-sm font-medium text-ink max-sm:w-full max-sm:break-words">{p.lender_name}</td>
                  <td className="px-4 py-3 text-sm text-ink"><span className="sm:hidden">APR </span>{Number(p.financing_rate)}%</td>
                  <td className="px-4 py-3 text-sm text-ink">{termWords(Number(p.term_months))}</td>
                  <td className="px-4 py-3 text-sm text-ink"><span className="sm:hidden">Dealer fee (internal) </span>{Number(p.dealer_fee_percent)}%</td>
                  <td className="px-4 py-3 text-sm">{p.active ? 'Active' : 'Inactive'}</td>
                  <td className="px-4 py-3 text-right space-x-2 max-sm:flex max-sm:w-full max-sm:justify-end">
                    <button type="button" onClick={() => openEdit(p)} className="text-brand-700 text-sm font-medium max-sm:min-h-tap max-sm:min-w-tap">
                      Edit
                    </button>
                    {p.active && (
                      <button type="button" onClick={() => deactivate(p.id)} className="text-red-600 text-sm font-medium max-sm:min-h-tap max-sm:px-2">
                        Deactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {programs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-ink">
                    No programs yet. Add one to appear in the proposal builder.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => void modal.leave()} />
          <div onChange={modal.touch} onKeyDown={(e) => { if (e.key === 'Escape') void modal.leave() }} className="relative bg-white rounded-xl shadow-xl max-w-md w-full p-6 max-h-[90dvh] overflow-y-auto max-sm:[&_button]:min-h-tap max-sm:[&_input]:min-h-tap max-sm:[&_input]:text-base">
            <h2 className="text-lg font-bold text-ink mb-4">{editing ? 'Edit program' : 'New program'}</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Lender name</label>
                <input
                  value={form.lender_name}
                  onChange={(e) => setForm((f) => ({ ...f, lender_name: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2"
                  placeholder="e.g. Service Finance"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-ink mb-1">APR (%)</label>
                  <input
                    type="number"
                    step="0.001"
                    value={form.financing_rate}
                    onChange={(e) => setForm((f) => ({ ...f, financing_rate: e.target.value }))}
                    className="w-full border rounded-lg px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-ink mb-1">Term (months)</label>
                  <input
                    type="number"
                    value={form.term_months}
                    onChange={(e) => setForm((f) => ({ ...f, term_months: e.target.value }))}
                    className="w-full border rounded-lg px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Dealer fee (% of financed total)</label>
                <input
                  type="number"
                  step="0.001"
                  value={form.dealer_fee_percent}
                  onChange={(e) => setForm((f) => ({ ...f, dealer_fee_percent: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2"
                />
                <p className="text-sm text-ink mt-1">Internal only. Customers and reps do not see it on a quote.</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Sort order</label>
                <input
                  type="number"
                  value={form.sort_order}
                  onChange={(e) => setForm((f) => ({ ...f, sort_order: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <button type="button" disabled={saving} onClick={() => setShowModal(false)} className="px-4 py-2 border rounded-lg">
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !form.lender_name.trim()}
                onClick={save}
                className="px-4 py-2 bg-brand-700 text-white rounded-lg disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
