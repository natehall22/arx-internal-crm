'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'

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
  const [answered, setAnswered] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void fetch('/api/proposals/fast-start', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean } | null) => setEnabled(d?.enabled === true))
      .catch(() => setEnabled(false))
      .finally(() => setAnswered(true))
  }, [])
  const lower = word.toLowerCase()
  // On a phone the button is a plus beside the title; the words stay its name.
  const label = <><Plus aria-hidden="true" className="h-5 w-5 sm:hidden" strokeWidth={2} /><span className="max-sm:sr-only">{`New ${lower}`}</span></>
  // Same two slots before and after the answer, so the header never shifts and a tap never lands on a quote row underneath.
  // Three states: loading = invisible placeholder (no taps); not enabled = placeholder dropped; enabled = both buttons.
  return (
    <div className="flex flex-wrap gap-2">
      {enabled ? (
        <Button variant="secondary" className="min-h-[44px]" asChild><Link href="/proposals/builder?scratch=1" data-testid="scratch-pad-link">Just price it</Link></Button>
      ) : answered ? null : (
        <span aria-hidden="true" className="invisible pointer-events-none inline-flex min-h-[44px] items-center px-4 text-base font-medium" data-testid="scratch-pad-slot">Just price it</span>
      )}
      {enabled ? (
        <Button className="min-h-[44px] max-sm:min-w-tap max-sm:px-0" onClick={() => setOpen(true)} data-testid="fast-start-open">{label}</Button>
      ) : (
        <Button className="min-h-[44px] max-sm:min-w-tap max-sm:px-0" asChild><Link href="/proposals/builder">{label}</Link></Button>
      )}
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
