import Link from 'next/link'

import { Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui'
import type { WaitingForSignature } from '@/lib/signing/waiting'

/**
 * Today's "Waiting for a signature" queue: customer, form, sent date; a row opens that form's status (resend, remind, void).
 * Renders nothing when the list is empty. The caller (loadWaitingForSignature) has already decided who may see it.
 */
export default function WaitingForSignatureCard({ items, total }: { items: WaitingForSignature[]; total: number }) {
  if (items.length === 0) return null
  return (
    <Card aria-label="Waiting for a signature">
      <CardHeader>
        <CardTitle>Waiting for a signature</CardTitle>
        <Badge tone="warning">{total}</Badge>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-surface-line">
          {items.map((i) => (
            <li key={i.id}>
              <Link href={i.href} className="flex min-h-tap items-center justify-between gap-3 py-2 hover:bg-surface-subtle">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-ink">{i.customer}</span>
                  <span className="block truncate text-ui-sm text-ink">{i.form}</span>
                </span>
                <span className="shrink-0 text-ui-sm text-ink">Sent {i.sentOn}</span>
              </Link>
            </li>
          ))}
        </ul>
        <Link href="/signing" className="mt-1 inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline">
          {total > items.length ? `See all ${total}` : 'See all forms'}
        </Link>
      </CardContent>
    </Card>
  )
}
