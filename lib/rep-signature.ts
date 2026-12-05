/**
 * A rep's adopted signature, saved once so the agreement's step 3 comes prefilled (name, title, signature, with "Change").
 * Server only. Stored in ONE place per person: `users.ui_prefs.repSignature` (small: name, title, how it was made). A typed
 * signature keeps no image (the page renders the name again in the bundled face); a drawn one keeps its PNG in the private
 * files bucket at a path made from the person's own id, because `users` is read on every request (lib/auth.ts selects *).
 *
 * Written only by the person for themselves (`/api/me/signature` passes the signed-in profile; there is no user id input).
 * Every agreement still stores its OWN copy of the PNG on the row (rep_signature_data), as before.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { cleanPrintName, cleanSignatureImage, cleanSignatureMethod } from '@/lib/signing-input'
import { setUserPref } from '@/lib/user-prefs'

export const REP_SIGNATURE_PREF = 'repSignature'
export const MAX_REP_TITLE_CHARS = 100

export type SavedRepSignature = { name: string; title: string | null; method: 'typed' | 'drawn'; path: string | null; savedAt: string }
export type RepSignatureView = { name: string; title: string | null; method: 'typed' | 'drawn' | null; image: string | null }

type Who = { id: string; org_id: string; full_name?: string | null; ui_prefs?: Record<string, unknown> | null }

export function repSignaturePath(who: { id: string; org_id: string }): string {
  return `org/${who.org_id}/users/${who.id}/signature.png`
}

/** The saved record, or null when nothing (valid) is saved. A drawn record must point at this person's own path. */
export function parseSavedRepSignature(prefs: unknown, who: { id: string; org_id: string }): SavedRepSignature | null {
  const raw = prefs && typeof prefs === 'object' ? (prefs as Record<string, unknown>)[REP_SIGNATURE_PREF] : null
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const name = cleanPrintName(r.name)
  const method = cleanSignatureMethod(r.method)
  if (!name || !method) return null
  const path = method === 'drawn' ? (r.path === repSignaturePath(who) ? (r.path as string) : null) : null
  if (method === 'drawn' && !path) return null
  const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, MAX_REP_TITLE_CHARS) : null
  return { name, title, method, path, savedAt: typeof r.savedAt === 'string' ? r.savedAt : '' }
}

export type RepSignatureInput = { name: string; title: string | null; method: 'typed' | 'drawn'; image: string | null }

/** What the page may save. A drawn signature needs its PNG (same check as every signature); a typed one needs only the name. */
export function cleanRepSignatureInput(body: unknown): RepSignatureInput | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = cleanPrintName(b.name)
  if (!name) return { error: 'Enter your name' }
  const method = cleanSignatureMethod(b.method)
  if (!method) return { error: 'Say how the signature was made' }
  if (b.title != null && typeof b.title !== 'string') return { error: 'Title must be text' }
  const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, MAX_REP_TITLE_CHARS) : null
  if (method === 'typed') return { name, title, method, image: null }
  const image = cleanSignatureImage(b.image)
  if (!image) return { error: 'Draw your signature' }
  return { name, title, method, image }
}

/** What step 3 shows: the saved signature (a drawn PNG read back), else the profile's name and nothing adopted yet. */
export async function loadRepSignature(admin: SupabaseClient, who: Who): Promise<RepSignatureView> {
  const saved = parseSavedRepSignature(who.ui_prefs, who)
  const fallback: RepSignatureView = { name: (who.full_name ?? '').trim(), title: null, method: null, image: null }
  if (!saved) return fallback
  if (saved.method === 'typed') return { name: saved.name, title: saved.title, method: 'typed', image: null }
  const { data, error } = await admin.storage.from('files').download(saved.path as string)
  if (error || !data) return { ...fallback, name: saved.name, title: saved.title }
  const b64 = Buffer.from(await (data as Blob).arrayBuffer()).toString('base64')
  const image = cleanSignatureImage(`data:image/png;base64,${b64}`)
  return image ? { name: saved.name, title: saved.title, method: 'drawn', image } : { ...fallback, name: saved.name, title: saved.title }
}

/** Save for THIS person only. The drawn PNG goes first, then the small record (so a record never points at a missing file). */
export async function saveRepSignature(admin: SupabaseClient, who: { id: string; org_id: string }, input: RepSignatureInput): Promise<{ ok: boolean; error?: string }> {
  let path: string | null = null
  if (input.method === 'drawn' && input.image) {
    path = repSignaturePath(who)
    const bytes = Buffer.from(input.image.replace(/^data:image\/png;base64,/, ''), 'base64')
    const { error } = await admin.storage.from('files').upload(path, bytes, { contentType: 'image/png', upsert: true })
    if (error) return { ok: false, error: 'Could not save your signature' }
  }
  const record: SavedRepSignature = { name: input.name, title: input.title, method: input.method, path, savedAt: new Date().toISOString() }
  const { ok, found } = await setUserPref(admin, { userId: who.id, orgId: who.org_id }, REP_SIGNATURE_PREF, record)
  if (!ok || !found) return { ok: false, error: 'Could not save your signature' }
  return { ok: true }
}
