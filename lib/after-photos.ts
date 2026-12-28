/**
 * "Required after photos (front, back, left, right)" — pure rules (client-safe).
 *
 * A builder's proof that the plants / sod were in on the day the crew left, and the company's proof of every recurring visit: the
 * same four walk-around tags the trade-completion check already uses (lib/final-photo-tags.ts), stored in the same `photos` table
 * against the stop's / visit's work order. No second photo store, no second list of angles. Two checkboxes under one setting:
 * "Lot stops" and "Service visits" (`orgs.settings.afterPhotos.lot` / `.visits`, read by
 * `loadAfterPhotoRules` in lib/after-photos-db.ts).
 */
import { INDUSTRY_PROFILES, isIndustryProfileId } from '@/lib/industry-profiles'
import { REQUIRED_FINAL_PHOTO_TAGS, finalPhotoTagLabel, missingRequiredPhotoTags } from '@/lib/final-photo-tags'

/** The owner's switch when set, else ON for lawn & landscape and OFF for every other company (roofing is unchanged). */
export const AFTER_PHOTOS_DEFAULT_PROFILE = 'lawn_landscape'
export function afterPhotosOn(setting: boolean | null | undefined, profileId: string | null | undefined): boolean {
  return typeof setting === 'boolean' ? setting : profileId === AFTER_PHOTOS_DEFAULT_PROFILE
}

/** The trades whose finished work is a house from four sides. Yard, clean-up and land work has no front, back, left and right. */
export const WALK_AROUND_TRADES: readonly string[] = ['roofing', 'siding', 'gutters', 'windows']

/**
 * "Finished jobs": must a crew's part of a job have the four walk-around photos to be done? The company's switch
 * (`orgs.settings.afterPhotos.jobs`) when set, else the industry profile's default (every profile but service trades: yes).
 * Asked about one crew (`trade`), the default is also "no" for a company that is not roofing when the trade is not one
 * photographed from four sides (`WALK_AROUND_TRADES`). Roofing companies are unchanged.
 */
export function jobPhotosRequired(setting: boolean | null | undefined, profileId: string | null | undefined, trade?: string | null): boolean {
  if (typeof setting === 'boolean') return setting
  if (isIndustryProfileId(profileId) && INDUSTRY_PROFILES[profileId].jobPhotos === 'optional') return false
  return trade && asksByTrade(profileId) ? WALK_AROUND_TRADES.includes(trade) : true
}

/** A stored industry profile that is not roofing (no profile = roofing). */
export function asksByTrade(profileId: string | null | undefined): boolean {
  return isIndustryProfileId(profileId) && profileId !== 'roofing'
}

/** `orgs.settings.afterPhotos` = `{ lot, visits }` (booleans; absent = the company default). Saved by Settings → Jobs & plans, owners and admins. */
export const AFTER_PHOTOS_SETTINGS_KEY = 'afterPhotos'
/**
 * `startAway` = "Flag job starts away from the lot" (the crew day flow's location guard, lib/crew-flow.ts): kept in the same small object
 * because it is the same owner card (Settings → Jobs & plans, crew checks on lot stops) and the same profile default.
 */
export type AfterPhotosSettings = { lot: boolean | null; visits: boolean | null; startAway: boolean | null; jobs: boolean | null }
const AFTER_PHOTOS_KEYS = ['lot', 'visits', 'startAway', 'jobs'] as const

export function readAfterPhotosSettings(stored: unknown): AfterPhotosSettings {
  const o = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  return { lot: typeof o.lot === 'boolean' ? o.lot : null, visits: typeof o.visits === 'boolean' ? o.visits : null, startAway: typeof o.startAway === 'boolean' ? o.startAway : null, jobs: typeof o.jobs === 'boolean' ? o.jobs : null }
}

/** A save `{ lot?, visits?, startAway? }` (booleans; null = back to the company default) → keys to merge, or why not. */
export function parseAfterPhotosPatch(body: unknown): { set: Partial<AfterPhotosSettings> } | { error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const set: Partial<AfterPhotosSettings> = {}
  for (const [k, v] of Object.entries(b)) {
    if (!(AFTER_PHOTOS_KEYS as readonly string[]).includes(k)) return { error: `Unknown setting: ${k}` }
    if (typeof v !== 'boolean' && v !== null) return { error: 'Each setting must be on or off' }
    set[k as (typeof AFTER_PHOTOS_KEYS)[number]] = v
  }
  return Object.keys(set).length === 0 ? { error: 'Nothing to save' } : { set }
}

/** Short slot names for the crew checklist (Front · Back · Left · Right). */
const SLOT_NAMES: Record<string, string> = { final_front: 'Front', final_back: 'Back', final_left: 'Left', final_right: 'Right' }

export type AfterPhotoSlot = { tag: string; label: string; have: boolean }

/** The four slots, in order, with which are already in. */
export function afterPhotoSlots(tags: Iterable<string | null | undefined>): AfterPhotoSlot[] {
  const have = new Set(Array.from(tags).filter(Boolean) as string[])
  return REQUIRED_FINAL_PHOTO_TAGS.map((tag) => ({ tag, label: SLOT_NAMES[tag] ?? tag, have: have.has(tag) }))
}

/** "Front, Back" — the missing angles in words. */
export function missingAfterPhotoWords(missingTags: readonly string[]): string {
  return missingTags.map((t) => SLOT_NAMES[t] ?? finalPhotoTagLabel(t) ?? t).join(', ')
}

/** What the Done button says while photos are missing; null when all four are in. */
export function afterPhotosRefusal(tags: Iterable<string | null | undefined>): string | null {
  const missing = missingRequiredPhotoTags(tags)
  return missing.length === 0 ? null : `Take the ${missingAfterPhotoWords(missing)} photo${missing.length === 1 ? '' : 's'} first. All four are needed.`
}

export const MAX_OVERRIDE_REASON = 300
/** The office's reason for marking a lot stop done without all four photos: trimmed, 3–300 letters. */
export function cleanOverrideReason(v: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  const t = typeof v === 'string' ? v.trim() : ''
  if (t.length < 3) return { ok: false, error: 'Say why this is done without all four after photos.' }
  if (t.length > MAX_OVERRIDE_REASON) return { ok: false, error: `Keep the reason under ${MAX_OVERRIDE_REASON} letters.` }
  return { ok: true, reason: t }
}
