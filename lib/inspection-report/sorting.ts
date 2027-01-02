/**
 * Sorting a report's photos in batches: group what is not sorted by when it was taken, move many at once, star the ones that get a
 * full page. Every function keeps every photo: one is in a side or in "To sort" (`unsorted`), and only removePhotos takes it out.
 */
import { bodyPhotoIds, type ReportDoc } from './types'

/** A pause this long between two shots starts a new group (usually the walk to another slope). */
export const GROUP_GAP_MS = 3 * 60 * 1000
/** Where "To sort" is, to moveTo. */
export const TO_SORT = 'unsorted'

const at = (takenAt: ReportDoc['takenAt'], id: string) => {
  const t = Date.parse(takenAt?.[id] ?? '')
  return Number.isFinite(t) ? t : null
}

/** "10:02 AM" from the camera's own clock (no zone to convert: it is already the time on the roof). */
export function clockLabel(taken: string | undefined): string {
  const m = /T(\d\d):(\d\d)/.exec(taken ?? '')
  if (!m) return ''
  const h = Number(m[1])
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

/** Oldest first; photos with no date keep their order, after the dated ones. */
export function sortByTaken(ids: readonly string[], takenAt: ReportDoc['takenAt']): string[] {
  return ids
    .map((id, i) => ({ id, i, t: at(takenAt, id) }))
    .sort((a, b) => (a.t === null || b.t === null ? Number(a.t === null) - Number(b.t === null) || a.i - b.i : a.t - b.t || a.i - b.i))
    .map((x) => x.id)
}

export interface TimeGroup {
  key: string
  /** When the group starts, or '' for photos that carry no time. */
  time: string
  ids: string[]
}

export function groupByTime(ids: readonly string[], takenAt: ReportDoc['takenAt']): TimeGroup[] {
  const groups: TimeGroup[] = []
  let last: number | null = null
  for (const id of sortByTaken(ids, takenAt)) {
    const t = at(takenAt, id)
    const g = groups[groups.length - 1]
    if (!g || (t === null) !== (last === null) || (t !== null && last !== null && t - last > GROUP_GAP_MS)) {
      groups.push({ key: id, time: clockLabel(takenAt?.[id]), ids: [id] })
    } else g.ids.push(id)
    last = t
  }
  return groups
}

/** Every photo the report holds: the sides, "To sort", and a cover picture that is nowhere else. */
export function allPhotoIds(doc: ReportDoc): string[] {
  const ids = new Set([...doc.sections.flatMap((s) => s.photoIds), ...doc.unsorted])
  if (doc.cover.heroPhotoId) ids.add(doc.cover.heroPhotoId)
  return Array.from(ids)
}

export function photoCounts(doc: ReportDoc, has: (id: string) => boolean = () => true) {
  const all = allPhotoIds(doc).filter(has)
  const sortedIds = new Set(doc.sections.flatMap((s) => s.photoIds))
  const left = doc.unsorted.filter((id) => has(id) && !sortedIds.has(id)).length
  const body = bodyPhotoIds(doc).filter(has)
  const starred = new Set(doc.starred ?? [])
  const full = body.filter((id) => starred.has(id)).length
  // No star at all = every photo gets its own page.
  return { total: all.length, sorted: all.length - left, left, fullPages: full || body.length, appendix: full ? body.length - full : 0 }
}

/** "78 photos: 60 sorted, 18 left" — always shown, so no photo can drop out unseen. */
export function countLine(c: { total: number; sorted: number; left: number }): string {
  const photos = `${c.total} photo${c.total === 1 ? '' : 's'}`
  return c.total === 0 ? 'No photos yet' : c.left ? `${photos}: ${c.sorted} sorted, ${c.left} left` : `${photos}: all sorted`
}

/** Move photos to a side (by section id) or back to "To sort". They go to the end, oldest first. */
export function moveTo(doc: ReportDoc, ids: readonly string[], target: string): ReportDoc {
  // only what the report still holds: an Undo must not bring back a photo deleted since
  const held = new Set(allPhotoIds(doc))
  ids = ids.filter((id) => held.has(id))
  const moving = new Set(ids)
  if (!moving.size || (target !== TO_SORT && !doc.sections.some((s) => s.id === target))) return doc
  const here = target === TO_SORT ? doc.unsorted : doc.sections.find((s) => s.id === target)!.photoIds
  // Already there = it stays where it is; only the arrivals are added.
  const arriving = sortByTaken(ids.filter((id) => !here.includes(id)), doc.takenAt)
  if (!arriving.length) return doc
  const without = (list: string[]) => list.filter((id) => !moving.has(id) || here.includes(id))
  return {
    ...doc,
    sections: doc.sections.map((s) => ({ ...s, photoIds: s.id === target ? [...s.photoIds, ...arriving] : without(s.photoIds) })),
    unsorted: target === TO_SORT ? [...doc.unsorted, ...arriving] : without(doc.unsorted),
  }
}

/** One step earlier or later among its side's photos. */
export function nudge(doc: ReportDoc, id: string, dir: -1 | 1, has: (id: string) => boolean): ReportDoc {
  const section = doc.sections.find((s) => s.photoIds.includes(id))
  if (!section) return doc
  // only past photos that are really there, so the arrow never seems to do nothing
  const live = section.photoIds.filter(has)
  const other = live[live.indexOf(id) + dir]
  if (!other) return doc
  const swap = (x: string) => (x === id ? other : x === other ? id : x)
  return { ...doc, sections: doc.sections.map((s) => (s === section ? { ...s, photoIds: s.photoIds.map(swap) } : s)) }
}

export function setStar(doc: ReportDoc, ids: readonly string[], on: boolean): ReportDoc {
  const starred = new Set(doc.starred ?? [])
  for (const id of ids) {
    if (on) starred.add(id)
    else starred.delete(id)
  }
  return { ...doc, starred: Array.from(starred) }
}

/** The same words on many photos. Words already there are kept and added to, never written over. */
export function addWords(doc: ReportDoc, ids: readonly string[], words: string): ReportDoc {
  const add = words.trim()
  if (!add || !ids.length) return doc
  const captions = { ...doc.captions }
  for (const id of ids) {
    const prev = (captions[id] || '').trim()
    captions[id] = !prev ? add : prev.split('; ').includes(add) ? prev : `${prev}; ${add}`
  }
  return { ...doc, captions }
}

export function rotate(doc: ReportDoc, ids: readonly string[]): ReportDoc {
  const rotations = { ...doc.rotations }
  for (const id of ids) rotations[id] = ((rotations[id] || 0) + 90) % 360
  return { ...doc, rotations }
}

export function removePhotos(doc: ReportDoc, ids: readonly string[]): ReportDoc {
  const gone = new Set(ids)
  const without = <T,>(m: Record<string, T> | undefined) => Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => !gone.has(k))) as Record<string, T>
  const keep = (list: string[]) => list.filter((id) => !gone.has(id))
  return {
    ...doc,
    sections: doc.sections.map((s) => ({ ...s, photoIds: keep(s.photoIds) })),
    unsorted: keep(doc.unsorted),
    captions: without(doc.captions),
    rotations: without(doc.rotations),
    takenAt: without(doc.takenAt),
    ...(doc.addedAfterPdf ? { addedAfterPdf: without(doc.addedAfterPdf) } : {}),
    ...(doc.flags ? { flags: without(doc.flags) } : {}),
    ...(doc.starred ? { starred: keep(doc.starred) } : {}),
    cover: doc.cover.heroPhotoId && gone.has(doc.cover.heroPhotoId) ? { ...doc.cover, heroPhotoId: null } : doc.cover,
  }
}
