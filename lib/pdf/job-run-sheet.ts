/**
 * "Job Run Sheet" PDF — printed or emailed to whoever is running the job.
 *
 * One page when it fits; never cuts content. A job that fits renders as a single page exactly as
 * before. A job with more crew notes or scope than one page holds (structural damage, rafters to
 * sister, long ops notes) flows onto further pages instead: nothing the crew needs is dropped
 * because of paper size. Page 2+ carry a small "continued" header; every page of a multi-page
 * sheet is numbered; the photo checklist, sign-off and field-notes lines sit on the LAST page.
 */
import { jsPDF } from 'jspdf'

import type { JobRunSheetData } from '@/lib/job-run-sheet'

import { ACCENT, ACCENT_TINT, CONTENT_W, Column, INK, MARGIN, MUTED, PAGE_H, PAGE_W, RULE, setDraw, setFill, setText, wrap } from '@/lib/pdf/sheet-kit'


const PHOTO_CHECKLIST = [
  'Before / all elevations',
  'Decking after tear-off',
  'Underlayment + I&W',
  'Flashings + pipe boots',
  'Ridge / hip cap',
  'After / all elevations',
  'Yard + gutters cleaned',
  'Magnet sweep done',
]

function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function formatPhone(phone: string | null): string | null {
  if (!phone) return null
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
  if (digits.length === 11 && digits.startsWith('1')) {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
  }
  return phone
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return 'NOT SCHEDULED'
  // Date-only column: noon anchor keeps it on the intended calendar day regardless of TZ.
  const d = new Date(`${dateStr}T12:00:00`)
  if (Number.isNaN(d.getTime())) return 'NOT SCHEDULED'
  return d
    .toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'America/New_York',
    })
    .toUpperCase()
}

