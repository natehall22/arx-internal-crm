import { NextResponse } from 'next/server'
import sharp from 'sharp'

import { getRequestHostFence } from '@/lib/company-host-server'
import { fetchImageBytes, IMAGE_SERVE_HEADERS, signedOrgIconUrl, signedOrgLogoUrl } from '@/lib/org-logo-serve'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ICON_SIZE = 256
/** Share of the square kept empty around a fitted logo, so it never touches the edge of a tab or home-screen tile. */
const ICON_PADDING = 24

function notFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
}

function image(bytes: ArrayBuffer | Buffer, type: string) {
  return new NextResponse(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': type, ...IMAGE_SERVE_HEADERS } })
}

/**
 * GET /api/company-icon — the browser-tab / home-screen icon of the company this address belongs to. Host-scoped exactly like
 * /api/company-logo (DEPLOYMENT_ORG_ID > company address; bytes, never a redirect, no company id in the page). Serves the
 * company's own square icon (Settings → Company Logo → Browser icon); without one, its logo fitted INTO a padded square
 * (contain, never stretched); if the logo cannot be processed, the logo as is. Only this company's own files are read.
 */
export async function GET() {
  const fence = await getRequestHostFence()
  if (fence.kind !== 'org') return notFound()
  try {
    const admin = createServiceClient()

    const iconUrl = await signedOrgIconUrl(admin, fence.orgId)
    const icon = iconUrl ? await fetchImageBytes(iconUrl) : null
    if (icon) return image(icon.bytes, icon.type)

    const logoUrl = await signedOrgLogoUrl(admin, fence.orgId)
    const logo = logoUrl ? await fetchImageBytes(logoUrl) : null
    if (!logo) return notFound()
    try {
      const inner = ICON_SIZE - ICON_PADDING * 2
      const png = await sharp(Buffer.from(logo.bytes))
        .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .extend({ top: ICON_PADDING, bottom: ICON_PADDING, left: ICON_PADDING, right: ICON_PADDING, background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
      return image(png, 'image/png')
    } catch (error) {
      console.error('[company-icon] could not fit the logo, serving it as is:', error)
      return image(logo.bytes, logo.type)
    }
  } catch (error) {
    console.error('[company-icon] error:', error)
    return NextResponse.json({ error: 'Could not load icon' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
