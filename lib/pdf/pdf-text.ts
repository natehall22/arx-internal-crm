import type { jsPDF } from 'jspdf'

/**
 * jsPDF's built-in Helvetica is WinAnsi (Windows-1252) only: anything else prints as garbage (an arrow "→" came out as "!'"). THE one
 * sanitizer for the two pay documents (pay sheet, pay statement summary) — `sanitizeDocText(doc)` once per document makes every `text`,
 * `splitTextToSize` and `getTextWidth` call safe, so typed reasons and names can carry any character and never print as noise.
 */
const WIN_ANSI_EXTRA = new Set([0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178])
const REPLACEMENTS: Array<[RegExp, string]> = [
  [/[→⇒➜➡]/g, '->'],
  [/[←⇐]/g, '<-'],
  [/↔/g, '<->'],
  [/−/g, '-'],
  [/≥/g, '>='],
  [/≤/g, '<='],
  [/≠/g, '!='],
  [/≈/g, '~'],
  [/[‐‑‒―]/g, '-'],
  [/[ -   　]/g, ' '],
  [/[​-‍﻿]/g, ''],
]

/** Letters with no decomposition (a stroke, not an accent) that NFKD cannot fold. */
const LETTER_MAP: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', Ħ: 'H', ħ: 'h' }

/**
 * A character outside Windows-1252: a tab becomes a space, a mapped stroke letter its base letter, an accented letter (Nguyễn's ễ) its
 * base letter by NFKD with the combining marks stripped; anything still outside the set becomes '?'.
 */
function foldToAscii(ch: string): string {
  if (ch === '\t') return ' '
  if (LETTER_MAP[ch]) return LETTER_MAP[ch]
  const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  return base && base !== ch && /^[\x20-\x7e\xa0-\xff]+$/.test(base) ? base : '?'
}

export function pdfSafe(value: string): string {
  // NFC first so a letter + separate accent mark ("Jose" + U+0301) becomes one character (é) before the per-character check.
  let s = String(value ?? '').normalize('NFC')
  for (const [re, to] of REPLACEMENTS) s = s.replace(re, to)
  let out = ''
  for (const ch of s) {
    const c = ch.codePointAt(0) as number
    if (c >= 0x0300 && c <= 0x036f) continue // a leftover combining mark: drop it, never print '?'
    if (c === 0x0a || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(c)) out += ch
    else out += foldToAscii(ch)
  }
  return out
}

const clean = <T>(t: T): T => (typeof t === 'string' ? (pdfSafe(t) as unknown as T) : Array.isArray(t) ? (t.map((x) => (typeof x === 'string' ? pdfSafe(x) : x)) as unknown as T) : t)

/** Makes every text draw / wrap / measure on this document WinAnsi-safe. Call once, right after `new jsPDF`. */
export function sanitizeDocText(doc: jsPDF): jsPDF {
  const text = doc.text.bind(doc)
  const split = doc.splitTextToSize.bind(doc)
  const width = doc.getTextWidth.bind(doc)
  ;(doc as unknown as { text: unknown }).text = (t: unknown, ...rest: unknown[]) => (text as (...a: unknown[]) => unknown)(clean(t), ...rest)
  ;(doc as unknown as { splitTextToSize: unknown }).splitTextToSize = (t: unknown, ...rest: unknown[]) => (split as (...a: unknown[]) => unknown)(clean(t), ...rest)
  ;(doc as unknown as { getTextWidth: unknown }).getTextWidth = (t: string) => width(pdfSafe(t))
  return doc
}
