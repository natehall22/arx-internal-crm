import { ShieldCheck } from 'lucide-react'
import Link from 'next/link'

import { Button } from '@/components/ui/button'

/** Shown only while someone whose role needs two-step sign-in has not set it up. After `by`, every page sends them to set it up. */
export function TwoStepReminder({ by }: { by: string }) {
  return (
    <section aria-label="Two-step sign-in" data-testid="two-step-reminder" data-tint="gold" className="look-card mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-surface-line bg-surface px-4 py-3 shadow-card sm:px-5">
      <ShieldCheck aria-hidden="true" className="h-6 w-6 shrink-0 text-ink" strokeWidth={1.75} />
      <p className="m-0 min-w-0 flex-1 basis-56 text-ui-base text-ink"><span className="font-semibold">Set up two-step sign-in by {by}.</span> It takes about a minute. After that, you can’t open the CRM until it’s done.</p>
      <Button asChild variant="secondary"><Link href="/two-step">Set it up</Link></Button>
    </section>
  )
}
