'use client'

import Link from 'next/link'

import { Button } from '@/components/ui/button'
import { PageShell } from '@/components/ui/page-shell'

/** Sign-in can land here, so a page that fails to load must still offer the way on. */
export default function WhatsNewError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    // No menu: it could be what broke, and the button is the way out.
    <PageShell nav={false}>
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-ui-lg font-semibold text-ink">What&apos;s new could not load.</p>
        <Button asChild size="lg" className="max-sm:w-full">
          <Link href="/today">Go to Today</Link>
        </Button>
        <Button variant="secondary" className="max-sm:w-full" onClick={() => reset()}>Try again</Button>
      </div>
    </PageShell>
  )
}
