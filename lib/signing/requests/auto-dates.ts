/**
 * Automatic dates on a form (client-safe, pure). Only a field the STARTER marked (`auto` on the saved form's field, from the blanks
 * "[Transaction date]" / "[Cancel-by date]" in starter or AI wording) is automatic; an uploaded form's field that happens to be
 * labelled "Transaction date" is an ordinary date field. At send the flag becomes the signer's date field with a marker in its
 * stored value (`autoValueMarker`; the table has no column for it, and date values are only ever written by the server). It is
 * filled WHEN THEY SIGN (`submitSignature`), in the company's zone, from one day so both copies of a notice match: the signing
 * day, and the third business day after it (`cancelByYmd`, 16 CFR 429). The marker stays on the signed value so the stamped copy
 * still knows to print it bold >= 10 pt.
 */
import { cancelByYmd, longDayLabel } from '@/lib/door-sale-cancel'
import { SENDER_AUTO, type SenderAuto } from '@/lib/signing/requests/types'
import { ymdInZone } from '@/lib/timezone'

const AUTO_DATE_LABELS: Readonly<Record<string, SenderAuto>> = { 'transaction date': 'today', 'cancel-by date': 'cancelBy' }

/** Which automatic date a [blank] in starter / AI wording is, if any (wording only: never used on a stored field). */
export function autoDateOf(label: string | null | undefined): SenderAuto | null {
  return AUTO_DATE_LABELS[String(label ?? '').trim().toLowerCase()] ?? null
}

/** The printed value for a signing day (YYYY-MM-DD in the company zone): "Thursday, December 24, 2026". */
export function autoDateValue(auto: SenderAuto, signYmd: string): string {
  return longDayLabel(auto === 'cancelBy' ? cancelByYmd(signYmd) : signYmd)
}

/** The signer page's preview: the same value the server will save if they sign now (company zone, not the phone's). */
export function previewAutoDate(auto: SenderAuto, timeZone: string, now: Date = new Date()): string {
  return autoDateValue(auto, ymdInZone(now, timeZone))
}

/** Stored value of an automatic date field: "auto:<kind>|<printed text>" (text empty until signed). */
export function autoValueMarker(auto: SenderAuto, text = ''): string {
  return `auto:${auto}|${text}`
}

export function parseAutoValue(value: string | null | undefined): { auto: SenderAuto; text: string } | null {
  const m = /^auto:([A-Za-z]+)\|([\s\S]*)$/.exec(String(value ?? ''))
  if (!m || !SENDER_AUTO.includes(m[1] as SenderAuto)) return null
  return { auto: m[1] as SenderAuto, text: m[2] }
}
