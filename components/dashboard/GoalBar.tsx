'use client'

import { useRef } from 'react'

import { countPre, decimalsOf, useCountMotion } from '@/components/ui/count-to'

/**
 * The dashboard's goal progress bar — ONE component for the classic "Progress vs goals" and every card goal
 * (app/dashboard/DashboardClient.tsx and CardDashboard both draw it). Markup is unchanged from the classic bar;
 * `format` only changes how the two numbers are written (money, percent). The current number counts and the bar fills from 0 on every
 * open. The goal itself is drawn as is.
 */
export default function GoalBar({
  label,
  current,
  goal,
  format,
  instant = false,
}: {
  label: string
  current: number
  goal: number
  format?: (n: number) => string
  /** Money: drawn as it is, never counted. */
  instant?: boolean
}) {
  const elRef = useRef<HTMLDivElement>(null)
  const percentage = Math.min((current / goal) * 100, 100)
  const isComplete = current >= goal
  const show = format ?? ((n: number) => n)
  const p = 10 ** decimalsOf(current)
  const { shown: countingCurrent, ready } = useCountMotion(current, { elRef, instant })
  const shownCurrent = countingCurrent === null ? current : Math.round(countingCurrent * p) / p
  const shownShare = useCountMotion(percentage / 100, { elRef, instant }).shown ?? percentage / 100
  const shownPercentage = Math.max(0, Math.min(100, shownShare * 100))

  return (
    <div ref={elRef} className={`mb-4 ${countPre(ready) ?? ''}`.trim()}>
      <div className="flex justify-between items-center mb-1">
        <span className="text-sm font-medium text-gray-700">{label}</span>
        <span className={`text-sm font-bold tabular-nums ${isComplete ? 'text-green-600' : 'text-gray-600'}`}>
          {show(shownCurrent)} / {show(goal)}
          {isComplete && ' ✓'}
        </span>
      </div>
      <div className="w-full bg-gray-200 rounded-full h-3 overflow-hidden">
        <div
          className={`h-full rounded-full ${
            // Muted teal on the way, green once reached.
            isComplete ? 'bg-green-600 ring-2 ring-green-400/80 ring-offset-1 ring-offset-white' : 'bg-cc-teal-solid'
          }`}
          style={{ width: `${shownPercentage}%` }}
        />
      </div>
      <p className="text-sm text-gray-700 mt-1 tabular-nums">
        {shownPercentage.toFixed(0)}% of weekly goal
      </p>
    </div>
  )
}
