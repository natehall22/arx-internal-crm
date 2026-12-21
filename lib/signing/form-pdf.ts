/**
 * Text form -> PDF with its signing fields placed (server only). Used by starter forms and by the AI connector's draft_saved_form,
 * through the ONE saved-form writer (`createSavedForm` in lib/signing/saved-forms.ts). The output is an ordinary saved form: a PDF
 * plus PlacedFields (fractions of the page, top-left origin), so sending and signing stay the one engine.
 *
 * Fields: every signer gets a signature, a printed-name and a date box at the end (kept together on one page); `initials` adds an
 * initials box at the foot of every page. Blanks in [brackets] become fields (see `fieldForBlank`): a sender blank becomes a
 * `sender: true` text field the sending side fills before it goes out (lib/signing/requests/prefill.ts). Long words, titles and
 * headings wrap; a paragraph written **like this** prints bold.
 */
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'

import { safeText } from '@/lib/signing/requests/pdf'
import { autoDateOf } from '@/lib/signing/requests/auto-dates'
import { DEFAULT_FIELD_SIZE, LIMITS, roleKeyFrom, type FieldKind, type PlacedField, type RoleDef, type SenderAuto } from '@/lib/signing/requests/types'
import { BLANK_RE, allBlanks, blankKind, type FormSection, type FormSigner } from '@/lib/signing/starter-forms'

export const FORM_LIMITS = { maxSections: 40, maxHeading: 120, maxBody: 6000, maxTotal: 40000, maxSigners: 4, maxBlanks: 40, maxBlankLabel: 60 } as const

const W = 612 // US Letter
const H = 792
const M = 54
const CONTENT_W = W - 2 * M
const FOOT = 48 // room kept at the bottom (initials box)
const INK = rgb(0.07, 0.07, 0.07)
const RULE = rgb(0.35, 0.35, 0.35)

export type FormBrand = { legalName: string; addressLine: string; phone: string; email: string }
/** `senderBlanks` = blank labels the sender's side fills before sending (see `blankKind`). */
export type FormDoc = { title: string; sections: FormSection[]; signers: FormSigner[]; notice?: boolean; senderBlanks?: string[] }
export type RenderedForm = { bytes: Uint8Array; roles: RoleDef[]; fields: PlacedField[]; pageCount: number }

/** Roles in the engine's shape. The company's own role (company: true) signs last; the first other signer fills the blanks. */
export function formRoles(signers: readonly FormSigner[]): RoleDef[] {
  const taken = new Set<string>()
  return signers.map((s, i) => {
    const key = roleKeyFrom(s.label, taken)
    taken.add(key)
    return { key, label: s.label.trim().slice(0, 40), order: i, ...(s.company ? { company: true } : {}) }
  })
}

/** Which field a [blank] becomes (rule: `blankKind`). Blanks the signer types go to the first non-company signer. */
export function fieldForBlank(label: string, roles: readonly RoleDef[], sender: ReadonlySet<string> = new Set()): { kind: FieldKind; roleKey: string; sender?: true; auto?: SenderAuto } {
  const primary = roles.find((r) => !r.company) ?? roles[0]
  const k = blankKind(label, roles, sender)
  if (k.kind === 'name') return { kind: 'name', roleKey: roles[k.signerIndex].key }
  if (k.kind === 'sender') return { kind: 'text', roleKey: primary.key, sender: true, ...(k.auto ? { auto: k.auto } : {}) }
  return { kind: k.kind, roleKey: primary.key }
}

