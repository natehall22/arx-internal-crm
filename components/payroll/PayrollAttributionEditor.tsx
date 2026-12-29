'use client'

import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { toast } from '@/components/ui/toast'

type OrgUser = { id: string; full_name: string }

export type PayrollAttributionData = {
  opportunity_id: string
  setter_user_id: string | null
  closer_user_id: string | null
  setter_name: string | null
  closer_name: string | null
}

type Props = {
  opportunityId: string
  initial: PayrollAttributionData
  canEdit: boolean
  /** Sync parent state after save (e.g. job detail). If omitted, `router.refresh()` runs when possible. */
  onSaved?: (next: PayrollAttributionData) => void
}

export default function PayrollAttributionEditor({
  opportunityId,
  initial,
  canEdit,
  onSaved,
}: Props) {
  const router = useRouter()
  // Without payroll the same names are the sale's credit.
  const payrollOn = useOrgFeatures().payroll
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([])
  const [saving, setSaving] = useState(false)
  const [setterEditId, setSetterEditId] = useState('')
  const [closerEditId, setCloserEditId] = useState('')
  // Once the contract is signed, a change needs a reason (logged); the server enforces it.
  const [reason, setReason] = useState('')
  const [display, setDisplay] = useState({
    setter_name: initial.setter_name,
    closer_name: initial.closer_name,
    setter_user_id: initial.setter_user_id,
    closer_user_id: initial.closer_user_id,
  })

  useEffect(() => {
    const load = async () => {
      try {
        const response = await fetch('/api/users')
        if (response.ok) {
          const data = await response.json()
          setOrgUsers(data.users || [])
        }
      } catch (e) {
        console.error('Error loading org users:', e)
      }
    }
    load()
  }, [])

  useEffect(() => {
    setSetterEditId(initial.setter_user_id || '')
    setCloserEditId(initial.closer_user_id || '')
    setDisplay({
      setter_name: initial.setter_name,
      closer_name: initial.closer_name,
      setter_user_id: initial.setter_user_id,
      closer_user_id: initial.closer_user_id,
    })
  }, [
    initial.opportunity_id,
    initial.setter_user_id,
    initial.closer_user_id,
    initial.setter_name,
    initial.closer_name,
  ])

  const save = async () => {
    setSaving(true)
    try {
      const res = await fetch(`/api/opportunities/${opportunityId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setter_user_id: setterEditId || null,
          owner_user_id: closerEditId || null,
          sale_credit_change_reason: reason.trim() || null,
        }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        toast.error((j as { error?: string }).error || 'Could not save attribution')
        return
      }
      const setterName = setterEditId
        ? orgUsers.find((u) => u.id === setterEditId)?.full_name || null
        : null
      const closerName = closerEditId
        ? orgUsers.find((u) => u.id === closerEditId)?.full_name || null
        : null
      const next: PayrollAttributionData = {
        opportunity_id: opportunityId,
        setter_user_id: setterEditId || null,
        closer_user_id: closerEditId || null,
        setter_name: setterName,
        closer_name: closerName,
      }
      setReason('')
      setDisplay({
        setter_name: setterName,
        closer_name: closerName,
        setter_user_id: next.setter_user_id,
        closer_user_id: next.closer_user_id,
      })
      onSaved?.(next)
      if (!onSaved) {
        router.refresh()
      }
    } finally {
      setSaving(false)
    }
  }

  // A "#payroll-attribution-section" link or a "Fix it" link to who gets paid opens the row (job and project page).
  const rowRef = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const openIfAsked = () => {
      const fix = new URLSearchParams(window.location.search).get('fix')
      if (window.location.hash !== '#payroll-attribution-section' && !['no_closer', 'no_setter', 'self_gen_setter_conflict'].includes(fix ?? '')) return
      if (!rowRef.current) return
      rowRef.current.open = true
      if (window.location.hash) rowRef.current.scrollIntoView({ block: 'center' })
    }
    openIfAsked()
    window.addEventListener('hashchange', openIfAsked)
    return () => window.removeEventListener('hashchange', openIfAsked)
  }, [])

  return (
    <details ref={rowRef} className="bg-white rounded-xl shadow-sm border px-4 py-1">
      <summary className="flex min-h-[44px] cursor-pointer flex-wrap items-center gap-x-3">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">{payrollOn ? 'Payroll attribution' : 'Sale credit'}</h2>
        {/* Phone: the names get their own full line under the title and "Change". */}
        <span className="order-last min-w-0 basis-full text-sm text-gray-900 sm:order-none sm:flex-1 sm:basis-0">
          {/* roofing-ok: the card's own two role names, as on its fields below */}
          {`Setter ${display.setter_name || '—'} · Closer ${display.closer_name || '—'}`}
        </span>
        <span className="ml-auto text-sm font-semibold text-gray-900 underline underline-offset-2">{canEdit ? 'Change' : 'Details'}</span>
      </summary>
      <div className="pb-3 pt-2">
      <p className="text-sm text-gray-700 mb-4">
        Setter and closer were confirmed when the contract was signed and decide who is paid. Only an owner
        can change them now, and the reason is saved.
      </p>
      {canEdit ? (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Setter</label>
            <select
              value={setterEditId}
              onChange={(e) => setSetterEditId(e.target.value)}
              className="w-full max-w-md min-h-[44px] border border-gray-400 rounded-lg px-3 py-2 text-base sm:text-sm text-gray-900"
            >
              <option value="">— None —</option>
              {orgUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || u.id}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Closer</label>
            <select
              value={closerEditId}
              onChange={(e) => setCloserEditId(e.target.value)}
              className="w-full max-w-md min-h-[44px] border border-gray-400 rounded-lg px-3 py-2 text-base sm:text-sm text-gray-900"
            >
              <option value="">— None —</option>
              {orgUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || u.id}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}>
              Reason for the change (required after the contract is signed)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full max-w-md min-h-[44px] border border-gray-400 rounded-lg px-3 py-2 text-base sm:text-sm"
              style={{ color: 'rgb(var(--p-t-ink, 44 44 42))' }}
            />
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={save}
            className="min-h-[44px] w-full sm:w-auto px-4 py-2 border border-gray-300 text-gray-900 rounded-lg hover:bg-gray-50 text-sm font-medium disabled:bg-gray-200 disabled:text-ink"
          >
            {saving ? 'Saving…' : 'Save attribution'}
          </button>
        </div>
      ) : (
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-gray-600">Setter</dt>
            <dd className="font-medium text-gray-900 text-right">{display.setter_name || '—'}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-gray-600">Closer</dt>
            <dd className="font-medium text-gray-900 text-right">{display.closer_name || '—'}</dd>
          </div>
        </dl>
      )}
      </div>
    </details>
  )
}
