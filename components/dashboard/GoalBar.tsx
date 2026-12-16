'use client'

import { decimalsOf, useCountTo } from '@/components/ui/count-to'

/**
 * The dashboard's goal progress bar — ONE component for the classic "Progress vs goals" and every card goal
 * (app/dashboard/DashboardClient.tsx and CardDashboard both draw it). Markup is unchanged from the classic bar;
 * `format` only changes how the two numbers are written (money, percent). The current number counts and the bar fills from what
 * this person last saw (`memoryKey`; never pass one for money: the cards guard that with cardShowsMoney). The goal itself is drawn as is.
 */
export default function GoalBar({
  label,
  current,
  goal,
  color,
  format,
  memoryKey,
}: {
  label: string
  current: number
  goal: number
  color: string
  format?: (n: number) => string
  memoryKey?: string
}) {
  const percentage = Math.min((current / goal) * 100, 100)
  const isComplete = current >= goal
  const show = format ?? ((n: number) => n)
  const p = 10 ** decimalsOf(current)
  const countingCurrent = useCountTo(current, { memoryKey: memoryKey ? `${memoryKey}:n` : undefined })
  const shownCurrent = countingCurrent === null ? current : Math.round(countingCurrent * p) / p
  const shownShare = useCountTo(percentage / 100, { memoryKey: memoryKey ? `${memoryKey}:bar` : undefined }) ?? percentage / 100
  const shownPercentage = Math.max(0, Math.min(100, shownShare * 100))

  return (
    <div className="mb-4">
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
