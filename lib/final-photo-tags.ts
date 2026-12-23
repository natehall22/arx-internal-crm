/**
 * Final (completion) photo tags — one source for the ops Final Photos card, the
 * crew photo page, and the trade-completion check, so "which 4 shots are
 * required" has one answer.
 *
 * The same four walk-around angles are required PER TRADE: the siding crew
 * shows the siding, the gutter crew shows the gutters.
 */
import { CHECKLIST_PHOTO_TAG_PREFIX } from '@/lib/job-checklist'

export const REQUIRED_FINAL_PHOTO_TAGS = ['final_front', 'final_back', 'final_left', 'final_right'] as const

type PhotoTag = { value: string; label: string }

const ANGLES: PhotoTag[] = [
  { value: 'final_front', label: 'Front' },
  { value: 'final_back', label: 'Back' },
  { value: 'final_left', label: 'Left Side' },
  { value: 'final_right', label: 'Right Side' },
]
const CLOSING: PhotoTag[] = [
  { value: 'cleanup', label: 'Cleanup' },
  { value: 'other_final', label: 'Other' },
]

/** The extra shots each trade is offered between the four angles and Cleanup / Other. */
const DETAIL_TAGS: Record<string, PhotoTag[]> = {
  roofing: [
    { value: 'final_slope_1', label: 'Slope 1' },
    { value: 'final_slope_2', label: 'Slope 2' },
    { value: 'flashing_detail', label: 'Flashing Detail' },
    { value: 'pipe_boots', label: 'Pipe Boots' },
  ],
  siding: [
    { value: 'final_siding_corners', label: 'Corners' },
    { value: 'final_siding_trim', label: 'Trim Detail' },
    { value: 'final_siding_penetrations', label: 'Vents & Outlets' },
  ],
  gutters: [
    { value: 'final_gutter_run', label: 'Gutter Run' }, // roofing-ok: offered to a gutters crew only
    { value: 'final_downspouts', label: 'Downspouts' },
    { value: 'final_gutter_corners', label: 'Corners & Seams' },
  ],
  windows: [
    { value: 'final_window_outside', label: 'Window Outside' },
    { value: 'final_window_inside', label: 'Window Inside' },
    { value: 'final_window_trim', label: 'Trim & Caulk' },
  ],
}

/**
 * The tags offered for one crew's trade. Any other or unknown trade gets the angles, Cleanup and Other.
 * `roofing` = the company is priced by the roof (`profileHasRoofMaterials`); without it nobody sees roof tags.
 */
export function finalPhotoTagsFor(trade: string | null | undefined, { roofing }: { roofing: boolean }): PhotoTag[] {
  const known = trade && Object.prototype.hasOwnProperty.call(DETAIL_TAGS, trade) && (roofing || trade !== 'roofing')
  return [...ANGLES, ...(known ? DETAIL_TAGS[trade] : []), ...CLOSING]
}

/** Every tag of every trade: labels a saved photo whatever crew it is on now. */
export const ALL_FINAL_PHOTO_TAGS: PhotoTag[] = [...ANGLES, ...Object.values(DETAIL_TAGS).flat(), ...CLOSING]

/** The one optional photo where a company requires none: a crew adding it says its part is done. */
export const WORK_DONE_PHOTO_TAG = 'final_done'

/** Crews can only use these — never arbitrary tags. */
export const CREW_PHOTO_TAGS = [...REQUIRED_FINAL_PHOTO_TAGS, 'other_final', WORK_DONE_PHOTO_TAG] as const

export function finalPhotoTagLabel(tag: string | null | undefined): string | null {
  if (!tag) return null
  // A job checklist photo item's photo (lib/job-checklist.ts): "Checklist: before photos".
  if (tag.startsWith(CHECKLIST_PHOTO_TAG_PREFIX)) return `Checklist: ${tag.slice(CHECKLIST_PHOTO_TAG_PREFIX.length)}`
  if (tag === WORK_DONE_PHOTO_TAG) return 'Work done'
  return ALL_FINAL_PHOTO_TAGS.find((t) => t.value === tag)?.label ?? tag
}

export function missingRequiredPhotoTags(tags: Iterable<string | null | undefined>): string[] {
  const have = new Set(Array.from(tags).filter(Boolean) as string[])
  return REQUIRED_FINAL_PHOTO_TAGS.filter((t) => !have.has(t))
}
