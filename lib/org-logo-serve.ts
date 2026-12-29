import type { SupabaseClient } from '@supabase/supabase-js'

import {
  isCurrentLogoVersion,
  orgIconPath,
  orgLogoPath,
  type OrgLogoVariant,
  signFilesObject,
  storedOrgDarkLogo,
  storedOrgIcon,
  storedOrgLogo,
} from '@/lib/files/files-object'

/** Shared by `/api/org-logo/<orgId>` (signed-in surfaces, PDFs) and `/api/company-logo` (signed-out pages). */
export const LOGO_SIGNED_URL_TTL_SECONDS = 60 * 60
export const LOGO_CACHE = 'public, max-age=300, s-maxage=300'
/** For a `?v=` link that matches the stored file: a new upload makes a new link, so this one never changes. */
export const LOGO_CACHE_VERSIONED = 'public, max-age=31536000, s-maxage=31536000, immutable'

export type OrgImageVariant = OrgLogoVariant | 'icon'

/**
 * Signed URL of the org's own `org/<orgId>/logo.<ext>` object (`logo-dark.<ext>` for dark, falling back to the main one;
 * `logo-icon.<ext>` for the square browser icon, no fallback), or null when it has none. `current` = the link's `?v=` is
 * the stored file's.
 */
export async function signedOrgImage(admin: SupabaseClient, orgId: string, variant: OrgImageVariant, v: string | null = null): Promise<{ url: string; current: boolean } | null> {
  const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
  const path = variant === 'icon' ? orgIconPath(orgId, org) : orgLogoPath(orgId, org, { variant })
  if (!path) return null
  const url = await signFilesObject(admin, path, LOGO_SIGNED_URL_TTL_SECONDS)
  if (!url) return null
  const stored = variant === 'icon' ? storedOrgIcon(org) : path.includes('/logo-dark.') ? storedOrgDarkLogo(org) : storedOrgLogo(org)
  const current = isCurrentLogoVersion(stored, v)
  // The object path does not change on a re-upload, so storage's CDN can still hold the old file for a moment. The version
  // in the address makes it a new CDN entry, so what gets cached for a year is the new file.
  return { url: current ? `${url}${url.includes('?') ? '&' : '?'}v=${v}` : url, current }
}

export async function signedOrgLogoUrl(admin: SupabaseClient, orgId: string, variant: OrgLogoVariant = 'main'): Promise<string | null> {
  return (await signedOrgImage(admin, orgId, variant))?.url ?? null
}

export async function signedOrgIconUrl(admin: SupabaseClient, orgId: string): Promise<string | null> {
  return (await signedOrgImage(admin, orgId, 'icon'))?.url ?? null
}

export const MAX_LOGO_BYTES = 2 * 1024 * 1024

/** The bytes behind a signed logo/icon URL, only when it is an image within the size cap. A redirect is refused (throws): a signed file never answers with one. */
export async function fetchImageBytes(signedUrl: string, signal?: AbortSignal): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  const upstream = await fetch(signedUrl, { cache: 'no-store', redirect: 'error', ...(signal ? { signal } : {}) })
  const type = upstream.headers.get('content-type') ?? ''
  // Too big by its own word: not downloaded at all. The real size is still checked below.
  if (!upstream.ok || !type.startsWith('image/') || Number(upstream.headers.get('content-length') ?? 0) > MAX_LOGO_BYTES) {
    await upstream.body?.cancel().catch(() => undefined)
    return null
  }
  const bytes = await upstream.arrayBuffer()
  return bytes.byteLength > MAX_LOGO_BYTES ? null : { bytes, type }
}

/** Response headers for an image served from the app's own origin: an uploaded SVG must never run script here. */
export const IMAGE_SERVE_HEADERS = {
  'Cache-Control': LOGO_CACHE,
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const
