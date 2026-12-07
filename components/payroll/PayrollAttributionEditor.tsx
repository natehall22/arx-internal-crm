'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/ui/toast'

type OrgUser = { id: string; full_name: string }

export type PayrollAttributionData = {
  opportunity_id: string
  setter_user_id: string | null
  closer_user_id: string | null
  setter_name: string | null
  closer_name: string | null
  /** The flag payroll pays on (lib/job-self-gen-attribution.ts payableSelfGenFlag): true only when a person confirmed it. */
  is_self_generated?: boolean | null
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
  const [orgUsers, setOrgUsers] = useState<OrgUser[]>([])
  const [saving, setSaving] = useState(false)
  const [setterEditId, setSetterEditId] = useState('')
  const [closerEditId, setCloserEditId] = useState('')
  // Once the contract is signed, a change needs a reason (logged); the server enforces it.
  const [reason, setReason] = useState('')
  const [selfGen, setSelfGen] = useState(initial.is_self_generated === true)
  const [savedSelfGen, setSavedSelfGen] = useState(initial.is_self_generated === true)
  const [savingSelfGen, setSavingSelfGen] = useState(false)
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
    setSelfGen(initial.is_self_generated === true)
    setSavedSelfGen(initial.is_self_generated === true)
    setCloserEditId(initial.closer_user_id || '')
    setDisplay({
      setter_name: initial.setter_name,
      closer_name: initial.closer_name,
      setter_user_id: initial.setter_user_id,
      closer_user_id: initial.closer_user_id,
    })
  }, [
    initial.opportunity_id,
    initial.is_self_generated,
    initial.setter_user_id,
    initial.closer_user_id,
    initial.setter_name,
    initial.closer_name,
  ])

  /** Self-generated: the existing route (saveDealSaleCredit, the one writer) decides; after signing it needs the reason below. */
  const saveSelfGen = async () => {
    setSavingSelfGen(true)
    try {
      const res = await fetch('/api/admin/payroll/self-generated', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opportunity_id: opportunityId, is_self_generated: selfGen, reason: reason.trim() || null }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        toast.error((j as { error?: string }).error || 'Could not save self-generated')
        return
      }
      setSavedSelfGen(selfGen)
      setReason('')
      onSaved?.({ opportunity_id: opportunityId, setter_user_id: display.setter_user_id, closer_user_id: display.closer_user_id, setter_name: display.setter_name, closer_name: display.closer_name, is_self_generated: selfGen })
      if (!onSaved) router.refresh()
    } finally {
      setSavingSelfGen(false)
    }
  }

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
        is_self_generated: savedSelfGen,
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

  return (
    <div className="bg-white rounded-xl shadow-sm border p-4 sm:p-6">
      <h2 className="text-base sm:text-lg font-semibold text-gray-900 mb-1">Payroll attribution</h2>
      <p className="text-xs text-gray-700 mb-4">
        Setter and closer were confirmed when the contract was signed and decide who is paid. Only an owner
        can change them now, and the reason is saved.
      </p>
      {canEdit ? (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Setter</label>
            <select
              value={setterEditId}
              data-fix-field="setter"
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
              data-fix-field="closer"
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
          <div className="rounded-ui border border-gray-300 p-3">
            <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium" style={{ color: '#2c2c2a' }}>
              <input
                type="checkbox"
                checked={selfGen}
                data-fix-field="self-generated"
                onChange={(e) => setSelfGen(e.target.checked)}
                className="h-6 w-6 shrink-0"
              />
              <span>Self-generated (found by the person who sold it)</span>
            </label>
            <button
              type="button"
              disabled={savingSelfGen || selfGen === savedSelfGen}
              onClick={saveSelfGen}
              className="mt-2 min-h-[44px] w-full sm:w-auto px-4 py-2 bg-brand-800 text-white rounded-ui hover:bg-brand-900 text-sm font-medium disabled:bg-gray-100 disabled:text-gray-700 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300"
            >
              {savingSelfGen ? 'Saving…' : 'Save self-generated'}
            </button>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: '#2c2c2a' }}>
              Reason for the change (required after the contract is signed)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full max-w-md min-h-[44px] border border-gray-400 rounded-lg px-3 py-2 text-base sm:text-sm"
              style={{ color: '#2c2c2a' }}
            />
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={save}
            className="min-h-[44px] w-full sm:w-auto px-4 py-2 bg-brand-800 text-white rounded-lg hover:bg-brand-900 text-sm font-medium disabled:bg-gray-100 disabled:text-gray-600 disabled:ring-1 disabled:ring-inset disabled:ring-gray-300"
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
          <div className="flex justify-between gap-4">
            <dt className="text-gray-600">Self-generated</dt>
            <dd className="font-medium text-gray-900 text-right">{savedSelfGen ? 'Yes' : 'No'}</dd>
          </div>
        </dl>
      )}
    </div>
  )
}
