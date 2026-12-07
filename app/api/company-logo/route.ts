import { NextResponse } from 'next/server'

import { getRequestHostFence } from '@/lib/company-host-server'
import { fetchImageBytes, IMAGE_SERVE_HEADERS, signedOrgLogoUrl } from '@/lib/org-logo-serve'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function notFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * GET /api/company-logo — the logo of the company this address belongs to, for signed-out pages (login, reset,
 * metadata icons). Resolved from the host (DEPLOYMENT_ORG_ID > company address) and served as bytes, never as a
 * redirect: a signed-out visitor never sees the company's internal id (it is in the storage path).
 */
export async function GET() {
  const fence = await getRequestHostFence()
  if (fence.kind !== 'org') return notFound()
  try {
    const signedUrl = await signedOrgLogoUrl(createServiceClient(), fence.orgId)
    if (!signedUrl) return notFound()
    const img = await fetchImageBytes(signedUrl)
    if (!img) return notFound()
    return new NextResponse(img.bytes, { status: 200, headers: { 'Content-Type': img.type, ...IMAGE_SERVE_HEADERS } })
  } catch (error) {
    console.error('[company-logo] error:', error)
    return NextResponse.json({ error: 'Could not load logo' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
