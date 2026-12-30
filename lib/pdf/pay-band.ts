import type { jsPDF } from 'jspdf'

import type { PaySheetColors } from '@/lib/payroll-pay-sheet'
import { drawLogo, logoSize, type LogoImage } from '@/lib/pdf/logo-fit'

/**
 * The header band shared by the two pay documents (the pay sheet and the pay statement summary): the company's primary color, its logo on
 * a white chip (so dark artwork reads on any color), the company name and a line under it on the left, the person and a pay date on the
 * right. ONE drawer, so the two documents can never drift apart in look. Colors and logo are the company's own.
 */
export type Rgb = [number, number, number]
export const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
export const dateWords = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export const BAND_H = 86
const LOGO_MAX_W = 130
const LOGO_MAX_H = 46

export type PayColors = { primary: Rgb; accent: Rgb; text: Rgb; light: Rgb }
export const payColors = (c: PaySheetColors): PayColors => ({ primary: rgb(c.primary), accent: rgb(c.accent), text: rgb(c.text), light: rgb(c.light) })

export function drawPayBand(doc: jsPDF, o: { pageW: number; margin: number; primary: Rgb; logo: LogoImage | null; companyName: string; subtitle: string; person: string; payDateLine: string; extraRight?: string }): void {
  const { pageW: W, margin: M, primary } = o
  const fill = (col: Rgb) => doc.setFillColor(col[0], col[1], col[2])
  fill(primary)
  doc.rect(0, 0, W, BAND_H, 'F')
  let x = M
  if (o.logo) {
    // Natural aspect ratio, fitted inside a box. The image is decoded before the chip is drawn; if the draw itself fails the band is
    // repainted so no white chip stays under white text.
    try {
      const { w } = logoSize(doc, o.logo, LOGO_MAX_W, LOGO_MAX_H)
      const pad = 5
      const chipH = LOGO_MAX_H + 2 * pad
      fill([255, 255, 255])
      doc.roundedRect(M, (BAND_H - chipH) / 2, w + 2 * pad, chipH, 4, 4, 'F')
      if (!drawLogo(doc, o.logo, { x: M + pad, y: (BAND_H - LOGO_MAX_H) / 2, maxW: w, maxH: LOGO_MAX_H, align: 'left' })) throw new Error('logo did not draw')
      x = M + w + 2 * pad + 12
    } catch {
      x = M
      fill(primary)
      doc.rect(0, 0, W, BAND_H, 'F')
    }
  }
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text(o.companyName, x, 44)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(11)
  doc.text(o.subtitle, x, 62)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.text(o.person, W - M, 40, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(11)
  doc.text(o.payDateLine, W - M, 58, { align: 'right' })
  if (o.extraRight) doc.text(o.extraRight, W - M, 74, { align: 'right' })
}

/** The words of a total box (left), made smaller only when the amount beside them (20pt bold, right) leaves no room. Call before drawing the amount. */
export function drawTotalWord(doc: jsPDF, word: string, amount: string, box: { x: number; y: number; width: number }) {
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  const room = box.width - 14 - 14 - 10 - doc.getTextWidth(amount)
  doc.setFontSize(11)
  const w = doc.getTextWidth(word)
  if (w > room) doc.setFontSize(Math.max(6, Math.floor((11 * room * 10) / w) / 10))
  doc.text(word, box.x + 14, box.y + 28)
}
