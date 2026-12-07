import type { SupabaseClient } from '@supabase/supabase-js'

import { readFileSync } from 'fs'
import { join } from 'path'

import { orgDarkLogoOnlyPath, orgIconPath, orgLogoPath, type OrgLogoVariant, signFilesObject } from '@/lib/files/files-object'
import type { KitLogo } from '@/lib/org-brand-kit'
import type { LogoImage } from '@/lib/pdf/logo-fit'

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

/**
 * Signed URL of the logo a document uses when its brand kit sets none: `document` → the main uploaded logo; `report` (a dark
 * cover) → the `logo-dark` object only, never the main logo. null = none.
 */
export async function signedDocumentFallbackLogoUrl(admin: SupabaseClient, orgId: string, which: 'document' | 'report'): Promise<string | null> {
  if (which === 'document') return signedOrgLogoUrl(admin, orgId, 'main')
  const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
  const path = orgDarkLogoOnlyPath(orgId, org)
  return path ? ((await signFilesObject(admin, path, LOGO_SIGNED_URL_TTL_SECONDS)) ?? null) : null
}

/** Signed URL of one of the org's brand-kit logos (`org/<orgId>/logo-document|logo-report.<ext>`, lib/org-brand-kit.ts). */
export async function signedKitLogoUrl(admin: SupabaseClient, logo: { storagePath: string }): Promise<string | null> {
  return (await signFilesObject(admin, logo.storagePath, LOGO_SIGNED_URL_TTL_SECONDS)) ?? null
}

function logoFormat(bytes: Uint8Array): 'PNG' | 'JPEG' | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'PNG'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'JPEG'
  return null // svg, webp: not drawn; the company name stands alone
}

/** PNG / JPEG bytes → a logo as a base64 data URL (the form printed documents always embedded); other formats → null. */
export function logoImageFromBytes(bytes: Uint8Array): LogoImage | null {
  const format = logoFormat(bytes)
  return format ? { data: `data:image/${format === 'PNG' ? 'png' : 'jpeg'};base64,${Buffer.from(bytes).toString('base64')}`, format } : null
}

async function fetchLogoBytes(url: string, timeoutMs: number): Promise<Uint8Array | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
}

/** Download a signed logo URL as raw PNG / JPEG bytes (pay documents). A slow download gives up after `timeoutMs`. */
export async function fetchLogoImage(url: string, timeoutMs: number): Promise<{ data: Uint8Array; format: 'PNG' | 'JPEG' } | null> {
  const bytes = await fetchLogoBytes(url, timeoutMs)
  const format = bytes ? logoFormat(bytes) : null
  return bytes && format ? { data: bytes, format } : null
}

export const DOCUMENT_LOGO_TIMEOUT_MS = 5000

/**
 * The logo a printed document draws (server side).
 *   - The kit sets a logo: it MUST load — a stored document never silently loses the company's own artwork. A failure is
 *     `{ ok: false }` and the caller refuses (a `bundledFile` is the original company's deploy-order fallback, read from /public).
 *   - No kit logo: the company's uploaded logo (`which` rule above); a failure there prints no logo, as for a company with none.
 * Never throws.
 */
export async function loadDocumentLogoImage(
  admin: SupabaseClient,
  orgId: string,
  kitLogo: KitLogo | null,
  which: 'document' | 'report' = 'document'
): Promise<{ ok: true; logo: LogoImage | null } | { ok: false; error: string }> {
  if (kitLogo) {
    try {
      const bytes =
        'bundledFile' in kitLogo
          ? new Uint8Array(readFileSync(join(process.cwd(), 'public', kitLogo.bundledFile)))
          : await (async () => {
              const url = await signedKitLogoUrl(admin, kitLogo)
              return url ? await fetchLogoBytes(url, DOCUMENT_LOGO_TIMEOUT_MS) : null
            })()
      const logo = bytes ? logoImageFromBytes(bytes) : null
      if (logo) return { ok: true, logo }
    } catch {
      /* reported below */
    }
    console.error('loadDocumentLogoImage: the company\'s brand-kit logo could not be loaded', orgId, kitLogo)
    return { ok: false, error: "Could not load your company's logo for this document. Try again in a moment." }
  }
  try {
    const url = await signedDocumentFallbackLogoUrl(admin, orgId, which)
    const bytes = url ? await fetchLogoBytes(url, DOCUMENT_LOGO_TIMEOUT_MS) : null
    return { ok: true, logo: bytes ? logoImageFromBytes(bytes) : null }
  } catch {
    return { ok: true, logo: null }
  }
}
