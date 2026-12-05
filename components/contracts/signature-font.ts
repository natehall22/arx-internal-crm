import localFont from 'next/font/local'

import { typedSignatureDataUrl, type MarkKind } from '@/lib/typed-signature'

/**
 * The script face for typed signatures (Dancing Script, SIL Open Font License, fonts/DancingScript-OFL.txt). Bundled with the
 * app and served from /_next/static on our own address: customer pages never call an outside font host. The PDF never sees
 * the font, only the PNG drawn with it.
 */
export const signatureFont = localFont({
  src: './fonts/DancingScript-latin-500.woff2',
  weight: '500',
  display: 'swap',
  preload: false,
  // No metric-matched Arial stand-in: the family list holds only the real face, so "is it loaded" has one answer.
  adjustFontFallback: false,
  fallback: ['cursive'],
})

/** The bundled face's own family name (the first entry of next/font's family list). */
export function primaryFamily(fontFamily: string): string {
  return fontFamily.split(',')[0].trim()
}

/**
 * Waits for the bundled face, then draws. A legal signature is never drawn in a stand-in face: if the real face is not loaded
 * (offline, blocked, a browser without the font API) this returns null and the sheet says to tap Draw instead.
 */
export async function renderTypedSignature(text: string, kind: MarkKind = 'signature'): Promise<string | null> {
  const family = signatureFont.style.fontFamily
  const probe = `64px ${primaryFamily(family)}`
  try {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined
    if (!fonts?.load || !fonts.check) return null
    await fonts.load(probe, text || 'A')
    if (!fonts.check(probe, text || 'A')) return null
  } catch {
    return null
  }
  return typedSignatureDataUrl(text, { fontFamily: family, kind })
}
