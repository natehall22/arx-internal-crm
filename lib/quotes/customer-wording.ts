/**
 * What the customer's quote screen says, in ONE place (client-safe): the web `/q` page (components/quotes/QuoteClient.tsx) and the
 * iPhone app's "Sign here on my phone" (lib/soft-wash-in-person.ts `softWashInPersonView`) both read these, so the app can never
 * show different words than the page the customer would have signed.
 */
import { depositCents } from '@/lib/quotes/settings'
import type { QuotePrice, QuoteTaxMode } from '@/lib/quotes/pricing'
import { legacyTaxLabel, taxLineLabel } from '@/lib/sales-tax'

export const usd = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)

/** What the customer is told while their quote is held (`quoteHold`, lib/quotes/load.ts). */
export const QUOTE_BEING_UPDATED = 'This quote is being updated. We’ll let you know when it’s ready.'
export const QUOTE_HOLD_WORDS = { unpriced: QUOTE_BEING_UPDATED, saving: 'One moment, this quote is being saved' } as const

/** Is the quote still open for signing? (`/q` page and the rep-phone path.) Pure. */
export function quoteOpenState(p: { expires_at?: string | null; status?: string | null }, now: number = Date.now()): 'open' | 'expired' | 'unavailable' {
  if (p.expires_at && Date.parse(p.expires_at) < now) return 'expired'
  return ['draft', 'sent', 'viewed'].includes(String(p.status)) ? 'open' : 'unavailable'
}

/** The tax rows under the subtotal. */
export function quoteTaxRows(price: Pick<QuotePrice, 'legacy' | 'exempt' | 'taxCents' | 'taxLines'>, tax: QuoteTaxMode): Array<{ label: string; cents: number }> {
  const rows = allTaxRows(price, tax)
  return tax.off ? rows.filter((r) => r.cents > 0) : rows
}

function allTaxRows(price: Pick<QuotePrice, 'legacy' | 'exempt' | 'taxCents' | 'taxLines'>, tax: QuoteTaxMode): Array<{ label: string; cents: number }> {
  if (price.legacy) return [{ label: legacyTaxLabel(tax.kind === 'legacy' ? tax.percent : 0), cents: price.taxCents }]
  if (price.exempt) return [{ label: 'Sales tax (exempt)', cents: 0 }]
  return price.taxLines.map((l) => ({ label: taxLineLabel(l), cents: l.amount_cents }))
}

/** The sentence beside the agree tick. */
export function quoteAgreeLabel(a: { hasOneTime: boolean; drawnSignature: boolean; hasRecurring: boolean; hasTerms: boolean; totalCents: number }): string {
  const head = a.hasOneTime ? `I approve this quote for ${usd(a.totalCents)}${a.hasRecurring ? ' and the recurring service above' : ''}` : a.drawnSignature ? 'I agree to the service above' : 'I approve the recurring service above'
  return `${head}${a.hasTerms ? ' and agree to the terms' : ''}.`
}

/** What is due: the deposit after approving, or "Nothing due today" on a quote with no one-time part. Null = say nothing. */
export function quoteDueText(a: { hasOneTime: boolean; totalCents: number; deposit: { mode: string; percent: number; fixedCents: number } }): { label: string; cents: number } | null {
  if (!a.hasOneTime) return { label: 'Nothing due today', cents: 0 }
  const dep = depositCents(a.totalCents, { mode: a.deposit.mode as 'none' | 'percent' | 'fixed', percent: a.deposit.percent, fixedCents: a.deposit.fixedCents })
  return dep > 0 ? { label: 'Deposit due after you approve', cents: dep } : null
}

/** The one-line form of `quoteDueText` (the iPhone app). */
export function quoteDueLine(due: ReturnType<typeof quoteDueText>): string {
  return !due ? '' : due.cents > 0 ? `${due.label}: ${usd(due.cents)}` : due.label
}
