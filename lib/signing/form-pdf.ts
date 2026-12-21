/**
 * Text form -> PDF with its signing fields placed (server only). Used by starter forms and by the AI connector's draft_saved_form,
 * through the ONE saved-form writer (`createSavedForm` in lib/signing/saved-forms.ts). The output is an ordinary saved form: a PDF
 * plus PlacedFields (fractions of the page, top-left origin), so sending and signing stay the one engine.
 *
 * Fields: every signer gets a signature, a printed-name and a date box at the end (kept together on one page); `initials` adds an
 * initials box at the foot of every page. Blanks in [brackets] become fields (see `fieldForBlank`).
 */
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'

import { safeText } from '@/lib/signing/requests/pdf'
import { DEFAULT_FIELD_SIZE, LIMITS, roleKeyFrom, type FieldKind, type PlacedField, type RoleDef } from '@/lib/signing/requests/types'
import { BLANK_RE, blankKind, type FormSection, type FormSigner } from '@/lib/signing/starter-forms'

export const FORM_LIMITS = { maxSections: 40, maxHeading: 120, maxBody: 6000, maxTotal: 40000, maxSigners: 4, maxBlanks: 40, maxBlankLabel: 60 } as const

const W = 612 // US Letter
const H = 792
const M = 54
const CONTENT_W = W - 2 * M
const FOOT = 48 // room kept at the bottom (initials box)
const INK = rgb(0.07, 0.07, 0.07)
const RULE = rgb(0.35, 0.35, 0.35)

export type FormBrand = { legalName: string; addressLine: string; phone: string; email: string }
export type FormDoc = { title: string; sections: FormSection[]; signers: FormSigner[]; notice?: boolean }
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
export function fieldForBlank(label: string, roles: readonly RoleDef[]): { kind: FieldKind; roleKey: string } {
  const primary = roles.find((r) => !r.company) ?? roles[0]
  const k = blankKind(label, roles)
  if (k.kind === 'name') return { kind: 'name', roleKey: roles[k.signerIndex].key }
  return { kind: k.kind, roleKey: primary.key }
}