function formatTime(time: string | null): string | null {
  if (!time) return null
  const [hStr, mStr] = time.split(':')
  const h = Number(hStr)
  if (!Number.isFinite(h)) return null
  const suffix = h >= 12 ? 'PM' : 'AM'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12}:${mStr ?? '00'} ${suffix}`
}


function drawHeader(doc: jsPDF, data: JobRunSheetData): number {
  const barH = 66
  setFill(doc, ACCENT)
  doc.rect(0, 0, PAGE_W, barH, 'F')

  setText(doc, [255, 255, 255])
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(19)
  doc.text('JOB RUN SHEET', MARGIN, 27)

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  const subtitle = [data.orgName, `Job ${data.jobNumber}`, titleCase(data.jobType)].join('  ·  ')
  doc.text(subtitle, MARGIN, 41)

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  const addressLines = wrap(doc, data.address, CONTENT_W * 0.6, 1)
  doc.text(addressLines[0], MARGIN, 56)

  // Right rail: the date is the single most-scanned thing on the sheet.
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text(formatDate(data.scheduledDate), PAGE_W - MARGIN, 30, { align: 'right' })

  const timeBits = [formatTime(data.scheduledTimeStart) ?? 'Start TBD']
  if (data.estimatedDurationHours != null) timeBits.push(`~${data.estimatedDurationHours} hr`)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.text(timeBits.join('  ·  '), PAGE_W - MARGIN, 45, { align: 'right' })

  doc.setFontSize(8.5)
  doc.text(`Status: ${titleCase(data.status)}`, PAGE_W - MARGIN, 57, { align: 'right' })

  return barH
}

function drawContactCards(doc: jsPDF, data: JobRunSheetData, top: number): number {
  const cards = [data.homeowner, data.runningJob, data.soldBy].filter(
    (c): c is NonNullable<typeof c> => c != null
  )
  const gutter = 10
  const cardW = (CONTENT_W - gutter * (cards.length - 1)) / cards.length
  const cardH = 50

  cards.forEach((card, i) => {
    const x = MARGIN + i * (cardW + gutter)
    setFill(doc, [248, 247, 244])
    setDraw(doc, RULE)
    doc.setLineWidth(0.6)
    doc.roundedRect(x, top, cardW, cardH, 3, 3, 'FD')

    setText(doc, MUTED)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.text(card.label.toUpperCase(), x + 8, top + 13)

    setText(doc, INK)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.text(wrap(doc, card.name, cardW - 16, 1)[0], x + 8, top + 28)

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    const phone = formatPhone(card.phone)
    if (phone) {
      doc.text(phone, x + 8, top + 42)
    } else {
      setText(doc, MUTED)
      doc.setFontSize(9)
      doc.text('No phone on file', x + 8, top + 42)
    }
  })

  return top + cardH
}

/**
 * The strip is a single line. The schedule note is 100% ops-authored (nothing computes it), so it
 * is only placed here when it genuinely fits — otherwise the caller promotes it into the
 * heads-up box rather than letting an ops instruction get clipped to an ellipsis.
 */
function drawFactStrip(
  doc: jsPDF,
  data: JobRunSheetData,
  top: number
): { bottom: number; scheduleNoteShown: boolean } {
  const facts: string[] = []
  facts.push(
    data.permitRequired
      ? `Permit: ${data.permitNumber ? `#${data.permitNumber}` : 'REQUIRED — confirm before start'}`
      : 'Permit: not required'
  )
  if (data.proposalNumber) facts.push(`Proposal ${data.proposalNumber}`)

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)

  const scheduleNote = data.fields.schedule_note.value?.replace(/\s*\n\s*/g, ' ') ?? null
  let scheduleNoteShown = false
  if (scheduleNote) {
    const candidate = [...facts, scheduleNote].join('     ·     ')
    if ((doc.splitTextToSize(candidate, CONTENT_W - 16) as string[]).length === 1) {
      facts.push(scheduleNote)
      scheduleNoteShown = true
    }
  }

  const h = 18
  setFill(doc, ACCENT_TINT)
  doc.rect(MARGIN, top, CONTENT_W, h, 'F')
  setText(doc, INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  doc.text(wrap(doc, facts.join('     ·     '), CONTENT_W - 16, 1)[0], MARGIN + 8, top + 12)

  return { bottom: top + h, scheduleNoteShown }
}

/** Draws the heads-up box into the one-page layout; `complete` is false when any note did not fit whole. */
function drawHeadsUp(
  doc: jsPDF,
  data: JobRunSheetData,
  top: number,
  bottom: number
): { bottom: number; complete: boolean } {
  if (data.headsUp.length === 0) return { bottom: top, complete: true }
  if (bottom - top < 40) return { bottom: top, complete: false }

  const padX = 10
  const innerW = CONTENT_W - padX * 2 - 4
  const boxTop = top

  // Measure first so the box is drawn behind text at exactly the right height.
  doc.setFontSize(8.5)
  const blocks: { label: string | null; lines: string[] }[] = []
  let complete = true
  let contentH = 18 // heading
  for (const item of data.headsUp) {
    doc.setFont('helvetica', 'normal')
    const available = bottom - boxTop - contentH - 12
    const maxLines = Math.max(0, Math.floor(available / 11) - 1)
    const all = doc.splitTextToSize(item.body, innerW) as string[]
    if (maxLines <= 0 || all.length > maxLines) {
      complete = false
      if (maxLines <= 0) break
    }
    const lines = wrap(doc, item.body, innerW, maxLines)
    if (lines.length === 0) continue
    blocks.push({ label: item.label, lines })
    contentH += (item.label ? 11 : 0) + lines.length * 11 + 4
  }
  if (blocks.length === 0) return { bottom: top, complete: false }

  const boxH = Math.min(contentH + 8, bottom - boxTop)
  setFill(doc, ACCENT_TINT)
  setDraw(doc, ACCENT)
  doc.setLineWidth(1.4)
  doc.roundedRect(MARGIN, boxTop, CONTENT_W, boxH, 4, 4, 'FD')

  let y = boxTop + 15
  setText(doc, ACCENT)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.text('READ BEFORE YOU START', MARGIN + padX, y)
  y += 14

  for (const block of blocks) {
    if (block.label) {
      setText(doc, ACCENT)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(7.5)
      doc.text(block.label.toUpperCase(), MARGIN + padX, y)
      y += 11
    }

    setText(doc, INK)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    for (const line of block.lines) {
      doc.text(line, MARGIN + padX, y)
      y += 11
    }
    y += 4
  }

  return { bottom: boxTop + boxH, complete }
}

/** Fills leftover space with ruled lines so the crew can write on site instead of staring at air. */
function drawFieldNotes(doc: jsPDF, top: number, bottom: number): void {
  const height = bottom - top
  if (height < 56) return

  setText(doc, MUTED)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text('NOTES FROM THE FIELD (changes, extras, damage found)', MARGIN, top + 9)

  setDraw(doc, RULE)
  doc.setLineWidth(0.5)
  const lineGap = 18
  let y = top + 26
  while (y <= bottom - 4) {
    doc.line(MARGIN, y, PAGE_W - MARGIN, y)
    y += lineGap
  }
}

function drawFooter(doc: jsPDF, data: JobRunSheetData, top: number): void {
  setDraw(doc, RULE)
  doc.setLineWidth(0.6)
  doc.line(MARGIN, top, PAGE_W - MARGIN, top)

  let y = top + 14
  setText(doc, ACCENT)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text('PHOTO CHECKLIST — REQUIRED BEFORE JOB IS PAID', MARGIN, y)
  y += 12

  const cols = 4
  const colW = CONTENT_W / cols
  setText(doc, INK)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  PHOTO_CHECKLIST.forEach((item, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    const x = MARGIN + col * colW
    const itemY = y + row * 14
    setDraw(doc, INK)
    doc.setLineWidth(0.7)
    doc.rect(x, itemY - 7, 8, 8)
    doc.text(item, x + 12, itemY)
  })
  y += Math.ceil(PHOTO_CHECKLIST.length / cols) * 14 + 8

  setDraw(doc, INK)
  doc.setLineWidth(0.7)
  setText(doc, MUTED)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)

  doc.text('Crew lead', MARGIN, y + 9)
  doc.line(MARGIN + 48, y + 10, MARGIN + 230, y + 10)
  doc.text('Date', MARGIN + 250, y + 9)
  doc.line(MARGIN + 275, y + 10, MARGIN + 380, y + 10)
  doc.text('Squares installed', MARGIN + 396, y + 9)
  doc.line(MARGIN + 470, y + 10, PAGE_W - MARGIN, y + 10)

  setText(doc, MUTED)
  doc.setFontSize(7)
  const stamp = new Date(data.generatedAt).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
  })
  // Flagging ops edits keeps a printed copy honest about whether it is raw CRM data.
  const editedTag = data.anyEdits ? ' · Edited by ops' : ''
  doc.text(
    `${data.orgName}${data.orgPhone ? ` · ${formatPhone(data.orgPhone)}` : ''} · Job ${data.jobNumber} · Generated ${stamp} ET${editedTag} · Questions? Call the office before you improvise.`,
    PAGE_W / 2,
    PAGE_H - 18,
    { align: 'center' }
  )
}

/** Schedule note too long for the strip leads the heads-up list instead of being clipped. */
function headsUpWithSchedule(data: JobRunSheetData, scheduleNoteShown: boolean): JobRunSheetData['headsUp'] {
  const scheduleNote = data.fields.schedule_note.value
  return scheduleNote && !scheduleNoteShown ? [{ label: 'Schedule', body: scheduleNote }, ...data.headsUp] : data.headsUp
}

/** Today's single-page layout. `fits` is false when anything had to be cut — the caller then re-flows. */
function renderOnePage(data: JobRunSheetData): { doc: jsPDF; fits: boolean } {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })

  let y = drawHeader(doc, data)
  y = drawContactCards(doc, data, y + 12)
  const strip = drawFactStrip(doc, data, y + 12)
  y = strip.bottom

  const headsUp = headsUpWithSchedule(data, strip.scheduleNoteShown)
  const sheet: JobRunSheetData = { ...data, headsUp }

  // Fixed budgets: body columns, then heads-up, then footer.
  const footerTop = PAGE_H - 118
  const bodyTop = y + 14
  const headsUpH = headsUp.length > 0 ? 150 : 0
  const bodyBottom = footerTop - 12 - headsUpH

  const gutter = 18
  const leftW = CONTENT_W * 0.56
  const rightW = CONTENT_W - leftW - gutter

  const f = data.fields
  const left = new Column(doc, MARGIN, leftW, bodyTop, bodyBottom)
  left.section(f.scope_of_work.label, f.scope_of_work.value)
  left.section(f.materials_and_products.label, f.materials_and_products.value)
  left.section(f.tear_off_and_decking.label, f.tear_off_and_decking.value)
  left.section(f.accessories.label, f.accessories.value)

  const right = new Column(doc, MARGIN + leftW + gutter, rightW, bodyTop, bodyBottom)
  let measurementsDrawn = true
  if (data.measurements.length > 0) {
    if (right.heading('Measurements')) right.labelValueRows(data.measurements)
    else measurementsDrawn = false
  }
  right.section(f.add_ons_sold.label, f.add_ons_sold.value, { size: 8.5 })

  // Heads-up sits directly under whichever column ran longest, not at a fixed offset —
  // otherwise a short job leaves a canyon of white space in the middle of the sheet.
  const bodyEnd = Math.max(left.cursor, right.cursor) + 4
  const heads = headsUpH > 0 ? drawHeadsUp(doc, sheet, bodyEnd + 14, footerTop - 12) : { bottom: bodyEnd, complete: true }

  drawFieldNotes(doc, heads.bottom + 14, footerTop - 12)
  drawFooter(doc, data, footerTop)

  const fits = !left.truncated && !right.truncated && measurementsDrawn && heads.complete
  return { doc, fits }
}

/** Lowest y any body text may reach on a page. */
const PAGE_FLOOR = PAGE_H - 30
/** Where content starts on a continuation page, under its small header. */
const CONT_TOP = 48

const HEADS_PAD_X = 10
const FOOTER_TOP = PAGE_H - 118

/** Cursor that starts a new page whenever the next piece would cross {@link PAGE_FLOOR}. */
class PageFlow {
  y: number
  constructor(private doc: jsPDF, startY: number) {
    this.y = startY
  }
  newPage(): void {
    this.doc.addPage()
    this.y = CONT_TOP
  }
  ensure(h: number): void {
    if (this.y + h > PAGE_FLOOR) this.newPage()
  }
}

type HeadsRow = { kind: 'title' | 'label' | 'line' | 'gap'; text: string; h: number }

/** The crew notes box, split across pages row by row. A label never ends a page alone. */
function flowHeadsUp(doc: jsPDF, flow: PageFlow, headsUp: JobRunSheetData['headsUp']): void {
  if (headsUp.length === 0) return
  const innerW = CONTENT_W - HEADS_PAD_X * 2 - 4
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  const rows: HeadsRow[] = [{ kind: 'title', text: 'READ BEFORE YOU START', h: 14 }]
  for (const item of headsUp) {
    if (item.label) rows.push({ kind: 'label', text: item.label.toUpperCase(), h: 11 })
    for (const line of doc.splitTextToSize(item.body, innerW) as string[]) rows.push({ kind: 'line', text: line, h: 11 })
    rows.push({ kind: 'gap', text: '', h: 4 })
  }

  let i = 0
  let continued = false
  while (i < rows.length) {
    flow.ensure(continued ? 40 : 54)
    const boxTop = flow.y
    let baseline = boxTop + (continued ? 12 : 15)
    let j = i
    let lastBaseline = baseline
    while (j < rows.length) {
      const row = rows[j]
      // Baseline of this row, and (for a label or title) of the line that must follow it.
      const needs = row.kind === 'line' || row.kind === 'gap' ? baseline : baseline + row.h
      if (needs + 9 > PAGE_FLOOR) break
      if (row.kind !== 'gap') lastBaseline = baseline
      baseline += row.h
      j += 1
    }
    if (j === i) {
      flow.newPage()
      continue
    }
    const boxH = lastBaseline - boxTop + 9
    setFill(doc, ACCENT_TINT)
    setDraw(doc, ACCENT)
    doc.setLineWidth(1.4)
    doc.roundedRect(MARGIN, boxTop, CONTENT_W, boxH, 4, 4, 'FD')

    let y = boxTop + (continued ? 12 : 15)
    for (let k = i; k < j; k += 1) {
      const row = rows[k]
      if (row.kind === 'title') {
        setText(doc, ACCENT)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(9)
        doc.text(row.text, MARGIN + HEADS_PAD_X, y)
      } else if (row.kind === 'label') {
        setText(doc, ACCENT)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(7.5)
        doc.text(row.text, MARGIN + HEADS_PAD_X, y)
      } else if (row.kind === 'line') {
        setText(doc, INK)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8.5)
        doc.text(row.text, MARGIN + HEADS_PAD_X, y)
      }
      y += row.h
    }
    flow.y = boxTop + boxH + 10
    i = j
    continued = true
    if (i < rows.length) flow.newPage()
  }
}

/** A full-width labelled section whose lines carry over to the next page as needed. */
function flowSection(doc: jsPDF, flow: PageFlow, label: string, text: string | null | undefined, size = 9): void {
  if (!text) return
  const lineH = size + 2.5
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(size)
  const lines = doc.splitTextToSize(text, CONTENT_W) as string[]
  flow.ensure(14 + lineH * Math.min(2, lines.length))
  setText(doc, ACCENT)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text(label.toUpperCase(), MARGIN, flow.y)
  flow.y += 3.5
  setDraw(doc, ACCENT)
  doc.setLineWidth(0.8)
  doc.line(MARGIN, flow.y, MARGIN + CONTENT_W, flow.y)
  flow.y += 10
  setText(doc, INK)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(size)
  for (const line of lines) {
    flow.ensure(lineH)
    doc.text(line, MARGIN, flow.y)
    flow.y += lineH
  }
  flow.y += 8
}

function flowMeasurements(doc: jsPDF, flow: PageFlow, rows: JobRunSheetData['measurements']): void {
  if (rows.length === 0) return
  flow.ensure(14 + 11.5 * Math.min(2, rows.length))
  setText(doc, ACCENT)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.text('MEASUREMENTS', MARGIN, flow.y)
  flow.y += 3.5
  setDraw(doc, ACCENT)
  doc.setLineWidth(0.8)
  doc.line(MARGIN, flow.y, MARGIN + CONTENT_W, flow.y)
  flow.y += 10
  for (const row of rows) {
    flow.ensure(11.5)
    doc.setFontSize(8.5)
    doc.setFont('helvetica', 'normal')
    setText(doc, MUTED)
    doc.text(row.label, MARGIN, flow.y)
    doc.setFont('helvetica', 'bold')
    setText(doc, INK)
    doc.text(row.value, PAGE_W - MARGIN, flow.y, { align: 'right' })
    flow.y += 11.5
  }
  flow.y += 8
}

/** Pages 2+: a small header naming the job; every page: "Page N of M". Only called when M > 1. */
function drawPageMarks(doc: jsPDF, data: JobRunSheetData, total: number): void {
  for (let n = 1; n <= total; n += 1) {
    doc.setPage(n)
    if (n > 1) {
      setText(doc, INK)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      const left = `Job ${data.jobNumber} · ${data.address} · continued · page ${n} of ${total}`
      doc.text(wrap(doc, left, CONTENT_W, 1)[0], MARGIN, 26)
      setDraw(doc, RULE)
      doc.setLineWidth(0.6)
      doc.line(MARGIN, 33, PAGE_W - MARGIN, 33)
    }
    setText(doc, MUTED)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.text(`Page ${n} of ${total}`, PAGE_W - MARGIN, PAGE_H - 8, { align: 'right' })
  }
}

/** The job does not fit one page: same top of page 1, then everything flows, footer on the last page. */
function renderMultiPage(data: JobRunSheetData): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })

  let y = drawHeader(doc, data)
  y = drawContactCards(doc, data, y + 12)
  const strip = drawFactStrip(doc, data, y + 12)
  const headsUp = headsUpWithSchedule(data, strip.scheduleNoteShown)

  const flow = new PageFlow(doc, strip.bottom + 14)
  // The crew's notes lead: they are the part that must never be missed.
  flowHeadsUp(doc, flow, headsUp)
  flowMeasurements(doc, flow, data.measurements)
  const f = data.fields
  flowSection(doc, flow, f.scope_of_work.label, f.scope_of_work.value)
  flowSection(doc, flow, f.materials_and_products.label, f.materials_and_products.value)
  flowSection(doc, flow, f.tear_off_and_decking.label, f.tear_off_and_decking.value)
  flowSection(doc, flow, f.accessories.label, f.accessories.value)
  flowSection(doc, flow, f.add_ons_sold.label, f.add_ons_sold.value, 8.5)

  // Photo checklist, sign-off and the field-notes lines belong to the last page only.
  if (flow.y + 14 > FOOTER_TOP - 12) flow.newPage()
  drawFieldNotes(doc, flow.y + 14, FOOTER_TOP - 12)
  drawFooter(doc, data, FOOTER_TOP)

  drawPageMarks(doc, data, doc.getNumberOfPages())
  return doc
}

export function generateJobRunSheetPDF(data: JobRunSheetData): Buffer {
  const one = renderOnePage(data)
  const doc = one.fits ? one.doc : renderMultiPage(data)
  return Buffer.from(doc.output('arraybuffer'))
}
