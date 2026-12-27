import { StatusPill } from '@/components/ui/badge'

/**
 * Payment-method pill in the job header: the shared StatusPill (colors in lib/status.ts, domain `payment`).
 *
 * When nothing upstream says how the job is paid, this says so rather than guessing. A pill that confidently reads
 * Cash on an insurance job is worse than no pill at all.
 */

export type JobPaymentMethod = 'insurance' | 'cash' | 'finance' | null

/** Normalises the stored values (`insurance` / `cash` / `finance`) plus common legacy spellings. */
export function normalizeJobPaymentMethod(raw: string | null | undefined): JobPaymentMethod {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'insurance') return 'insurance'
  if (value === 'cash') return 'cash'
  if (value === 'finance' || value === 'financed' || value === 'financing') return 'finance'
  return null
}

export default function JobPaymentMethodBanner({
  paymentMethod,
}: {
  paymentMethod: string | null | undefined
}) {
  return (
    <span className="inline-flex" data-testid="job-payment-method">
      <StatusPill domain="payment" value={normalizeJobPaymentMethod(paymentMethod) ?? 'unknown'} />
    </span>
  )
}