/** Server-side clean of an edited form (from the screen or the AI): control characters out, sizes capped. Returns an error message or the clean doc. */
export function cleanFormDoc(input: { title?: unknown; sections?: unknown; signers?: unknown; notice?: boolean }): FormDoc | { error: string } {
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
  return { title, sections, signers, ...(input.notice ? { notice: true } : {}) }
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

/** Render a cleaned form. Deterministic (no clock): the same text gives the same bytes' content. */
export async function renderFormPdf(doc: FormDoc, brand: FormBrand): Promise<RenderedForm> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(doc.title)
  pdf.setProducer('Saved form')
  pdf.setCreationDate(new Date(0))
  pdf.setModificationDate(new Date(0))
  const fonts: Fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) }
  const notice = doc.notice === true
  // Door-sale notice: every word bold and >= 10 pt (NC G.S. 25A-40 asks bold, at least 10 point).
  const bodySize = notice ? 11 : 10.5
  const bodyFont = notice ? fonts.bold : fonts.regular
  const small = notice ? 10 : 9.5
  const labelFont = notice ? fonts.bold : fonts.regular
  const lead = bodySize * 1.45
  const roles = formRoles(doc.signers)
  const fields: PlacedField[] = []
  let page!: PDFPage
  let y = 0
  let fieldN = 0
  const pages: PDFPage[] = []
  const add = (kind: FieldKind, roleKey: string, x: number, top: number, w: number, h: number, label?: string, required = true) => {
    fields.push({ id: `f${++fieldN}`, roleKey, kind, page: pages.length - 1, x: x / W, y: top / H, w: w / W, h: h / H, required, ...(label ? { label: label.slice(0, 60) } : {}) })
  }
  const text = (s: string, x: number, size: number, font: PDFFont) => page.drawText(safeText(font, s), { x, y: H - y, size, font, color: INK })
  const newPage = () => {
    page = pdf.addPage([W, H])
    pages.push(page)
    y = M
  }
  const ensure = (need: number) => { if (y + need > H - FOOT) newPage() }

  const header = (copyLabel?: string) => {
    newPage()
    if (brand.legalName.trim()) { y += 14; text(brand.legalName, M, 14, fonts.bold) }
    const contact = [brand.addressLine, brand.phone, brand.email].map((s) => s.trim()).filter(Boolean)
    if (contact.length) { y += small * 1.5; text(contact.join('  \u00b7  '), M, small, labelFont) }
    y += 10
    page.drawLine({ start: { x: M, y: H - y }, end: { x: W - M, y: H - y }, thickness: 0.75, color: RULE })
    y += 26
    text(doc.title, M, 17, fonts.bold)
    if (copyLabel) { y += 18; text(copyLabel, M, 10.5, fonts.bold) }
    y += 14
  }

  const paragraph = (p: string) => {
    const bullet = /^[-\u2022]\s+/.test(p)
    const indent = bullet ? 14 : 0
    const toks = tokens(bullet ? p.replace(/^[-\u2022]\s+/, '') : p)
    const space = bodyFont.widthOfTextAtSize(' ', bodySize)
    let line: Array<{ tok: Tok; w: number }> = []
    let lineW = 0
    let firstLine = true
    const flush = () => {
      ensure(lead)
      y += lead
      if (bullet && firstLine) text('\u2022', M + 2, bodySize, bodyFont)
      let x = M + indent
      for (const { tok, w } of line) {
        if (tok.kind === 'word') text(tok.text, x, bodySize, bodyFont)
        else {
          page.drawLine({ start: { x, y: H - y - 2 }, end: { x: x + w, y: H - y - 2 }, thickness: 0.75, color: INK })
          const f = fieldForBlank(tok.label, roles)
          // One line tall, bottom just under the underline, so the box never covers the line above.
          const h = bodySize * 1.3
          add(f.kind, f.roleKey, x, y + 3 - h, w, h, f.kind === 'text' ? tok.label : undefined)
        }
        x += w + space
      }
      line = []
      lineW = 0
      firstLine = false
    }
    const maxW = CONTENT_W - indent
    for (const tok of toks) {
      let w = tok.kind === 'word' ? bodyFont.widthOfTextAtSize(safeText(bodyFont, tok.text), bodySize) : Math.min(maxW, Math.max(110, fonts.regular.widthOfTextAtSize(tok.label, bodySize) + 40))
      if (tok.kind === 'word' && w > maxW) w = maxW // one very long word: let it run to the margin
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
        y += 10 + 12
        text(s.heading, M, 12, fonts.bold)
        y += 2
      } else y += 6
      for (const p of s.body.split(/\n/)) {
        if (!p.trim()) { y += lead * 0.5; continue }
        paragraph(p.trim())
      }
    }
  }

  if (notice) {
    header('Copy 1 of 2: keep this copy')
    body()
    header('Copy 2 of 2: you may sign and send this copy to cancel')
    body()
  } else {
    header()
    body()
  }

  // Signature blocks, each kept on one page. The company signs last; its block is last too.
  const sigW = DEFAULT_FIELD_SIZE.signature.w * W * 1.25
  const sigH = DEFAULT_FIELD_SIZE.signature.h * H
  const boxH = DEFAULT_FIELD_SIZE.date.h * H
  const ordered = [...roles].sort((a, b) => Number(!!a.company) - Number(!!b.company))
  y += 16
  if (notice) {
    ensure(lead * 2)
    y += lead
    text('By signing below, I confirm I received two copies of this Notice of Cancellation.', M, bodySize, bodyFont)
    y += 6
  }
  for (const r of ordered) {
    const need = 18 + sigH + 16 + boxH + 22
    ensure(need)
    y += 16
    text(r.company ? `For ${brand.legalName.trim() || r.label}` : r.label, M, 11.5, fonts.bold)
    y += 4
    const top = y
    add('signature', r.key, M, top, sigW, sigH)
    const dateX = M + sigW + 24
    const dateW = DEFAULT_FIELD_SIZE.date.w * W * 1.2
    add('date', r.key, dateX, top + sigH - boxH, dateW, boxH)
    y = top + sigH
    page.drawLine({ start: { x: M, y: H - y }, end: { x: M + sigW, y: H - y }, thickness: 0.9, color: INK })
    page.drawLine({ start: { x: dateX, y: H - y }, end: { x: dateX + dateW, y: H - y }, thickness: 0.9, color: INK })
    y += small + 2
    text('Signature', M, small, labelFont)
    text('Date', dateX, small, labelFont)
    y += 8
    add('name', r.key, M, y, sigW, boxH)
    y += boxH
    page.drawLine({ start: { x: M, y: H - y }, end: { x: M + sigW, y: H - y }, thickness: 0.9, color: INK })
    y += small + 2
    text('Printed name', M, small, labelFont)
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
