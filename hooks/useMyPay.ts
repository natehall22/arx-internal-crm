'use client'

import { useCallback, useEffect, useState } from 'react'

import type { MyPaySummary } from '@/lib/my-pay-summary'

/** Two pay cards can sit on one dashboard: they share one request (the pay plan is a heavy read) and so always show the same number. */
const REUSE_MS = 5000
let shared: { at: number; promise: Promise<MyPaySummary> } | null = null

function load(fresh: boolean): Promise<MyPaySummary> {
  if (!fresh && shared && Date.now() - shared.at < REUSE_MS) return shared.promise
  const promise = fetch('/api/commissions/weekly', { cache: 'no-store' }).then(async (res) => {
    const body = (await res.json().catch(() => null)) as { pay?: MyPaySummary } | null
    if (!res.ok || !body?.pay) throw new Error(`HTTP ${res.status}`)
    return body.pay
  })
  const mine = { at: Date.now(), promise }
  shared = mine
  promise.catch(() => {
    if (shared === mine) shared = null
  })
  return promise
}

/** The signed-in person's own pay. `pay` null and not `failed` = still loading: never draw a $0 for either. */
export function useMyPay(): { pay: MyPaySummary | null; failed: boolean; retry: () => void } {
  const [pay, setPay] = useState<MyPaySummary | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setFailed(false)
    load(attempt > 0).then(
      (p) => live && setPay(p),
      () => live && setFailed(true)
    )
    return () => {
      live = false
    }
  }, [attempt])
  return { pay, failed, retry: useCallback(() => setAttempt((n) => n + 1), []) }
}
