/**
 * The company logo for an email, or null = the email shows the company's name. Server only.
 *
 * Classic Outlook ignores max-width / max-height, so the picture's box is worked out here from its real size and written as width and
 * height. Gmail and Outlook do not draw SVG or WebP, so only a PNG or a JPG counts, by its first bytes AND by the type it is served as
 * (a file name proves nothing). A logo must never hold up or fail a send: anything slow, missing or odd is simply no logo.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { EmailLogo } from '@/lib/customer-email-layout'
import { orgLogoHref, storedOrgLogo } from '@/lib/files/files-object'
import { fetchImageBytes, signedOrgImage } from '@/lib/org-logo-serve'
import { fitLogo } from '@/lib/pdf/logo-fit'

export const EMAIL_LOGO_BOX = { width: 240, height: 60 } as const
/** The most a send waits for the logo, everything included. */
export const EMAIL_LOGO_WAIT_MS = 1500
const KEEP_MS = 60 * 60_000
/** After a miss: many emails in a row do not each wait again. */
const KEEP_MISS_MS = 60_000
const MAX_KEPT = 200

type Size = { width: number; height: number }
type OrgLogoRow = { id: string; logo_url?: string | null; settings?: unknown }

/** Pure: the real size fitted inside the box (the one `fitLogo`), whole pixels, never enlarged. Null = not a usable size. */
export function emailBox(real: Size): Size | null {
  if (!(real.width > 0 && real.height > 0)) return null
  const fit = fitLogo(real.width, real.height, Math.min(EMAIL_LOGO_BOX.width, real.width), Math.min(EMAIL_LOGO_BOX.height, real.height))
  const out = { width: Math.round(fit.w), height: Math.round(fit.h) }
  return out.width > 0 && out.height > 0 ? out : null
}

/** 'png' | 'jpeg' by the file's own first bytes, else null. */
export function rasterKind(bytes: Uint8Array): 'png' | 'jpeg' | null {
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b)
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts([0xff, 0xd8, 0xff])) return 'jpeg'
  return null
}

/** The box for these bytes, or null when an email cannot safely show them. */
export async function emailLogoSize(bytes: Uint8Array, servedType: string): Promise<Size | null> {
  const kind = rasterKind(bytes)
  const served = servedType.split(';')[0].trim().toLowerCase()
  if (!kind || !(kind === 'png' ? ['image/png'] : ['image/jpeg', 'image/jpg']).includes(served)) return null
  const { default: sharp } = await import('sharp')
  const m = await sharp(bytes).metadata()
  // A photo stored on its side: mail apps disagree on turning it, so its shape is not certain.
  if (m.format !== kind || (m.orientation ?? 1) !== 1) return null
  return emailBox({ width: m.width ?? 0, height: m.height ?? 0 })
}

const kept = new Map<string, { size: Size | null; until: number }>()
/** Tests only. */
export const forgetEmailLogos = () => kept.clear()

/** `href` = the link the email carries: its `?v=` goes along, so a new logo is never measured by the old file still in a cache. */
async function readSize(admin: SupabaseClient, orgId: string, href: string, signal: AbortSignal): Promise<Size | null> {
  const file = await signedOrgImage(admin, orgId, 'main', new URL(href).searchParams.get('v'))
  if (!file || signal.aborted) return null
  const image = await fetchImageBytes(file.url, signal)
  return image ? emailLogoSize(new Uint8Array(image.bytes), image.type) : null
}

/** Never throws and never takes longer than EMAIL_LOGO_WAIT_MS. */
export async function loadEmailLogo(admin: SupabaseClient, org: OrgLogoRow, appUrl: string | null): Promise<EmailLogo | null> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (!appUrl) return null
    const url = orgLogoHref(org.id, org, { appUrl })
    if (!url) return null
    const key = `${org.id}|${storedOrgLogo(org)}`
    const have = kept.get(key)
    if (have && have.until > Date.now()) return have.size ? { url, ...have.size } : null
    const late = new Promise<null>((done) => { timer = setTimeout(() => { stop.abort(); done(null) }, EMAIL_LOGO_WAIT_MS) })
    const size = await Promise.race([readSize(admin, org.id, url, stop.signal).catch(() => null), late])
    if (kept.size >= MAX_KEPT) kept.clear()
    kept.set(key, { size, until: Date.now() + (size ? KEEP_MS : KEEP_MISS_MS) })
    return size ? { url, ...size } : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
