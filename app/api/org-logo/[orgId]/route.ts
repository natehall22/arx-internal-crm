import { NextResponse } from 'next/server'

import { loadBrandKitSummary } from '@/lib/org-brand-kit'
import { LOGO_CACHE, signedDocumentFallbackLogoUrl, signedKitLogoUrl, signedOrgIconUrl, signedOrgLogoUrl } from '@/lib/org-logo-serve'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/org-logo/<orgId>
 * Public (no login): the org logo is branding, not a secret — Nav shows it to staff and subs, proposal PDFs embed it, and
 * it must keep working once the `files` bucket is private. Signs ONLY `org/<orgId>/logo.<ext>` (orgLogoPath), or with `?variant=dark` `logo-dark.<ext>` (main logo when there is no dark one), or with `?variant=icon` `logo-icon.<ext>` (the square browser icon, no fallback), or with `?variant=document|report` the company's own brand-kit logo (`logo-document|logo-report.<ext>`, lib/org-brand-kit.ts; none → the main logo for document, the `logo-dark` only for the report's dark cover, as `kitLogoHref` links; unreadable kit → 503 no-store), never any
 * other object, and 302s to that signed URL. The redirect is cached briefly; the signed URL outlives the cache.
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
    const variant = new URL(request.url).searchParams.get('variant')
    const admin = createServiceClient()
    let signedUrl: string | null
    if (variant === 'document' || variant === 'report') {
      const kit = await loadBrandKitSummary(admin, orgId)
      // Unreadable kit: say so, never a cached redirect to some other logo.
      if (!kit.ok) return NextResponse.json({ error: 'Could not load logo' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
      const kitLogo = variant === 'document' ? kit.documentLogo : kit.reportLogo
      signedUrl = kitLogo && 'storagePath' in kitLogo ? await signedKitLogoUrl(admin, kitLogo) : await signedDocumentFallbackLogoUrl(admin, orgId, variant)
    } else {
      signedUrl = variant === 'icon' ? await signedOrgIconUrl(admin, orgId) : await signedOrgLogoUrl(admin, orgId, variant === 'dark' ? 'dark' : 'main')
    }
    if (!signedUrl) return notFound()
    return NextResponse.redirect(signedUrl, { status: 302, headers: { 'Cache-Control': LOGO_CACHE } })
  } catch (error) {
    console.error('[org-logo] error:', error)
    return NextResponse.json({ error: 'Could not load logo' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
