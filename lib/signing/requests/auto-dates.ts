/**
 * Automatic dates on a form (client-safe, pure). A blank labelled "Transaction date" or "Cancel-by date" is never typed by anyone:
 * it becomes a date field of the signer and is filled WHEN THEY SIGN (`submitSignature`), in the company's zone, from one day so
 * both copies of a notice match: the signing day, and the third business day after it (`cancelByYmd`, 16 CFR 429).
 */
import { cancelByYmd, longDayLabel } from '@/lib/door-sale-cancel'
import type { SenderAuto } from '@/lib/signing/requests/types'

const AUTO_DATE_LABELS: Readonly<Record<string, SenderAuto>> = { 'transaction date': 'today', 'cancel-by date': 'cancelBy' }

/** Which automatic date a field or blank label is, if any. */
export function autoDateOf(label: string | null | undefined): SenderAuto | null {
  return AUTO_DATE_LABELS[String(label ?? '').trim().toLowerCase()] ?? null
}

/** The printed value for a signing day (YYYY-MM-DD in the company zone): "Thursday, December 24, 2026". */
export function autoDateValue(auto: SenderAuto, signYmd: string): string {
  return longDayLabel(auto === 'cancelBy' ? cancelByYmd(signYmd) : signYmd)
}
