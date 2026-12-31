/**
 * The proposal PDF rendered on the server (for email), from the same snapshot and renderer as the Download button. Server only.
 *
 * A server fetching whatever address is stored on a proposal could be pointed anywhere, so a picture is read only from: this
 * company's own objects in the `files` bucket, the company's own logo, and Google's static map. Any other property photo (a
 * pasted web link) is refused rather than silently left out of what the customer gets.
 */
import React from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'

import { classifyFilesPath, FILES_OBJECT_BUCKET, isSafeFilesPath } from '@/lib/files/files-object'
import { fetchImageBytes, signedOrgImage } from '@/lib/org-logo-serve'
import { inlineProposalImages } from '@/lib/proposal-pdf-images'
import type { ProposalPdfSnapshot } from '@/lib/proposal-snapshots'

export const PHOTO_NOT_ATTACHABLE = 'The property photo can’t be put in the emailed PDF. Change or remove the photo, then send again.'
const MAX_PHOTO_BYTES = 12 * 1024 * 1024

/** react-pdf draws PNG and JPG only; anything else is left out, as in the browser. */
function dataUrl(bytes: Buffer): string | null {
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return `data:image/png;base64,${bytes.toString('base64')}`
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return `data:image/jpeg;base64,${bytes.toString('base64')}`
  return null
}

async function ownFile(admin: SupabaseClient, orgId: string, href: string): Promise<string | null> {
  const path = new URL(href, 'http://x').searchParams.get('path') ?? ''
  const c = classifyFilesPath(path)
  if (!isSafeFilesPath(path) || !(c.kind === 'proposal_image' || c.kind === 'org') || c.orgId !== orgId) return null
  const { data, error } = await admin.storage.from(FILES_OBJECT_BUCKET).download(path)
  if (error || !data) return null
  return dataUrl(Buffer.from(await data.arrayBuffer()))
}

/** The browser's key may be limited by referrer, so the server's own key is used when there is one. A miss leaves the photo out. */
async function satellite(url: string): Promise<string | null> {
  try {
    const u = new URL(url)
    if (process.env.GOOGLE_MAPS_API_KEY) u.searchParams.set('key', process.env.GOOGLE_MAPS_API_KEY)
    const referer = process.env.NEXT_PUBLIC_APP_URL
    const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(8000), ...(referer ? { headers: { Referer: referer } } : {}) })
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null
    return dataUrl(Buffer.from(await res.arrayBuffer()))
  } catch (e) {
    console.error('[proposal-email] satellite photo not read', e)
    return null
  }
}

export async function renderProposalPdfBuffer(admin: SupabaseClient, orgId: string, snapshot: ProposalPdfSnapshot): Promise<{ ok: true; pdf: Buffer } | { ok: false; error: string }> {
  let refused = false
  const data = await inlineProposalImages(snapshot, {
    property: async (url) => {
      if (url.startsWith('https://maps.googleapis.com/maps/api/staticmap?')) return satellite(url)
      const own = url.startsWith('/api/files/object?') ? await ownFile(admin, orgId, url) : null
      if (!own) refused = true
      return own
    },
    logo: async () => {
      try {
        const file = await signedOrgImage(admin, orgId, snapshot.theme === 'dark' ? 'dark' : 'main')
        const image = file ? await fetchImageBytes(file.url, AbortSignal.timeout(8000)) : null
        return image ? dataUrl(Buffer.from(image.bytes)) : null
      } catch (e) {
        console.error('[proposal-email] logo not read', e)
        return null
      }
    },
  })
  if (refused) return { ok: false, error: PHOTO_NOT_ATTACHABLE }
  const [{ renderToBuffer }, { default: ProposalPDFv2 }] = await Promise.all([import('@react-pdf/renderer'), import('@/components/ProposalPDFv2')])
  const pdf = await renderToBuffer(React.createElement(ProposalPDFv2, { data: data as never, theme: snapshot.theme }) as never)
  return { ok: true, pdf }
}
