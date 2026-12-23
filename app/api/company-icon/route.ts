import { NextResponse } from 'next/server'
import sharp from 'sharp'

import { getRequestHostFence } from '@/lib/company-host-server'
import { fetchImageBytes, IMAGE_SERVE_HEADERS, LOGO_CACHE_VERSIONED, signedOrgImage } from '@/lib/org-logo-serve'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ICON_SIZE = 256
const APPLE_SIZE = 180
/** Home-screen app sizes the company manifest (app/manifest.webmanifest) asks for: `?size=192|512`. */
const APP_SIZES = [192, 512] as const
/** Same guards as lib/solar-rgb-overlay.ts: an uploaded PNG can be hundreds of megapixels. */
const MAX_INPUT_PIXELS = 40_000_000
const SHARP_TIMEOUT_SECONDS = 5
/** A raw image this small is safe to serve as is when it cannot be processed. */
const SMALL_RAW_BYTES = 256 * 1024

function notFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * ONE resize for the uploaded icon and the fitted logo alike: contain (never stretched) inside a padded square. The tab icon
 * (256 px) stays transparent; the Apple home-screen icon (180 px) is flattened onto white, because iOS turns see-through
 * areas black.
 */
async function fitToSquare(bytes: ArrayBuffer | Buffer, apple: boolean, appSize?: number): Promise<Buffer> {
  const size = apple ? APPLE_SIZE : appSize ?? ICON_SIZE
  const pad = Math.round(size * 0.09)
  const inner = size - pad * 2
  // Apple: the letterbox and the padding are painted white too (sharp flattens before it extends).
  const clear = apple ? { r: 255, g: 255, b: 255, alpha: 1 } : { r: 0, g: 0, b: 0, alpha: 0 }
  let img = sharp(bytes instanceof ArrayBuffer ? Buffer.from(new Uint8Array(bytes)) : bytes, { limitInputPixels: MAX_INPUT_PIXELS })
    .timeout({ seconds: SHARP_TIMEOUT_SECONDS })
    .resize(inner, inner, { fit: 'contain', background: clear })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: clear })
  if (apple) img = img.flatten({ background: '#ffffff' })
  return img.png().toBuffer()
}

function image(bytes: ArrayBuffer | Buffer, type: string, current = false) {
  return new NextResponse(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': type, ...IMAGE_SERVE_HEADERS, ...(current ? { 'Cache-Control': LOGO_CACHE_VERSIONED } : {}) } })
}

/**
 * GET /api/company-icon — the browser-tab / home-screen icon of the company this address belongs to. Host-scoped exactly like
 * /api/company-logo (DEPLOYMENT_ORG_ID > company address; bytes, never a redirect, no company id in the page). Serves the
 * company's own square icon (Settings → Company Logo → Browser icon); without one, its logo fitted INTO a padded square
 * (contain, never stretched); if the logo cannot be processed, the logo as is. Only this company's own files are read.
 */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const forApple = query.get('for') === 'apple'
  const appSize = APP_SIZES.find((n) => String(n) === query.get('size'))
  const fence = await getRequestHostFence()
  if (fence.kind !== 'org') return notFound()
  try {
    const admin = createServiceClient()

    const v = query.get('v')
    const own = await signedOrgImage(admin, fence.orgId, 'icon', v)
    const icon = own ? await fetchImageBytes(own.url) : null
    let current = !!icon && !!own?.current
    const source = icon ?? (await (async () => {
      const logo = await signedOrgImage(admin, fence.orgId, 'main', v)
      // The logo standing in for an icon that failed to load must not be kept for good.
      current = !own && !!logo?.current
      return logo ? fetchImageBytes(logo.url) : null
    })())
    if (!source) return notFound()
    try {
      return image(await fitToSquare(source.bytes, forApple, appSize), 'image/png', current)
    } catch (error) {
      console.error('[company-icon] could not fit the image:', error)
      // Only an already-small image is served raw; a huge or hostile one is refused (404).
      if (!forApple && !appSize && source.bytes.byteLength <= SMALL_RAW_BYTES) return image(source.bytes, source.type)
      return notFound()
    }
  } catch (error) {
    console.error('[company-icon] error:', error)
    return NextResponse.json({ error: 'Could not load icon' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
