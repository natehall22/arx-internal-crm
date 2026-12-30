'use client'

import { LoadFailed } from '@/components/ui/empty-state'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { COMP_PLAN_ROLE_OPTIONS } from '@/lib/comp-plan-roles'
import { dateWords } from '@/lib/pdf/pay-band'

type Plan = { id: string; name: string; is_active: boolean; base_percentage: number | string | null; applicable_roles: string[] | null }

type Row = { id: string; role: string; roleLabel: string; planId: string; planName: string | null; ratePercent: number | null; effectiveFrom: string }
type Gap = { role: string; roleLabel: string; people: Array<{ id: string; name: string }> }

const INK = 'rgb(var(--p-t-ink, 44 44 42))'

/**
 * Default pay plan by role: the plan used when someone has no assignment. Applies from the day it is set:
 * earlier sales are never restated. Anyone with an assignment keeps it.
 */
export default function DefaultPlansCard({ onOpenAssignments }: { /** Opens the tab where a person is given a plan. */ onOpenAssignments?: () => void }) {
  const [rows, setRows] = useState<Row[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [gaps, setGaps] = useState<Gap[]>([])
  const [role, setRole] = useState('')
  const [planId, setPlanId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    setFailed(false)
    try {
      const res = await fetch('/api/admin/comp-plans/defaults')
      if (!res.ok) return setFailed(true)
      const json = await res.json()
      setRows(json.defaults ?? [])
      setPlans(json.plans ?? [])
      setGaps(json.gaps ?? [])
    } catch {
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  // The current default per role is the most recent row that has started.
  const current = new Map<string, Row>()
  for (const r of [...rows].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))) if (!current.has(r.role)) current.set(r.role, r)

  if (failed) return <LoadFailed what="default pay plans" onRetry={() => void load()} />

  async function save() {
    if (!role || !planId) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/admin/comp-plans/defaults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, compPlanId: planId }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Could not save')
      setMessage('Saved. It applies to sales from today on.')
      setRole('')
      setPlanId('')
      await load()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const count = gaps.reduce((n, g) => n + g.people.length, 0)
  const planOptions = plans.filter((p) => !role || (p.applicable_roles ?? []).includes(role) || (p.applicable_roles ?? []).length === 0)

  return (
    <Card className="p-4 sm:p-6" aria-labelledby="default-plans-heading" role="region">
      <h2 id="default-plans-heading" className="look-card-title text-xl font-semibold text-ink">Default pay plan by role</h2>
      <p className="mt-1 text-sm" style={{ color: INK }}>
        Used when someone has no plan of their own. Starts the day you set it; earlier sales are not changed.
      </p>

      {gaps.length > 0 && (
        <div className="mt-3 rounded-ui bg-red-50 px-3 py-2 text-sm text-red-900" role="status">
          <p className="font-semibold">{count === 1 ? '1 person has' : `${count} people have`} no pay plan</p>
          {gaps.map((g) => (
            <p key={g.role} className="flex flex-wrap items-center gap-x-3">
              <span>{g.roleLabel}:</span>
              {g.people.map((p) =>
                onOpenAssignments ? (
                  <button key={p.id} type="button" onClick={onOpenAssignments} className="min-h-tap min-w-tap text-left font-semibold underline">{p.name}</button>
                ) : (
                  <span key={p.id} className="font-semibold">{p.name}</span>
                )
              )}
            </p>
          ))}
        </div>
      )}

      <ul className="mt-4 divide-y divide-gray-200">
        {Array.from(current.values()).map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm" style={{ color: INK }}>
            <span className="font-semibold">{r.roleLabel}</span>
            <span>
              {r.planName ?? 'Plan'}{r.ratePercent != null ? ` · ${r.ratePercent}%` : ''} <span className="text-[#57574f]">since {dateWords(r.effectiveFrom)}</span>
            </span>
          </li>
        ))}
        {current.size === 0 && <li className="py-2 text-sm" style={{ color: INK }}>No defaults set yet.</li>}
      </ul>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="text-sm font-medium" style={{ color: INK }}>
          Role
          <select value={role} onChange={(e) => { setRole(e.target.value); setPlanId('') }} className="mt-1 block min-h-[44px] w-full rounded-ui border border-surface-line bg-surface px-3 text-base text-ink">
            <option value="">Choose a role…</option>
            {COMP_PLAN_ROLE_OPTIONS.map((o) => <option key={o.role} value={o.role}>{o.label}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium" style={{ color: INK }}>
          Plan
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} className="mt-1 block min-h-[44px] w-full rounded-ui border border-surface-line bg-surface px-3 text-base text-ink" disabled={!role}>
            <option value="">Choose a plan…</option>
            {planOptions.map((p) => <option key={p.id} value={p.id}>{p.name}{p.base_percentage != null ? ` (${Number(p.base_percentage)}%)` : ''}{p.is_active ? '' : ' (inactive)'}</option>)}
          </select>
        </label>
        <Button className="self-end" onClick={save} disabled={busy || !role || !planId}>
          {busy ? 'Saving…' : 'Set default'}
        </Button>
      </div>
      {message && <p className="mt-2 text-sm" style={{ color: INK }} role="status">{message}</p>}
    </Card>
  )
}
