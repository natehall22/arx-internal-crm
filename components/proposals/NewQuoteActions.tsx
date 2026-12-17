'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import FastStartSheet from '@/components/proposals/FastStartSheet'
import { Button } from '@/components/ui/button'

/**
 * "New quote" on the proposals list. With Fast start on for the company (quoteMargin.quickPricing) and the person allowed to quote:
 * "New quote" opens the Fast start sheet and lands in the builder on the new deal, and "Just price it" opens the Scratch pad
 * (nothing saved until Save as quote). Otherwise the plain link to the builder, exactly as before.
 */
export default function NewQuoteActions({ word }: { word: string }) {
  const router = useRouter()
  const [enabled, setEnabled] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void fetch('/api/proposals/fast-start', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => setEnabled(d?.enabled === true))
      .catch(() => setEnabled(false))
  }, [])
  const lower = word.toLowerCase()
  if (!enabled) return <Button asChild><Link href="/proposals/builder">{`New ${lower}`}</Link></Button>
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" className="min-h-[44px]" asChild><Link href="/proposals/builder?scratch=1" data-testid="scratch-pad-link">Just price it</Link></Button>
      <Button className="min-h-[44px]" onClick={() => setOpen(true)} data-testid="fast-start-open">{`New ${lower}`}</Button>
      {open && (
        <FastStartSheet
          title={`New ${lower}`}
          actionLabel={`Start ${lower}`}
          onClose={() => setOpen(false)}
          onDone={(r) => router.push(`/proposals/builder?opportunity_id=${encodeURIComponent(r.opportunityId)}`)}
        />
      )}
    </div>
  )
}
