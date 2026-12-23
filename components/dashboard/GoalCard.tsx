'use client'

import Link from 'next/link'
import { useState } from 'react'

import { Card } from '@/components/ui/card'
import { CountTo, formatCount } from '@/components/ui/count-to'
import { GoalRing } from '@/components/ui/goal-ring'
import { goalShare, repGoalGap } from '@/lib/dashboard-roles'
import type { GoalData } from '@/lib/dashboard-cards'

/**
 * The month's goal ring (role dashboards). Dollars / Sales toggle when the owner chose "both" for this role; the ring and the
 * numbers count from 0 on every open. Owners also see the reps' goals checked against the company goal. Every
 * number arrives from the server (the Sales report, Settings → Goals, Sisu goals); nothing is worked out here but the share.
 */
export default function GoalCard({ g, className }: { g: GoalData; className?: string }) {
  const dollarsOk = g.dollars !== null
  const canToggle = g.goalType === 'both' && dollarsOk
  const [mode, setMode] = useState<'dollars' | 'sales'>(g.goalType !== 'sales' && dollarsOk ? 'dollars' : 'sales')
  // After a toggle the other mode's numbers SNAP into place (no count across modes); the count runs only on first draw.
  const [toggled, setToggled] = useState(false)
  const m = mode === 'dollars' && g.dollars ? g.dollars : g.sales
  const fmt = mode === 'dollars' ? 'money' : 'count'
  const share = goalShare(m)
  const unit = (n: number) => (mode === 'dollars' ? formatCount('money', n) : `${formatCount('count', n)} sale${n === 1 ? '' : 's'}`)
  const left = m.goal !== null && m.value !== null ? m.goal - m.value : null
  const reps = g.reps
  const companyGoal = mode === 'dollars' ? g.dollars?.goal ?? null : g.sales.goal
  const repTotal = reps ? (mode === 'dollars' ? reps.dollars : reps.sales) : null
  const gap = repGoalGap(companyGoal, repTotal).short
  return (
    <Card className={`p-4 sm:col-span-2${className ? ` ${className}` : ''}`} data-card={g.key}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base sm:text-lg font-semibold text-gray-900">{g.whose === 'mine' ? 'Your goal this month' : g.label}</h2>
          {g.filterNote ? <p className="text-sm font-medium text-gray-900" data-filter-note>{g.filterNote}</p> : null}
        </div>
        {canToggle ? (
          <div role="group" aria-label="Goal measured by" className="look-seg inline-flex rounded-ui border border-gray-300 overflow-hidden">
            {(['dollars', 'sales'] as const).map((x) => (
              <button key={x} type="button" aria-pressed={mode === x} onClick={() => { if (x !== mode) { setToggled(true); setMode(x) } }} className={`look-chip ${mode === x ? 'look-chip-on ' : ''}min-h-[44px] px-4 text-sm font-semibold ${mode === x ? 'bg-brand-700 text-white' : 'bg-white text-gray-900'}`}>
                {x === 'dollars' ? 'Dollars' : 'Sales'}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {m.goal === null && m.value === 0 && !reps?.people ? (
        // Nothing sold and no goal: one line and the way to start, not a blank ring over "$0".
        <p className="mt-2 text-base font-semibold text-gray-900">
          {g.whose === 'mine' ? 'No goal is set for you this month yet. Ask your manager.' : 'No monthly goal is set yet.'}
          {g.setHref ? <> <Link href={g.setHref} className="inline-flex min-h-[44px] items-center text-brand-800 underline">Set it in Goals</Link></> : null}
        </p>
      ) : (<>
      <div className="mt-3 flex items-center gap-4">
        <GoalRing key={`ring-${mode}`} instant={toggled} share={share} label={share === null ? 'No goal set' : `${Math.round(share * 100)} percent of the monthly goal`} />
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium text-gray-800">Sold so far</p>
          <p className="text-xl sm:text-2xl font-bold text-gray-900 tabular-nums">
            <CountTo key={`n-${mode}`} instant={toggled} value={m.value} format={fmt} />
            {m.goal !== null ? <span className="text-base font-semibold text-gray-800"> of {unit(m.goal)}</span> : null}
          </p>
          {m.goal === null ? (
            <p className="text-sm text-gray-800">
              {g.whose === 'mine' ? 'No goal is set for you this month yet. Ask your manager.' : 'No monthly goal is set yet.'}
              {g.setHref ? <> <Link href={g.setHref} className="font-semibold text-brand-800 underline">Set it in Goals</Link></> : null}
            </p>
          ) : left !== null && left > 0 ? (
            <p className="text-sm text-gray-800">{unit(left)} to go</p>
          ) : (
            <p className="text-sm font-semibold text-green-800">Goal reached</p>
          )}
          {mode === 'sales' && g.goalType === 'dollars' && !dollarsOk ? <p className="text-sm text-gray-800">Dollar goals need the money permission, so sales are shown.</p> : null}
        </div>
      </div>
      {reps ? (
        <div className="mt-3 border-t border-gray-100 pt-3 text-sm" data-reps-check>
          {reps.people === 0 || repTotal === null ? (
            <p className="text-gray-800">No rep has a {mode === 'dollars' ? 'dollar' : 'sales'} goal for this month yet.</p>
          ) : companyGoal === null ? (
            <p className="text-gray-800">{reps.people} {reps.people === 1 ? 'rep’s goal adds' : 'reps’ goals add'} up to {unit(repTotal)} this month.</p>
          ) : (
            <>
              <p className="text-gray-900">{reps.people} {reps.people === 1 ? 'rep’s goal adds' : 'reps’ goals add'} up to <span className="font-semibold">{unit(repTotal)}</span> of your {unit(companyGoal)} goal.</p>
              {gap !== null ? <p className="font-semibold text-red-800">{unit(gap)} short. Raise rep goals.</p> : <p className="font-semibold text-green-800">Reps’ goals cover your goal.</p>}
            </>
          )}
        </div>
      ) : null}
      </>)}
    </Card>
  )
}
