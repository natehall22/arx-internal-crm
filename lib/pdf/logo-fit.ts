import type { jsPDF } from 'jspdf'

/**
 * THE way a company logo is drawn onto a jsPDF page. A logo of any shape (wide, tall, square) is fitted inside a box at its OWN aspect
 * ratio: width and height are never both taken from constants. Every jsPDF logo goes through `drawLogo`; a jest guard
 * (lib/__tests__/logo-fit.test.ts) fails on any other `addImage` outside the signature drawers.
 */
export type LogoImage = { data: Uint8Array | string; format: 'PNG' | 'JPEG' }

/** The drawn size: the image's own ratio, scaled down or up to fit inside maxW x maxH. */
export function fitLogo(width: number, height: number, maxW: number, maxH: number): { w: number; h: number } {
  if (!(width > 0) || !(height > 0)) return { w: 0, h: 0 }
  const scale = Math.min(maxW / width, maxH / height)
  return { w: width * scale, h: height * scale }
}

/** The size the logo will be drawn at (reads the image's own dimensions). Throws when the image cannot be decoded. */
export function logoSize(doc: jsPDF, img: LogoImage, maxW: number, maxH: number): { w: number; h: number } {
  const props = doc.getImageProperties(img.data)
  return fitLogo(props.width, props.height, maxW, maxH)
}

/**
 * Draw the logo inside the box at (x, y) of maxW x maxH, centered in it unless `align` says otherwise. Returns what was drawn, or null
 * when the image is broken (nothing is drawn; the caller leaves the company name alone).
 */
export function drawLogo(doc: jsPDF, img: LogoImage, box: { x: number; y: number; maxW: number; maxH: number; align?: 'left' | 'center'; valign?: 'top' | 'middle' }): { x: number; y: number; w: number; h: number } | null {
  try {
    const { w, h } = logoSize(doc, img, box.maxW, box.maxH)
    if (!(w > 0)) return null
    const x = box.x + (box.align === 'left' ? 0 : (box.maxW - w) / 2)
    const y = box.y + (box.valign === 'top' ? 0 : (box.maxH - h) / 2)
    doc.addImage(img.data, img.format, x, y, w, h)
    return { x, y, w, h }
  } catch {
    return null
  }
}