/** Server-side clean of an edited form (from the screen or the AI): control characters out, sizes capped. Returns an error message or the clean doc. */
export function cleanFormDoc(input: { title?: unknown; sections?: unknown; signers?: unknown; notice?: boolean; senderBlanks?: unknown }): FormDoc | { error: string } {
  // eslint-disable-next-line no-control-regex
  const line = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
  // eslint-disable-next-line no-control-regex
  const para = (v: unknown, max: number) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim()
    .slice(0, max)
  const title = line(input.title, LIMITS.maxTitle)
  if (!title) return { error: 'Give the form a name' }
  if (!Array.isArray(input.sections) || input.sections.length === 0) return { error: 'Add at least one section of wording' }
  if (input.sections.length > FORM_LIMITS.maxSections) return { error: `At most ${FORM_LIMITS.maxSections} sections` }
  const sections: FormSection[] = []
  let total = 0
  for (const raw of input.sections as unknown[]) {
    const s = (raw ?? {}) as Record<string, unknown>
    const heading = line(s.heading, FORM_LIMITS.maxHeading)
    const body = para(s.body, FORM_LIMITS.maxBody)
    if (!heading && !body) continue
    total += heading.length + body.length
    sections.push({ heading, body })
  }
  if (sections.length === 0) return { error: 'Add at least one section of wording' }
  if (total > FORM_LIMITS.maxTotal) return { error: 'That form is too long' }
  if (!Array.isArray(input.signers) || input.signers.length === 0) return { error: 'Add who signs' }
  if (input.signers.length > FORM_LIMITS.maxSigners) return { error: `At most ${FORM_LIMITS.maxSigners} signers` }
  const signers: FormSigner[] = []
  for (const raw of input.signers as unknown[]) {
    const s = (raw ?? {}) as Record<string, unknown>
    const label = line(s.label, 40)
    if (!label) return { error: 'A signer is missing a name' }
    signers.push({ label, ...(s.company === true ? { company: true } : {}), ...(s.initials === true ? { initials: true } : {}) })
  }
  if (signers.every((s) => s.company)) return { error: 'Someone other than the company must sign' }
  if (signers.filter((s) => s.company).length > 1) return { error: 'Only one company signer' }
  const blanks = sections.reduce((n, s) => n + (s.body.match(BLANK_RE)?.length ?? 0), 0) * (input.notice ? 2 : 1)
  if (blanks > FORM_LIMITS.maxBlanks) return { error: `At most ${FORM_LIMITS.maxBlanks} [blanks]` }
  // Sender blanks: only labels that are really blanks in this wording (and never a signer's name / [Date] / an automatic one).
  const present = allBlanks(sections.map((s) => s.body).join('\n')).filter((l) => blankKind(l, signers).kind === 'text')
  const asked = Array.isArray(input.senderBlanks) ? input.senderBlanks.map((v) => line(v, FORM_LIMITS.maxBlankLabel)) : []
  const senderBlanks = present.filter((l) => asked.includes(l))
  return { title, sections, signers, ...(input.notice ? { notice: true } : {}), ...(senderBlanks.length ? { senderBlanks } : {}) }
}

type Fonts = { regular: PDFFont; bold: PDFFont }
type Tok = { kind: 'word'; text: string } | { kind: 'blank'; label: string }

function tokens(paragraph: string): Tok[] {
  const out: Tok[] = []
  let last = 0
  for (const m of Array.from(paragraph.matchAll(BLANK_RE))) {
    const i = m.index ?? 0
    for (const w of paragraph.slice(last, i).split(/\s+/).filter(Boolean)) out.push({ kind: 'word', text: w })
    out.push({ kind: 'blank', label: m[1].trim() })
    last = i + m[0].length
  }
  for (const w of paragraph.slice(last).split(/\s+/).filter(Boolean)) out.push({ kind: 'word', text: w })
  return out
}

/** A word wider than the line, cut into pieces that fit (never past the margin). */
export function breakWord(word: string, font: PDFFont, size: number, maxW: number): string[] {
  if (font.widthOfTextAtSize(word, size) <= maxW) return [word]
  const out: string[] = []
  let cur = ''
  for (const ch of Array.from(word)) {
    if (cur && font.widthOfTextAtSize(cur + ch, size) > maxW) { out.push(cur); cur = '' }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/** Plain text wrapped to a width (titles, headings, the letterhead): long words are broken, nothing runs past the margin. */
export function wrapText(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean).flatMap((w) => breakWord(w, font, size, maxW))
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (cur && font.widthOfTextAtSize(next, size) > maxW) { lines.push(cur); cur = w } else cur = next
  }
  if (cur) lines.push(cur)
  return lines
}

