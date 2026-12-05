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
  fallback: ['cursive'],
})

/** Waits for the bundled face (a canvas does not wait on its own), then draws. A font that cannot load falls back to cursive. */
export async function renderTypedSignature(text: string, kind: MarkKind = 'signature'): Promise<string | null> {
  const family = signatureFont.style.fontFamily
  try {
    if (typeof document !== 'undefined' && document.fonts?.load) await document.fonts.load(`64px ${family}`, text || 'A')
  } catch {
    /* draw with the fallback face */
  }
  return typedSignatureDataUrl(text, { fontFamily: family, kind })
}
