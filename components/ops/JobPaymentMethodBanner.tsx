/**
 * Payment-method pill in the job header: a quiet kit badge. The colour family still tells the methods apart at a glance
 * (insurance red, cash green, financed amber), always with the word.
 *
 * When nothing upstream says how the job is paid, this says so rather than guessing. A pill that confidently reads
 * Cash on an insurance job is worse than no pill at all.
 */

import { Badge } from '@/components/ui/badge'

export type JobPaymentMethod = 'insurance' | 'cash' | 'finance' | null

const STYLES = {
  insurance: { tone: 'danger', label: 'Insurance' },
  cash: { tone: 'success', label: 'Cash' },
  finance: { tone: 'warning', label: 'Financed' },
  unknown: { tone: 'neutral', label: 'Payment method not set' },
} as const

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
  const method = normalizeJobPaymentMethod(paymentMethod)
  const style = STYLES[method ?? 'unknown']

  return (
    <Badge tone={style.tone} data-testid="job-payment-method">
      {style.label}
    </Badge>
  )
}
