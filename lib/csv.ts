/** CSV reading shared by every importer (referral partners, Move from Jobber). Client-safe. */

/** Minimal RFC-4180 CSV reader: quoted fields, escaped quotes, commas/newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^﻿/, '')

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  row.push(field)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

/**
 * Rows → CSV text that `parseCsv` reads back to the same rows (RFC-4180 quoting only, values unchanged). For a round trip
 * inside the app (Move from Jobber scrubs card numbers in the browser, then uploads), not for files people open in Excel
 * (those need formula guarding — `excelCsvCell` below).
 */
export function writeCsv(rows: string[][]): string {
  return rows.map((r) => r.map((v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n'
}

/**
 * One cell of a CSV people open in Excel / Sheets. A leading = + - @ (or tab / CR) would run as a formula, so it gets an
 * apostrophe; phone numbers ("+1 704…") and plain numbers ("-1.5") are left alone — they can't run as formulas and the
 * apostrophe would show. Then RFC-4180 quoting.
 */
export function excelCsvCell(value: string | number | null | undefined): string {
  const v = value == null ? '' : String(value)
  const phoneLike = /^(\+\d|\(|\d)[\d\s().-]*$/.test(v) && v.replace(/\D/g, '').length >= 7
  const plainNumber = /^-?\d+(\.\d+)?$/.test(v)
  const safe = !phoneLike && !plainNumber && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/**
 * Bytes of a CSV → text. UTF-8 first (Jobber's own exports, with or without a BOM); a file Excel re-saved on Windows is
 * Windows-1252 (é, ’, – as single bytes, invalid as UTF-8) and is decoded as that instead of turning into "�".
 */
export function decodeCsvBytes(bytes: ArrayBuffer | Uint8Array): { text: string; encoding: 'utf-8' | 'windows-1252' } {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(view).replace(/^﻿/, ''), encoding: 'utf-8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(view), encoding: 'windows-1252' }
  }
}
