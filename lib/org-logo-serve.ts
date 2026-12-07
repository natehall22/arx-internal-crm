import type { SupabaseClient } from '@supabase/supabase-js'

import { orgIconPath, orgLogoPath, type OrgLogoVariant, signFilesObject } from '@/lib/files/files-object'

/** Shared by `/api/org-logo/<orgId>` (signed-in surfaces, PDFs) and `/api/company-logo` (signed-out pages). */
export const LOGO_SIGNED_URL_TTL_SECONDS = 60 * 60
export const LOGO_CACHE = 'public, max-age=300, s-maxage=300'

/** Signed URL of the org's own `org/<orgId>/logo.<ext>` object (or `logo-dark.<ext>` for the dark variant, falling back to the main one), or null when it has none. */
export async function signedOrgLogoUrl(admin: SupabaseClient, orgId: string, variant: OrgLogoVariant = 'main'): Promise<string | null> {
  const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
  const path = orgLogoPath(orgId, org, { variant })
  if (!path) return null
  return (await signFilesObject(admin, path, LOGO_SIGNED_URL_TTL_SECONDS)) ?? null
}

/** Signed URL of the org's own square browser icon (`logo-icon.<ext>`), or null when it has none. */
export async function signedOrgIconUrl(admin: SupabaseClient, orgId: string): Promise<string | null> {
  const { data: org } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const path = orgIconPath(orgId, org)
  if (!path) return null
  return (await signFilesObject(admin, path, LOGO_SIGNED_URL_TTL_SECONDS)) ?? null
}

export const MAX_LOGO_BYTES = 2 * 1024 * 1024

/** The bytes behind a signed logo/icon URL, only when it is an image within the size cap. */
export async function fetchImageBytes(signedUrl: string): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  const upstream = await fetch(signedUrl, { cache: 'no-store' })
  const type = upstream.headers.get('content-type') ?? ''
  if (!upstream.ok || !type.startsWith('image/')) return null
  const bytes = await upstream.arrayBuffer()
  return bytes.byteLength > MAX_LOGO_BYTES ? null : { bytes, type }
}

/** Response headers for an image served from the app's own origin: an uploaded SVG must never run script here. */
export const IMAGE_SERVE_HEADERS = {
  'Cache-Control': LOGO_CACHE,
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const
