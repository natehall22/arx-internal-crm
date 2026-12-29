/**
 * THE source of the "Add payment" choices (type and payer) for a company. Client-safe and pure.
 * - Roofing (and the original company): exactly the old lists, words and default.
 * - Any other company: Deposit / Payment (default) / Final payment / Other; a home builder also gets Draw.
 * - Insurance types (ACV, Supplement, Deductible) and the Insurance / Financing payers only for roofing or a company that
 *   turned the Insurance claims feature on.
 * Stored values of the old types never change; 'payment', 'draw' and 'builder' are new values (migration 202612010150).
 * Readers of these values: lib/payment-receipt.ts (payer 'homeowner' only gets a receipt), lib/invoices.ts (deposit lookup),
 * QuickBooks / reports / payroll rules pass the strings through and never branch on a type list.
 */
import { DEFAULT_INDUSTRY_PROFILE } from '@/lib/industry-profiles'
import type { PaymentPayer, PaymentType } from '@/lib/types/job-payments'
import { PAYMENT_PAYER_LABELS, PAYMENT_TYPE_LABELS } from '@/lib/types/job-payments'

export type PaymentChoiceInput = {
  profileId: string | null | undefined
  insuranceOn: boolean
  /**
   * The database accepts the newer values ('payment', 'draw', 'builder': migration 202612010150). False = offer only the
   * older ones, so a payment can never be refused by the database. Roofing never uses the new values.
   */
  extended?: boolean
}

const isRoofing = (id: string | null | undefined) => !id || id === DEFAULT_INDUSTRY_PROFILE

export function paymentTypeChoices(i: PaymentChoiceInput): PaymentType[] {
  if (isRoofing(i.profileId)) return ['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other']
  const extended = i.extended !== false
  const out: PaymentType[] = ['deposit']
  if (i.insuranceOn) out.push('insurance_acv', 'insurance_supplement', 'deductible')
  if (extended) out.push('payment')
  if (extended && i.profileId === 'home_builder') out.push('draw')
  out.push('final', 'other')
  return out
}

/** Roofing: Deposit, as before. Others: Payment; until the database accepts it, Other (neutral: never mislabels a payment as a deposit or the final one). */
export function defaultPaymentType(i: PaymentChoiceInput): PaymentType {
  if (isRoofing(i.profileId)) return 'deposit'
  return i.extended !== false ? 'payment' : 'other'
}

/** Insurance only for roofing or the Insurance feature; Financing (a lender) is for every company. */
export function paymentPayerChoices(i: PaymentChoiceInput): PaymentPayer[] {
  if (isRoofing(i.profileId)) return ['homeowner', 'insurance', 'financing', 'other']
  const out: PaymentPayer[] = ['homeowner']
  if (i.extended !== false && i.profileId === 'home_builder') out.push('builder')
  if (i.insuranceOn) out.push('insurance')
  out.push('financing', 'other')
  return out
}

/** What the payments API hands the Add payment form: the company's lists, default and word set. */
export type PaymentOptions = { profileId: string; types: PaymentType[]; payers: PaymentPayer[]; defaultType: PaymentType }

export function paymentOptionsFor(i: PaymentChoiceInput): PaymentOptions {
  return { profileId: i.profileId || DEFAULT_INDUSTRY_PROFILE, types: paymentTypeChoices(i), payers: paymentPayerChoices(i), defaultType: defaultPaymentType(i) }
}

/** The word for a payment type: roofing keeps "Final Payment"; other companies read "Final payment". */
export function paymentTypeLabel(profileId: string | null | undefined, type: string): string {
  if (!isRoofing(profileId) && type === 'final') return 'Final payment'
  return PAYMENT_TYPE_LABELS[type as PaymentType] ?? type
}

/** The word for a payer: the stored value 'homeowner' reads "Customer" outside roofing. */
export function paymentPayerLabel(profileId: string | null | undefined, payer: string): string {
  if (!isRoofing(profileId) && payer === 'homeowner') return 'Customer'
  if (profileId === 'home_builder' && payer === 'financing') return 'Bank'
  return PAYMENT_PAYER_LABELS[payer as PaymentPayer] ?? payer
}

export const ALL_PAYMENT_TYPES: readonly PaymentType[] = ['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other', 'payment', 'draw']
export const ALL_PAYMENT_PAYERS: readonly PaymentPayer[] = ['homeowner', 'insurance', 'financing', 'other', 'builder']
