/**
 * THE typed-signature renderer: a typed name (or initials) drawn as a PNG data URL on a canvas, the same shape a drawn
 * signature has, so the contract PDF, change orders and stored evidence never see a difference. Client only for the canvas
 * part; `initialsFromName` and the size rules are pure (tests, server).
 *
 * The script face is bundled with the app (components/contracts/signature-font.ts, an OFL font served from our own address);
 * callers pass its family. `renderTypedSignature` there waits for the font before drawing.
 */

export type SignatureMethod = 'typed' | 'drawn'
export type MarkKind = 'signature' | 'initials'

/** Fallback faces if the bundled font cannot load (never an outside font host: customer pages call no third parties). */
export const SIGNATURE_FALLBACK_FONTS = '"Brush Script MT", "Segoe Script", "Snell Roundhand", cursive'

/** Canvas size of the PNG (what the PDFs are fed): the same 4:1 shape as the pad's 400x150 drawing, 2x for sharpness. */
export const TYPED_SIZE: Record<MarkKind, { width: number; height: number; maxText: number }> = {
  signature: { width: 800, height: 200, maxText: 120 },
  initials: { width: 300, height: 150, maxText: 8 },
}

/** "Dana  o'Neil-Avery" -> "DO"; first letter of each word, at most 4 (the contract initials boxes hold 4). */
export function initialsFromName(name: string): string {
  return name
    .split(/\s+/)
    .map((p) => p.replace(/[^A-Za-z0-9\u00C0-\u024F]/g, ''))
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 4)
    .toUpperCase()
}

export function typedSignatureDataUrl(name: string, opts: { fontFamily?: string; kind?: MarkKind } = {}): string | null {
  if (typeof document === 'undefined') return null
  const kind = opts.kind ?? 'signature'
  const { width, height, maxText } = TYPED_SIZE[kind]
  const text = name.trim().slice(0, maxText)
  if (!text) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const family = opts.fontFamily ? `${opts.fontFamily}, ${SIGNATURE_FALLBACK_FONTS}` : SIGNATURE_FALLBACK_FONTS
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#111827'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  const pad = Math.round(width * 0.05)
  let size = Math.round(height * 0.62)
  ctx.font = `${size}px ${family}`
  while (ctx.measureText(text).width > width - pad * 2 && size > 20) {
    size -= 4
    ctx.font = `${size}px ${family}`
  }
  ctx.fillText(text, width / 2, height / 2)
  return canvas.toDataURL('image/png')
}
