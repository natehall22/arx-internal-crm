import { NextResponse } from 'next/server'

import { fetchImageBytes, IMAGE_SERVE_HEADERS, LOGO_CACHE, LOGO_CACHE_VERSIONED, signedOrgImage } from '@/lib/org-logo-serve'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/org-logo/<orgId>
 * Public (no login): the org logo is branding, not a secret — Nav shows it to staff and subs, proposal PDFs embed it, and
 * it must keep working once the `files` bucket is private. Signs ONLY `org/<orgId>/logo.<ext>` (orgLogoPath), or with `?variant=dark` `logo-dark.<ext>` (main logo when there is no dark one), or with `?variant=icon` `logo-icon.<ext>` (the square browser icon, no fallback), never any
 * other object. A link whose `?v=` matches the stored file answers with the image itself, cached for good (a redirect to a
 * signed URL is a new address every time, so browsers downloaded the logo again and again). Any other request 302s to the
 * signed URL; that redirect is cached briefly and the signed URL outlives the cache.
 * Readers build the link with `orgLogoHref` (lib/files/files-object.ts), whose `?v=` changes when a new logo is uploaded.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function notFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
}

export async function GET(request: Request, { params }: { params: { orgId: string } }) {
  const orgId = String(params.orgId ?? '')
  if (!UUID_RE.test(orgId)) return notFound()

  try {
    const query = new URL(request.url).searchParams
    const variant = query.get('variant')
    const admin = createServiceClient()
    const found = await signedOrgImage(admin, orgId, variant === 'icon' || variant === 'dark' ? variant : 'main', query.get('v'))
    if (!found) return notFound()
    if (found.current) {
      // Too big or not readable falls through to the redirect, as before.
      const image = await fetchImageBytes(found.url).catch(() => null)
      if (image) {
        return new NextResponse(new Uint8Array(image.bytes), { status: 200, headers: { ...IMAGE_SERVE_HEADERS, 'Content-Type': image.type, 'Cache-Control': LOGO_CACHE_VERSIONED } })
      }
    }
    return NextResponse.redirect(found.url, { status: 302, headers: { 'Cache-Control': LOGO_CACHE } })
  } catch (error) {
    console.error('[org-logo] error:', error)
    return NextResponse.json({ error: 'Could not load logo' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
