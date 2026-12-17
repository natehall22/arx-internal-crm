'use client'

import { useRef } from 'react'

import { countPre, decimalsOf, useCountMotion } from '@/components/ui/count-to'

/**
 * The dashboard's goal progress bar — ONE component for the classic "Progress vs goals" and every card goal
 * (app/dashboard/DashboardClient.tsx and CardDashboard both draw it). Markup is unchanged from the classic bar;
 * `format` only changes how the two numbers are written (money, percent). The current number counts and the bar fills from 0 on every
 * open (`money` = dollars: drawn at the real value on open, counted only on a live change). The goal itself is drawn as is.
 */
export default function GoalBar({
  label,
  current,
  goal,
  color,
  format,
  money,
}: {
  label: string
  current: number
  goal: number
  color: string
  format?: (n: number) => string
  money?: boolean
}) {
  const elRef = useRef<HTMLDivElement>(null)
  const percentage = Math.min((current / goal) * 100, 100)
  const isComplete = current >= goal
  const show = format ?? ((n: number) => n)
  const p = 10 ** decimalsOf(current)
  const { shown: countingCurrent, ready } = useCountMotion(current, { money, elRef })
  const shownCurrent = countingCurrent === null ? current : Math.round(countingCurrent * p) / p
  const shownShare = useCountMotion(percentage / 100, { money, elRef }).shown ?? percentage / 100
  const shownPercentage = Math.max(0, Math.min(100, shownShare * 100))

  return (
    <div ref={elRef} className={`mb-4 ${countPre(ready, money) ?? ''}`.trim()}>
      <div className="flex justify-between items-center mb-1">
        <span className="text-sm font-medium text-gray-700">{label}</span>
        <span className={`text-sm font-bold tabular-nums ${isComplete ? 'text-green-600' : 'text-gray-600'}`}>
          {show(shownCurrent)} / {show(goal)}
          {isComplete && ' ✓'}
        </span>
      </div>
      <div className="w-full bg-gray-200 rounded-full h-3 overflow-hidden">
        <div
          className={`h-full rounded-full ${color} ${
            isComplete ? 'ring-2 ring-green-400/80 ring-offset-1 ring-offset-white' : ''
          }`}
          style={{ width: `${shownPercentage}%` }}
        />
      </div>
      <p className="text-xs text-gray-700 mt-1 tabular-nums">
        {shownPercentage.toFixed(0)}% of weekly goal
      </p>
    </div>
  )
}
