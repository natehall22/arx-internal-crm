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

export type PaymentChoiceInput = { profileId: string | null | undefined; insuranceOn: boolean }

const isRoofing = (id: string | null | undefined) => !id || id === DEFAULT_INDUSTRY_PROFILE

export function paymentTypeChoices(i: PaymentChoiceInput): PaymentType[] {
  if (isRoofing(i.profileId)) return ['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other']
  const out: PaymentType[] = ['deposit']
  if (i.insuranceOn) out.push('insurance_acv', 'insurance_supplement', 'deductible')
  out.push('payment')
  if (i.profileId === 'home_builder') out.push('draw')
  out.push('final', 'other')
  return out
}

export function defaultPaymentType(i: PaymentChoiceInput): PaymentType {
  return isRoofing(i.profileId) ? 'deposit' : 'payment'
}

export function paymentPayerChoices(i: PaymentChoiceInput): PaymentPayer[] {
  if (isRoofing(i.profileId)) return ['homeowner', 'insurance', 'financing', 'other']
  const out: PaymentPayer[] = ['homeowner']
  if (i.profileId === 'home_builder') out.push('builder')
  if (i.insuranceOn) out.push('insurance', 'financing')
  out.push('other')
  return out
}

/** The word for a payment type: roofing keeps "Final Payment"; other companies read "Final payment". */
export function paymentTypeLabel(profileId: string | null | undefined, type: string): string {
  if (!isRoofing(profileId) && type === 'final') return 'Final payment'
  return PAYMENT_TYPE_LABELS[type as PaymentType] ?? type
}

/** The word for a payer: the stored value 'homeowner' reads "Customer" outside roofing. */
export function paymentPayerLabel(profileId: string | null | undefined, payer: string): string {
  if (!isRoofing(profileId) && payer === 'homeowner') return 'Customer'
  return PAYMENT_PAYER_LABELS[payer as PaymentPayer] ?? payer
}

export const ALL_PAYMENT_TYPES: readonly PaymentType[] = ['deposit', 'insurance_acv', 'insurance_supplement', 'deductible', 'final', 'other', 'payment', 'draw']
export const ALL_PAYMENT_PAYERS: readonly PaymentPayer[] = ['homeowner', 'insurance', 'financing', 'other', 'builder']