/** Render a cleaned form. Deterministic (no clock): the same text gives the same bytes' content. */
export async function renderFormPdf(doc: FormDoc, brand: FormBrand): Promise<RenderedForm> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(doc.title)
  pdf.setProducer('Saved form')
  pdf.setCreationDate(new Date(0))
  pdf.setModificationDate(new Date(0))
  const fonts: Fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) }
  const notice = doc.notice === true
  // Door-sale notice: every word bold and >= 10 pt (16 CFR 429.1(a): bold face, at least 10 point).
  const bodySize = notice ? 11 : 10.5
  const bodyFont = notice ? fonts.bold : fonts.regular
  const small = notice ? 10 : 9.5
  const labelFont = notice ? fonts.bold : fonts.regular
  const lead = bodySize * 1.45
  const roles = formRoles(doc.signers)
  const sender = new Set(doc.senderBlanks ?? [])
  const fields: PlacedField[] = []
  let page!: PDFPage
  let y = 0
  let fieldN = 0
  const pages: PDFPage[] = []
  const add = (f: { kind: FieldKind; roleKey: string; sender?: true; auto?: SenderAuto }, x: number, top: number, w: number, h: number, label?: string, required = true) => {
    fields.push({ id: `f${++fieldN}`, roleKey: f.roleKey, kind: f.kind, page: pages.length - 1, x: x / W, y: top / H, w: w / W, h: h / H, required, ...(label ? { label: label.slice(0, 60) } : {}), ...(f.sender ? { sender: true as const } : {}), ...(f.auto ? { auto: f.auto } : {}) })
  }
  const text = (s: string, x: number, size: number, font: PDFFont) => page.drawText(safeText(font, s), { x, y: H - y, size, font, color: INK })
  const newPage = () => {
    page = pdf.addPage([W, H])
    pages.push(page)
    y = M
  }
  const ensure = (need: number) => { if (y + need > H - FOOT) newPage() }
  /** Wrapped lines at the margin; `gap` = space before each line (line height). */
  const lines = (s: string, size: number, font: PDFFont, gap: number) => {
    for (const l of wrapText(safeText(font, s), font, size, CONTENT_W)) {
      ensure(gap)
      y += gap
      text(l, M, size, font)
    }
  }

  const header = (copyLabel?: string) => {
    newPage()
    if (brand.legalName.trim()) lines(brand.legalName, 14, fonts.bold, 16)
    const contact = [brand.addressLine, brand.phone, brand.email].map((s) => s.trim()).filter(Boolean)
    if (contact.length) lines(contact.join('  \u00b7  '), small, labelFont, small * 1.5)
    y += 10
    page.drawLine({ start: { x: M, y: H - y }, end: { x: W - M, y: H - y }, thickness: 0.75, color: RULE })
    y += 6
    lines(doc.title, 17, fonts.bold, 21)
    if (copyLabel) lines(copyLabel, 10.5, fonts.bold, 16)
    y += 14
  }

  const paragraph = (raw: string) => {
    const strong = /^\*\*[\s\S]+\*\*$/.test(raw)
    const p = strong ? raw.slice(2, -2).trim() : raw
    const font = strong ? fonts.bold : bodyFont
    const bullet = /^[-\u2022]\s+/.test(p)
    const indent = bullet ? 14 : 0
    const maxW = CONTENT_W - indent
    const toks = tokens(bullet ? p.replace(/^[-\u2022]\s+/, '') : p).flatMap((t): Tok[] => (t.kind === 'word' ? breakWord(safeText(font, t.text), font, bodySize, maxW).map((w) => ({ kind: 'word', text: w })) : [t]))
    const space = font.widthOfTextAtSize(' ', bodySize)
    let line: Array<{ tok: Tok; w: number }> = []
    let lineW = 0
    let firstLine = true
    const flush = () => {
      ensure(lead)
      y += lead
      if (bullet && firstLine) text('\u2022', M + 2, bodySize, font)
      let x = M + indent
      for (const { tok, w } of line) {
        if (tok.kind === 'word') text(tok.text, x, bodySize, font)
        else {
          page.drawLine({ start: { x, y: H - y - 2 }, end: { x: x + w, y: H - y - 2 }, thickness: 0.75, color: INK })
          const f = fieldForBlank(tok.label, roles, sender)
          // One line tall, bottom just under the underline, so the box never covers the line above.
          const h = bodySize * 1.3
          add(f, x, y + 3 - h, w, h, f.kind === 'text' ? tok.label : undefined)
        }
        x += w + space
      }
      line = []
      lineW = 0
      firstLine = false
    }
    // A blank alone on its line (a description) gets the whole line; others are sized to their label, at least 140 pt.
    const alone = toks.length === 1 && toks[0].kind === 'blank'
    for (const tok of toks) {
      // An automatic date prints as "Wednesday, September 30, 2026" in bold >= 10 pt: room for that.
      const minW = tok.kind === 'blank' && autoDateOf(tok.label) ? 210 : 140
      const w = tok.kind === 'word' ? font.widthOfTextAtSize(tok.text, bodySize) : alone ? maxW : Math.min(maxW, Math.max(minW, fonts.regular.widthOfTextAtSize(tok.label, bodySize) + 40))
      if (line.length && lineW + space + w > maxW) flush()
      lineW += (line.length ? space : 0) + w
      line.push({ tok, w })
    }
    if (line.length) flush()
  }

  const body = () => {
    for (const s of doc.sections) {
      if (s.heading) {
        ensure(lead * 3)
        y += 10
        lines(s.heading, 12, fonts.bold, 14)
        y += 2
      } else y += 6
      for (const p of s.body.split(/\n/)) {
        if (!p.trim()) { y += lead * 0.5; continue }
        paragraph(p.trim())
      }
    }
  }

  // Signature blocks, each kept on one page. The company signs last; its block is last too.
  const signatures = (intro?: string) => {
    const sigW = DEFAULT_FIELD_SIZE.signature.w * W * 1.25
    const sigH = DEFAULT_FIELD_SIZE.signature.h * H
    const boxH = DEFAULT_FIELD_SIZE.date.h * H
    const ordered = [...roles].sort((a, b) => Number(!!a.company) - Number(!!b.company))
    y += 16
    if (intro) {
      // The intro (the notice's receipt line) stays on the same page as the first signature block.
      const introLines = wrapText(safeText(bodyFont, intro), bodyFont, bodySize, CONTENT_W)
      ensure(introLines.length * lead + 18 + sigH + 16 + boxH + 22 + 20)
      for (const l of introLines) { y += lead; text(l, M, bodySize, bodyFont) }
      y += 4
    }
    for (let n = 0; n < ordered.length; n++) {
      const r = ordered[n]
      if (n > 0) y += 14 // room between one signer's "Printed name" and the next signer's heading
      const heading = wrapText(safeText(fonts.bold, r.company ? `For ${brand.legalName.trim() || r.label}` : r.label), fonts.bold, 11.5, CONTENT_W)
      const need = heading.length * 14 + 4 + sigH + 16 + boxH + 22
      ensure(need)
      for (const l of heading) { y += 14; text(l, M, 11.5, fonts.bold) }
      y += 4
      const top = y
      add({ kind: 'signature', roleKey: r.key }, M, top, sigW, sigH)
      const dateX = M + sigW + 24
      const dateW = DEFAULT_FIELD_SIZE.date.w * W * 1.2
      add({ kind: 'date', roleKey: r.key }, dateX, top + sigH - boxH, dateW, boxH)
      y = top + sigH
      page.drawLine({ start: { x: M, y: H - y }, end: { x: M + sigW, y: H - y }, thickness: 0.9, color: INK })
      page.drawLine({ start: { x: dateX, y: H - y }, end: { x: dateX + dateW, y: H - y }, thickness: 0.9, color: INK })
      y += small + 2
      text('Signature', M, small, labelFont)
      text('Date', dateX, small, labelFont)
      y += 8
      add({ kind: 'name', roleKey: r.key }, M, y, sigW, boxH)
      y += boxH
      page.drawLine({ start: { x: M, y: H - y }, end: { x: M + sigW, y: H - y }, thickness: 0.9, color: INK })
      y += small + 2
      text('Printed name', M, small, labelFont)
    }
  }

  if (notice) {
    // Copy 1, then the buyer's receipt signature (on copy 1, never next to copy 2's "I HEREBY CANCEL" lines), then copy 2 on
    // its own page with no signing fields of ours: the buyer fills copy 2 by hand only to cancel.
    header('Copy 1 of 2: keep this copy')
    body()
    signatures('RECEIPT: By signing below, I confirm I received two copies of this Notice of Cancellation.')
    header('Copy 2 of 2: you may sign and send this copy to cancel')
    body()
  } else {
    header()
    body()
    signatures()
  }

  // Initials at the foot of every page, for each signer who initials.
  const initialers = roles.filter((r, i) => doc.signers[i]?.initials)
  const iw = DEFAULT_FIELD_SIZE.initials.w * W
  const ih = 26
  pages.forEach((pg, pi) => {
    initialers.forEach((r, k) => {
      const x = W - M - (k + 1) * (iw + 12) + 12
      const top = H - FOOT + 10
      pg.drawLine({ start: { x, y: H - top - ih }, end: { x: x + iw, y: H - top - ih }, thickness: 0.75, color: INK })
      pg.drawText(safeText(fonts.regular, `${r.label} initials`.slice(0, 28)), { x, y: H - top - ih - 9, size: 7.5, font: fonts.regular, color: INK })
      fields.push({ id: `f${++fieldN}`, roleKey: r.key, kind: 'initials', page: pi, x: x / W, y: top / H, w: iw / W, h: ih / H, required: true })
    })
  })

  const bytes = await pdf.save({ useObjectStreams: false })
  return { bytes, roles, fields, pageCount: pages.length }
}
