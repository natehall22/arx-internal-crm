/**
 * The `files` Supabase storage bucket — how the app links to an object in it.
 *
 * Every read goes through an authorized route that redirects to a short-lived signed URL, never the bucket's public URL, so
 * the bucket can be private. Writers store the storage path (phase 2, 2026-11); rows written before that still hold a full
 * public URL (`order_form_contracts.pdf_url`, `job_change_orders.pdf_url`, `proposals.cover_image_url`, `orgs.logo_url`), so
 * this module turns whatever is stored — a full public URL or a bare path — back into a storage path.
 *
 * - Staff + subs:  `filesObjectHref(urlOrPath)` → `/api/files/object?path=…` (auth + org/sub check, then a 10-minute signed URL).
 * - Customers:     `customerSignedDocPath(kind, token)` → `/api/files/signed/<kind>/<token>` (signing token, signed docs only).
 * - Org logo:      `orgLogoHref(orgId, org)` → `/api/org-logo/<orgId>` (public, not sensitive; signed + cached redirect).
 *
 * Client-safe: no server imports. `signFilesObject` takes the service client as an argument so this file never pulls the
 * service-role client into a browser bundle.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { getAppUrl, tryGetAppUrl } from '@/lib/app-url'

/** NOTE: not `FILES_BUCKET` in lib/files/storage.ts — that one is the private `project-files` bucket. */
export const FILES_OBJECT_BUCKET = 'files'

/** Signed URLs handed out by the read routes live this long. */
export const FILES_SIGNED_URL_TTL_SECONDS = 60 * 10

const MAX_PATH_LENGTH = 1024
const STORAGE_OBJECT_PATH_RE = /^\/storage\/v1\/(?:object|render\/image)\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/

/**
 * A storage path we are willing to sign: relative, no empty / dot segments, no control characters, backslashes or `%`.
 * `%` is refused outright: storage-js puts the path into the request URL unencoded, so `%2e%2e` would be resolved as `..`
 * by the URL parser AFTER our checks and reach another org's object. Real object names never contain `%` (uploaders
 * build them from UUIDs, timestamps and sanitized file names), and stored URLs are percent-decoded before this check.
 */
