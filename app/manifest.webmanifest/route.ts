import { NextResponse } from 'next/server'

import { getRequestHostFence } from '@/lib/company-host-server'
import { loadOrgLookStyle } from '@/lib/company-look-server'
import { getOrgBrand } from '@/lib/org-brand'
import { createServiceClient } from '@/lib/supabase/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /manifest.webmanifest — the home-screen app of the company this address belongs to (host only, like /api/company-icon):
 * its own name, its own icon, its own page color; opens on Today (a crew lead lands on My day from there). Never another
 * company's name or the original company's shield. The unfenced legacy address keeps its static /manifest.json (the root
 * layout points there); an address that is no company gets 404.
 */
export async function GET(request: Request) {
  const fence = await getRequestHostFence()
  if (fence.kind === 'open') return NextResponse.redirect(new URL('/manifest.json', request.url), 307)
  if (fence.kind !== 'org') return NextResponse.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const admin = createServiceClient()
  const [brand, look] = await Promise.all([getOrgBrand(admin, fence.orgId), loadOrgLookStyle(admin, fence.orgId)])
  const name = brand.name.trim() || 'CRM'
  const shortName = (brand.shortName.trim() || name).slice(0, 30)
  // The company look's page color (always light: lib/company-look.ts lightens it for dark text); Plain = white.
  const color = /^#[0-9a-f]{6}$/i.test(look['--theme-page'] ?? '') ? look['--theme-page'] : '#ffffff'
  const manifest = {
    name,
    short_name: shortName,
    start_url: '/today',
    scope: '/',
    display: 'standalone',
    background_color: color,
    theme_color: color,
    icons: [
      { src: '/api/company-icon?size=192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/api/company-icon?size=512', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  }
  return NextResponse.json(manifest, { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'private, max-age=300' } })
}
