'use client'

import * as React from 'react'

import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import type { PackageTileData } from '@/lib/quotes/package-quote'

/**
 * The packages this person may quote (GET /api/quote-packages). Asked only when the company sells plans on quotes and is not priced
 * from a roof, so a roofing company never makes the call. Empty while loading, on any failure, and for people who may not quote.
 */
export function useQuotePackages(enabled = true): PackageTileData[] {
  const f = useOrgFeatures()
  const on = enabled && f.servicePlans && f.quoteApproval && !f.squaresPricing
  const [list, setList] = React.useState<PackageTileData[]>([])
  React.useEffect(() => {
    if (!on) return
    let live = true
    void fetch('/api/quote-packages', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ packages?: PackageTileData[] }>) : null))
      .catch(() => null)
      .then((d) => live && setList(Array.isArray(d?.packages) ? d.packages : []))
    return () => {
      live = false
    }
  }, [on])
  return on ? list : []
}
