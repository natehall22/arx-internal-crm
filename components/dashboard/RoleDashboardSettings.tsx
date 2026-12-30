'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Card } from '@/components/ui/card'
import { formatCount } from '@/components/ui/count-to'
import { DASHBOARD_ROLE_LABELS, GOAL_TYPES, GOAL_TYPE_LABELS, repGoalGap, type DashboardRoleSettings, type GoalType } from '@/lib/dashboard-roles'

export type GoalCheck = { month: string; company: { dollars: number | null; sales: number | null }; reps: { dollars: number | null; sales: number | null; people: number } }

/**
 * Settings → Dashboard settings → "Dashboard by role": the owner's switch (each role starts on its standard preset and each person
 * can arrange their own), the goal type per role (dollars, number of sales, or both), and the month's company goal checked against
 * the reps' goals. The goal itself is typed in Goals (org_monthly_goals); reps' goals in Sisu. Saves through PATCH
 * /api/admin/dashboard-cards (switch: owner; goal types: owners and admins).
 */
export default function RoleDashboardSettings({ roles, canSwitch, canEditGoals, goalCheck, onSaved }: { roles: DashboardRoleSettings; canSwitch: boolean; canEditGoals: boolean; goalCheck: GoalCheck | null; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  async function save(set: Partial<DashboardRoleSettings>) {
    if (busy) return
    setBusy(true)
    setMessage(null)
    const res = await fetch('/api/admin/dashboard-cards', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(set) }).catch(() => null)
    const body = res ? await res.json().catch(() => ({})) : {}
    setBusy(false)
    if (!res || !res.ok) return setMessage({ kind: 'error', text: body.error || 'Could not save.' })
    setMessage({ kind: 'ok', text: 'Saved.' })
    onSaved()
  }
  const money = (n: number) => formatCount('money', n)
  const people = goalCheck?.reps.people ?? 0
  const line = (label: string, company: number | null, reps: number | null, fmt: (n: number) => string) => {
    if (company === null) return <li>{label}: no company goal set for this month.</li>
    if (reps === null) return <li>{label}: no rep has a goal for this month yet (goal {fmt(company)}).</li>
    const short = repGoalGap(company, reps).short
    return (
      <li>
        {label}: {people} {people === 1 ? 'rep’s goal adds' : 'reps’ goals add'} up to <span className="font-semibold">{fmt(reps)}</span> of your {fmt(company)} goal.{' '}
        {short !== null ? <span className="font-semibold text-red-800">{fmt(short)} short. Raise rep goals.</span> : <span className="font-semibold text-green-800">Covered.</span>}
      </li>
    )
  }
  return (
    <Card className="p-4 sm:p-6" aria-label="Dashboard by role" data-role-settings role="region">
      <h2 className="look-card-title text-xl font-semibold text-ink mb-1">Dashboard by role</h2>
      <p className="text-sm text-ink mb-4">Owners and admins, operations and sales reps each start on a standard dashboard made for their job. Each person can then arrange their own and reset it to standard. Everyone else (crews, field staff, bookkeepers) keeps the dashboard they have.</p>
      {message ? <p role="status" className={`mb-4 rounded-ui border p-3 text-sm ${message.kind === 'ok' ? 'border-green-200 bg-green-50 text-green-800' : 'border-red-200 bg-red-50 text-red-800'}`}>{message.text}</p> : null}
      <label className="flex min-h-[44px] items-center gap-3 text-base font-medium text-ink">
        <input type="checkbox" className="h-6 w-6" checked={roles.roleDashboards} disabled={!canSwitch || busy} onChange={(e) => save({ roleDashboards: e.target.checked })} />
        Use role dashboards
      </label>
      {!canSwitch ? <p className="text-sm text-ink">Only the owner can turn this on or off.</p> : null}
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {(['owner', 'sales'] as const).map((r) => {
          const key = r === 'owner' ? 'ownerGoalType' : 'salesGoalType'
          return (
            <label key={r} className="block">
              <span className="block text-sm font-semibold text-ink">Goal for {DASHBOARD_ROLE_LABELS[r].toLowerCase()}</span>
              <select className="mt-1 block w-full min-h-[44px] rounded-ui border border-gray-300 bg-white px-3 text-base text-ink disabled:bg-gray-100 disabled:text-ink disabled:opacity-100" value={roles[key]} disabled={!canEditGoals || busy} onChange={(e) => save({ [key]: e.target.value as GoalType })}>
                {GOAL_TYPES.map((g) => <option key={g} value={g}>{GOAL_TYPE_LABELS[g]}</option>)}
              </select>
            </label>
          )
        })}
      </div>
      <p className="mt-2 text-sm text-ink">Operations has no goal ring (no money shown).</p>
      {goalCheck ? (
        <div className="mt-4 rounded-ui border border-gray-200 p-3" data-goal-check>
          <p className="text-sm font-semibold text-ink">This month’s goal ({goalCheck.month}) against your reps’ goals</p>
          <ul className="mt-1 space-y-1 text-sm text-ink">
            {line('Dollars', goalCheck.company.dollars, goalCheck.reps.dollars, money)}
            {line('Sales', goalCheck.company.sales, goalCheck.reps.sales, (n) => formatCount('count', n))}
          </ul>
          <p className="mt-2 text-sm text-ink">
            The company goal is set in <Link href="/admin/goals" className="font-semibold text-brand-800 underline">Goals</Link>. Counted: active closers and sales reps with a Sisu goal in effect this month (weekly goals counted for the days of this month; a part-sale rounds up). Managers, setters and owners are not counted. Each rep’s goal is set on its own; nothing is split for you.
          </p>
        </div>
      ) : null}
    </Card>
  )
}
