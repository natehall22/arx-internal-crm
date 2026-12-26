'use client'

import { useCallback, useEffect, useState } from 'react'

import type { MyCompPlan } from '@/components/payroll/MyCompPlanDialog'
import type { MyPaySummary } from '@/lib/my-pay-summary'

/** A dashboard card can be drawn, dropped and drawn again while the page settles: each address is asked once in this time. */
const REUSE_MS = 5000

type Shared<T> = { at: number; promise: Promise<T> }

/** One address, one reader. `value` undefined and not `failed` = still loading. */
function sharedRead<T>(url: string, read: (body: unknown) => T) {
  let shared: Shared<T> | null = null
  const load = (fresh: boolean): Promise<T> => {
    if (!fresh && shared && Date.now() - shared.at < REUSE_MS) return shared.promise
    const promise = fetch(url, { cache: 'no-store' }).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return read(await res.json())
    })
    const mine = { at: Date.now(), promise }
    shared = mine
    promise.catch(() => {
      if (shared === mine) shared = null
    })
    return promise
  }
  return function useSharedRead(): { value: T | undefined; failed: boolean; retry: () => void } {
    const [value, setValue] = useState<T | undefined>(undefined)
    const [failed, setFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      let live = true
      setFailed(false)
      load(attempt > 0).then(
        (v) => live && setValue(v),
        () => live && setFailed(true)
      )
      return () => {
        live = false
      }
    }, [attempt])
    return { value, failed, retry: useCallback(() => setAttempt((n) => n + 1), []) }
  }
}

const usePay = sharedRead<MyPaySummary>('/api/commissions/weekly', (body) => {
  const pay = (body as { pay?: MyPaySummary } | null)?.pay
  if (!pay) throw new Error('No pay in the answer')
  return pay
})

/** The signed-in person's own pay. `pay` null and not `failed` = still loading: never draw a $0 for either. */
export function useMyPay(): { pay: MyPaySummary | null; failed: boolean; retry: () => void } {
  const { value, failed, retry } = usePay()
  return { pay: value ?? null, failed, retry }
}

/** The signed-in person's own comp plan, with their own rates on it. `value` null = they have none; undefined = not known yet. */
export const useMyCompPlan = sharedRead<MyCompPlan | null>('/api/user/comp-plan', (body) => {
  const b = body as { hasCompPlan?: boolean; compPlan?: MyCompPlan | null; assignment?: { override_percentage?: number | null; hourly_rate_override?: number | null } }
  return b.hasCompPlan && b.compPlan ? { ...b.compPlan, override_percentage: b.assignment?.override_percentage ?? null, hourly_rate_override: b.assignment?.hourly_rate_override ?? null } : null
})
