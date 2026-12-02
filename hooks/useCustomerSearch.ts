'use client'

import * as React from 'react'

export type FoundCustomer = { id: string; name: string | null; phone?: string | null; address_text?: string | null }

/**
 * The ONE customer search box behaviour (GET /api/customers/search): waits for 2+ letters, debounces, returns the first 8, and says
 * `failed` when the search itself failed (so "No customer found" is never shown for a failed search). `enabled` = only search while a
 * picker is open / no customer is chosen yet.
 */
export function useCustomerSearch(query: string, enabled = true): { found: FoundCustomer[]; failed: boolean } {
  const [found, setFound] = React.useState<FoundCustomer[]>([])
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    const q = query.trim()
    if (!enabled || q.length < 2) { setFound([]); setFailed(false); return }
    let live = true
    const t = setTimeout(() => {
      void fetch(`/api/customers/search?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('search'))))
        .then((d: { customers?: FoundCustomer[] }) => { if (live) { setFound((d.customers ?? []).slice(0, 8)); setFailed(false) } })
        .catch(() => { if (live) { setFound([]); setFailed(true) } })
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [query, enabled])
  return { found, failed }
}