export function isSafeFilesPath(path: string): boolean {
  if (!path || path.length > MAX_PATH_LENGTH) return false
  if (/[\u0000-\u001f\u007f\\%?#]/.test(path)) return false
  const segments = path.split('/')
  return segments.every((s) => s.length > 0 && s !== '.' && s !== '..')
}

function configuredSupabaseOrigin(supabaseUrl: string | null | undefined): string | null {
  if (!supabaseUrl) return null
  try {
    return new URL(supabaseUrl).origin
  } catch {
    return null
  }
}

/**
 * Storage path of a `files`-bucket object from a stored value: a full Supabase storage URL (public / sign / render, any query
 * string such as `?t=` dropped, percent-encoding decoded) or a bare path (passed through, query dropped). Null for empty input,
 * other buckets, foreign hosts, site-relative URLs and anything unsafe.
 */
export function filesPathFromStoredUrl(
  urlOrPath: string | null | undefined,
  supabaseUrl: string | null | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL
): string | null {
  const raw = String(urlOrPath ?? '').trim()
  if (!raw) return null

  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return null
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const origin = configuredSupabaseOrigin(supabaseUrl)
    if (origin ? url.origin !== origin : !url.hostname.endsWith('.supabase.co')) return null
    const m = STORAGE_OBJECT_PATH_RE.exec(url.pathname)
    if (!m || m[1] !== FILES_OBJECT_BUCKET) return null
    let decoded: string
    try {
      decoded = m[2].split('/').map((s) => decodeURIComponent(s)).join('/')
    } catch {
      return null
    }
    return isSafeFilesPath(decoded) ? decoded : null
  }

  if (raw.startsWith('/') || raw.startsWith('//')) return null
  const path = raw.split(/[?#]/)[0]
  return isSafeFilesPath(path) ? path : null
}

/** A file name safe to use inside a `files` object key: letters, digits, dot, dash and underscore only (everything else,
 *  including `%`, `?` and `#`, becomes `_`), so the object can always pass `isSafeFilesPath`. Keep the original name in
 *  the row's display column, not the key. */
export function storageSafeFileName(name: string | null | undefined): string {
  const cleaned = String(name ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_').slice(0, 180)
  return cleaned || 'file'
}

/** Link for an image that may be a `files` object or an external http(s) URL (e.g. a satellite image): the signed-read
 *  route for `files` objects, the URL itself for other hosts, null for anything else (an unsafe bare path never becomes a
 *  broken relative link). */
export function filesObjectHrefOrExternal(value: string | null | undefined): string | null {
  const href = filesObjectHref(value)
  if (href) return href
  const raw = String(value ?? '').trim()
  return /^https?:\/\//i.test(raw) && !filesPathFromStoredUrl(raw) && !/\/storage\/v1\/object\/(public|sign|authenticated)\/files\//i.test(raw) ? raw : null
}

/** Same-origin link to a `files` object through the authorized read route, or null when the value is not one. */
export function filesObjectHref(urlOrPath: string | null | undefined): string | null {
  const path = filesPathFromStoredUrl(urlOrPath)
  return path ? `/api/files/object?path=${encodeURIComponent(path)}` : null
}

/**
 * Link for a stored document that has both a path column and a stored URL (contracts, change orders). Prefers the path; when
 * the stored URL points somewhere other than the `files` bucket (e.g. the old `contracts`-bucket upload fallback) it is
 * returned unchanged, as today, because the path alone does not say which bucket it is in.
 */
export function filesDocHref(storagePath: string | null | undefined, storedUrl: string | null | undefined): string | null {
  const url = String(storedUrl ?? '').trim()
  if (url && /^https?:\/\//i.test(url) && !filesPathFromStoredUrl(url)) return url
  return filesObjectHref(storagePath) ?? filesObjectHref(url)
}

/* ------------------------------------------------------------------------ *
 * Which part of the bucket a path is in (pure; the read route adds the DB checks)
 * ------------------------------------------------------------------------ */

export type FilesPathClass =
  /** org/<orgId>/<area>/… — `area` is the third segment (`contracts`, `change-orders`, `projects`, `logo.png`, …). */
  | { kind: 'org'; orgId: string; area: string; segments: string[] }
  /** proposals/<orgId>/<proposalId>/<image> — proposal cover / inspection images. */
  | { kind: 'proposal_image'; orgId: string }
  /** change-orders/<id>/<file>.pdf — pre-org-prefix change orders. */
  | { kind: 'legacy_change_order' }
  /** <orgId>/jobs/<jobId>/job-packet-<ts>.pdf — written by the two job-packet routes. */
  | { kind: 'job_packet'; orgId: string; jobId: string }
  /** work-orders/<workOrderId>/<photo> — sub completion photos that fell back to this bucket (work_order_photos.storage_path = `files/<path>`). */
  | { kind: 'work_order_photo' }
  /** Anything else (old `<uuid>/<file>` uploads): readable only through a `files` table row. */
  | { kind: 'other' }

export function classifyFilesPath(path: string): FilesPathClass {
  const s = path.split('/')
  if (s[0] === 'org' && s.length >= 3) return { kind: 'org', orgId: s[1], area: s[2], segments: s }
  if (s[0] === 'proposals' && s.length >= 4) return { kind: 'proposal_image', orgId: s[1] }
  if (s[0] === 'change-orders' && s.length >= 3) return { kind: 'legacy_change_order' }
  if (s.length === 4 && s[1] === 'jobs' && s[3].startsWith('job-packet-')) return { kind: 'job_packet', orgId: s[0], jobId: s[2] }
  if (s[0] === 'work-orders' && s.length >= 3) return { kind: 'work_order_photo' }
  return { kind: 'other' }
}

/**
 * Field roles (setters, canvassers, inside sales / call center) never see production or money (CLAUDE.md, 2026-10-24) and are
 * barred from contracts, proposals and design PDFs. Under org/<org>/ they may read only opportunity attachments that are not
 * contracts or design PDFs, and the org logo. Proposal images are photos of the house, not pricing. Everything else is denied.
 */
export function fieldRoleMayReadFilesPath(c: FilesPathClass): boolean {
  if (c.kind === 'proposal_image') return true
  if (c.kind !== 'org') return false
  if (c.segments.length === 3 && (c.area.startsWith('logo.') || c.area.startsWith('logo-dark.'))) return true
  if (c.area === 'opportunities') {
    const sub = c.segments[4]
    return c.segments.length >= 5 && sub !== 'contracts' && sub !== 'design'
  }
  return false
}

/* ------------------------------------------------------------------------ *
 * Org logo (public: shown in Nav to staff and subs, embedded in proposal PDFs)
 * ------------------------------------------------------------------------ */

type OrgLogoSource = { logo_url?: string | null; settings?: unknown } | null | undefined

/** The org's stored logo value: `orgs.logo_url`, else the older `orgs.settings.logo_url`. */
export function storedOrgLogo(org: OrgLogoSource): string | null {
  if (!org) return null
  const settings = org.settings && typeof org.settings === 'object' ? (org.settings as Record<string, unknown>) : null
  const v = String(org.logo_url ?? '').trim() || String(settings?.logo_url ?? '').trim()
  return v || null
}

export type OrgLogoVariant = 'main' | 'dark'

/** The optional logo for dark backgrounds: `orgs.settings.logo_dark_url` only (it has no column). */
export function storedOrgDarkLogo(org: OrgLogoSource): string | null {
  if (!org) return null
  const settings = org.settings && typeof org.settings === 'object' ? (org.settings as Record<string, unknown>) : null
  return String(settings?.logo_dark_url ?? '').trim() || null
}

function ownLogoPath(orgId: string, stored: string | null, name: RegExp): string | null {
  const path = filesPathFromStoredUrl(stored)
  if (!path) return null
  const c = classifyFilesPath(path)
  if (c.kind !== 'org' || c.orgId !== orgId || c.segments.length !== 3 || !name.test(c.area)) return null
  return path
}

/**
 * Storage path of the org's logo, only when the stored value is that org's own `org/<orgId>/logo.<ext>` object. The public
 * logo route signs exactly this, so a tampered stored value can never make it sign anything else in the bucket.
 * `variant: 'dark'` returns the org's own `logo-dark.<ext>` object, or the main logo when it has no dark one.
 */
export function orgLogoPath(orgId: string | null | undefined, org: OrgLogoSource, opts: { variant?: OrgLogoVariant } = {}): string | null {
  if (!orgId) return null
  if (opts.variant === 'dark') {
    const dark = ownLogoPath(orgId, storedOrgDarkLogo(org), /^logo-dark\.[A-Za-z0-9]+$/)
    if (dark) return dark
  }
  return ownLogoPath(orgId, storedOrgLogo(org), /^logo\.[A-Za-z0-9]+$/)
}

/** The optional square browser/home-screen icon: `orgs.settings.logo_icon_url` only (no column). */
export function storedOrgIcon(org: OrgLogoSource): string | null {
  if (!org) return null
  const settings = org.settings && typeof org.settings === 'object' ? (org.settings as Record<string, unknown>) : null
  return String(settings?.logo_icon_url ?? '').trim() || null
}

/** Storage path of the org's own `org/<orgId>/logo-icon.<ext>` object, or null (a foreign or malformed value is never returned). */
export function orgIconPath(orgId: string | null | undefined, org: OrgLogoSource): string | null {
  if (!orgId) return null
  return ownLogoPath(orgId, storedOrgIcon(org), /^logo-icon\.[A-Za-z0-9]+$/)
}

/** Short stable tag of the stored value, so a new upload (new `?v=`) busts caches and an unchanged logo stays cached. */
function logoVersion(stored: string): string {
  let h = 5381
  for (let i = 0; i < stored.length; i++) h = ((h * 33) ^ stored.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/**
 * Link to the org's logo through `GET /api/org-logo/<orgId>`, or null when there is none. Pass `appUrl` (or `absolute: true`)
 * for an absolute URL (emails, anything rendered off-site). `variant: 'dark'` is for dark surfaces: it links the dark logo
 * when the org has one, and is otherwise exactly the main logo's link.
 */
export function orgLogoHref(
  orgId: string | null | undefined,
  org: OrgLogoSource,
  opts: { absolute?: boolean; appUrl?: string | null; variant?: OrgLogoVariant } = {}
): string | null {
  const dark = opts.variant === 'dark' && orgLogoPath(orgId, org, { variant: 'dark' })?.includes('/logo-dark.') ? storedOrgDarkLogo(org) : null
  if (!dark && !orgLogoPath(orgId, org)) return null
  const rel = dark
    ? `/api/org-logo/${encodeURIComponent(String(orgId))}?variant=dark&v=${logoVersion(dark)}`
    : `/api/org-logo/${encodeURIComponent(String(orgId))}?v=${logoVersion(storedOrgLogo(org) ?? '')}`
  return opts.absolute || opts.appUrl ? `${getAppUrl({ appUrl: opts.appUrl })}${rel}` : rel
}

/**
 * Link to a brand-kit logo (lib/org-brand-kit.ts) for a document: the company's own `logo-document` / `logo-report` object through
 * `GET /api/org-logo/<orgId>?variant=document|report`, a bundled file as is (deploy-order fallback for the original company only),
 * or — when the kit has none — the company's uploaded logo: the main one for documents; for the report's DARK cover only its
 * `logo-dark` (never the main logo, which is drawn for light backgrounds; none = the company-name text). null = none at all.
 */
export function kitLogoHref(
  orgId: string | null | undefined,
  org: OrgLogoSource,
  kitLogo: { storagePath: string } | { bundledFile: string } | null,
  which: 'document' | 'report'
): string | null {
  if (kitLogo && 'bundledFile' in kitLogo) return kitLogo.bundledFile
  if (kitLogo && orgId) return `/api/org-logo/${encodeURIComponent(String(orgId))}?variant=${which}&v=${logoVersion(kitLogo.storagePath)}`
  if (which === 'report') return orgDarkLogoOnlyPath(orgId, org) ? orgLogoHref(orgId, org, { variant: 'dark' }) : null
  return orgLogoHref(orgId, org)
}

/** The org's own `logo-dark.<ext>` object only (no fallback to the main logo), or null. */
export function orgDarkLogoOnlyPath(orgId: string | null | undefined, org: OrgLogoSource): string | null {
  const path = orgLogoPath(orgId, org, { variant: 'dark' })
  return path && /\/logo-dark\.[A-Za-z0-9]+$/.test(path) ? path : null
}

/** Link to the org's square browser icon through `GET /api/org-logo/<orgId>?variant=icon` (settings preview), or null when it has none. */
export function orgIconHref(orgId: string | null | undefined, org: OrgLogoSource): string | null {
  if (!orgIconPath(orgId, org)) return null
  return `/api/org-logo/${encodeURIComponent(String(orgId))}?variant=icon&v=${logoVersion(storedOrgIcon(org) ?? '')}`
}

/* ------------------------------------------------------------------------ *
 * Customer download links (signing token, no login)
 * ------------------------------------------------------------------------ */

export const SIGNED_DOC_KINDS = ['contract', 'change-order'] as const
export type SignedDocKind = (typeof SIGNED_DOC_KINDS)[number]

export function isSignedDocKind(v: string): v is SignedDocKind {
  return (SIGNED_DOC_KINDS as readonly string[]).includes(v)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX64_RE = /^[0-9a-f]{64}$/i

/** Cheap shape check before any DB query: contract tokens are UUIDs, change-order tokens 32 random bytes as hex. */
export function isPlausibleSigningToken(kind: SignedDocKind, token: string): boolean {
  return kind === 'contract' ? UUID_RE.test(token) : HEX64_RE.test(token)
}

export function customerSignedDocPath(kind: SignedDocKind, token: string): string {
  return `/api/files/signed/${kind}/${encodeURIComponent(token)}`
}

/**
 * Absolute form for customer emails. Null (logged) when the app address is not configured: it is built right after a
 * customer signs, and a missing link must never turn their signature into an error page.
 */
export function customerSignedDocUrl(kind: SignedDocKind, token: string, appUrl?: string | null): string | null {
  const base = appUrl ? getAppUrl({ appUrl }) : tryGetAppUrl(`signed ${kind} link`)
  return base ? `${base}${customerSignedDocPath(kind, token)}` : null
}

/**
 * The download link handed back to the signing page right after a signature: absolute when the app address is
 * configured, else the site-relative path (the page is on this app, so it still works). Emails use
 * customerSignedDocUrl instead — a relative link means nothing in an inbox.
 */
export function customerSignedDocLinkForPage(kind: SignedDocKind, token: string): string {
  return customerSignedDocUrl(kind, token) ?? customerSignedDocPath(kind, token)
}

/* ------------------------------------------------------------------------ *
 * Server: sign
 * ------------------------------------------------------------------------ */

/** Short-lived signed URL for a `files` object. Pass the service client (server only). Null when it cannot be signed. */
export async function signFilesObject(
  admin: SupabaseClient,
  path: string,
  ttlSeconds: number = FILES_SIGNED_URL_TTL_SECONDS,
  options?: { download?: boolean }
): Promise<string | null> {
  if (!isSafeFilesPath(path)) return null
  const { data, error } = await admin.storage.from(FILES_OBJECT_BUCKET).createSignedUrl(path, ttlSeconds, options?.download ? { download: true } : undefined)
  if (error || !data?.signedUrl) return null
  return data.signedUrl
}
