/**
 * Payment-method pill in the job header.
 *
 * Colour is the whole point — ops reads this at a glance, so the method is carried by background colour, not just words.
 * Colour pairings are fixed by ops: insurance red/white, cash green/black, financed orange/black (all ≥ 4.5:1 contrast).
 *
 * When nothing upstream says how the job is paid, this says so rather than guessing. A pill that confidently reads
 * Cash on an insurance job is worse than no pill at all.
 */

export type JobPaymentMethod = 'insurance' | 'cash' | 'finance' | null

const STYLES: Record<
  'insurance' | 'cash' | 'finance' | 'unknown',
  { bg: string; fg: string; label: string }
> = {
  insurance: { bg: '#c81e1e', fg: '#ffffff', label: 'Insurance' },
  cash: { bg: '#16a34a', fg: '#000000', label: 'Cash' },
  finance: { bg: '#f97316', fg: '#000000', label: 'Financed' },
  unknown: { bg: '#d6d4ce', fg: '#2c2c2a', label: 'Payment method not set' },
}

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
    <span
      className="inline-flex min-h-7 items-center rounded-[8px] px-2.5 py-0.5 text-ui-sm font-semibold"
      style={{ backgroundColor: style.bg, color: style.fg }}
      data-testid="job-payment-method"
    >
      {style.label}
    </span>
  )
}
