/**
 * A job's checklist — the pure rules (client-safe, no I/O). Owner decisions (2026-12-22, redesign phase 3):
 *   - ONE checklist per job (`production_jobs.job_checklist`, migration 202612220020), seen by the crew on their crew day page and by
 *     the office in the job panel's Checklist tab. Ticks carry who and when, and every change is a job History line.
 *   - Templates per type of work (a trade: `orgs.settings.jobChecklists[<trade slug>]`), set by the office in Settings. A job starts
 *     from the templates of its trades (until the first change it simply shows them); items can be added per job.
 *   - "Mark done" is locked until every item is checked off. A photo item needs its photo before it ticks. A sign-off item is ticked only by
 *     the builder's super signing on the crew's phone (name + finger signature).
 * The item model is the visit checklist's (lib/visit-checklist.ts `ChecklistItem`, `tapChecklist`): no second checklist shape.
 * Server side: lib/job-checklist-db.ts.
 */
import { CHECKLIST_KINDS, MAX_LINE_LENGTH, checklistKey, readChecklist, tapChecklist, type ChecklistItem, type ChecklistKind } from '@/lib/visit-checklist'

export type { ChecklistItem, ChecklistKind }

/** `orgs.settings.jobChecklists` = `{ [trade slug]: TemplateItem[] }`, written one trade at a time (mergeOrgSettings path [jobChecklists]). */
export const JOB_CHECKLISTS_SETTINGS_KEY = 'jobChecklists'
/** Items one job may hold (the column's CHECK allows 60: room for a template edit racing a job's own additions). */
export const MAX_JOB_CHECKLIST = 40
export const MAX_TEMPLATE_ITEMS = 30

export type TemplateItem = { label: string; kind: ChecklistKind }

export const CHECKLIST_KIND_LABELS: Record<ChecklistKind, string> = { tick: 'Checkmark', photo: 'Photo', signoff: 'Super sign-off' }

const kindOf = (v: unknown): ChecklistKind => ((CHECKLIST_KINDS as readonly unknown[]).includes(v) ? (v as ChecklistKind) : 'tick')

/** One template from a form / API body: `[{ label, kind }]` or plain strings. Trimmed, blanks and repeats (any case) dropped. */
export function cleanTemplateItems(input: unknown): { ok: true; value: TemplateItem[] } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, value: [] }
  if (!Array.isArray(input)) return { ok: false, error: 'The checklist must be a list' }
  const seen = new Set<string>()
  const out: TemplateItem[] = []
  for (const raw of input) {
    const o = typeof raw === 'string' ? { label: raw } : raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    if (!o || typeof o.label !== 'string') return { ok: false, error: 'Each item needs words' }
    const label = o.label.replace(/\s+/g, ' ').trim()
    if (!label) continue
    if (label.length > MAX_LINE_LENGTH) return { ok: false, error: `Keep each item under ${MAX_LINE_LENGTH} letters` }
    if (o.kind !== undefined && !(CHECKLIST_KINDS as readonly unknown[]).includes(o.kind)) return { ok: false, error: 'Pick checkmark, photo or super sign-off' }
    if (seen.has(checklistKey(label))) continue
    seen.add(checklistKey(label))
    out.push({ label, kind: kindOf(o.kind) })
  }
  if (out.length > MAX_TEMPLATE_ITEMS) return { ok: false, error: `At most ${MAX_TEMPLATE_ITEMS} items per checklist` }
  return { ok: true, value: out }
}

/** Whatever the company settings hold (never throws): trade slug → its template. A malformed template reads as none. */
export function readChecklistTemplates(stored: unknown): Record<string, TemplateItem[]> {
  const o = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {}
  const out: Record<string, TemplateItem[]> = {}
  for (const [slug, raw] of Object.entries(o)) {
    const r = cleanTemplateItems(raw)
    if (r.ok && r.value.length) out[slug] = r.value
  }
  return out
}

/** A job's starting list: the templates of its trades, in the trades' order, an item once (any case). */
export function jobChecklistStart(templates: Record<string, TemplateItem[]>, trades: readonly string[]): ChecklistItem[] {
  const seen = new Set<string>()
  const out: ChecklistItem[] = []
  for (const t of trades) {
    for (const item of templates[t] ?? []) {
      if (seen.has(checklistKey(item.label))) continue
      seen.add(checklistKey(item.label))
      out.push(item.kind === 'tick' ? { label: item.label, done: false } : { label: item.label, done: false, kind: item.kind })
    }
  }
  return out.slice(0, MAX_JOB_CHECKLIST)
}

/** What the job shows: its stored list once anyone changed it (the templates never change it after that), else its starting list. */
export function jobChecklistOf(stored: unknown, start: ChecklistItem[]): { items: ChecklistItem[]; started: boolean } {
  if (stored === null || stored === undefined) return { items: start, started: false }
  return { items: readChecklist(stored), started: true }
}

export const itemKind = (c: ChecklistItem): ChecklistKind => c.kind ?? 'tick'

/** "Mark done" stays locked while this says something (null = every item is checked off, or there is no checklist). */
export function checklistBlocker(items: readonly ChecklistItem[]): string | null {
  const open = items.filter((c) => !c.done)
  if (open.length === 0) return null
  return `Finish the checklist first: ${open.map((c) => c.label).join(', ')}`
}

export function checklistProgress(items: readonly ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((c) => c.done).length, total: items.length }
}

export type ChecklistRefusal = { ok: false; status: 400 | 403 | 404 | 409; error: string }
export type ChecklistChange = { ok: true; value: ChecklistItem[]; changed: boolean; item: ChecklistItem }

const findItem = (items: readonly ChecklistItem[], label: unknown) => (typeof label === 'string' ? items.find((c) => checklistKey(c.label) === checklistKey(label)) : undefined)

/**
 * One tick / untick. `hasPhoto`: a photo for this item is on the job (a photo item never ticks without one). A sign-off item is ticked
 * only by the signature (signChecklistItem); only the office may undo one. Ticking what is already ticked changes nothing (a resend).
 */
export function tapJobChecklist(
  items: ChecklistItem[],
  label: unknown,
  done: unknown,
  ctx: { by: string; at: string; hasPhoto: boolean; office: boolean }
): ChecklistChange | ChecklistRefusal {
  const item = findItem(items, label)
  if (!item) return { ok: false, status: 400, error: 'That item isn’t on this job’s checklist' }
  if (typeof done !== 'boolean') return { ok: false, status: 400, error: 'Tap an item to check it off' }
  if (item.done === done) return { ok: true, value: items, changed: false, item }
  const kind = itemKind(item)
  if (kind === 'signoff' && done) return { ok: false, status: 409, error: 'The super signs for this one' }
  if (kind === 'signoff' && !ctx.office) return { ok: false, status: 403, error: 'Ask the office to undo a sign-off' }
  if (kind === 'photo' && done && !ctx.hasPhoto) return { ok: false, status: 409, error: 'Take the photo first' }
  const r = tapChecklist(items, item.label, done)
  if (!r.ok) return { ok: false, status: 400, error: r.error }
  const value = r.value.map((c) => {
    if (checklistKey(c.label) !== checklistKey(item.label)) return c
    // Who / when are the latest tick's; an untick clears them (the job's History keeps every change).
    const rest: ChecklistItem = { label: c.label, done, ...(c.kind ? { kind: c.kind } : {}) }
    return done ? { ...rest, by: ctx.by.slice(0, 120), at: ctx.at } : rest
  })
  return { ok: true, value, changed: true, item: value.find((c) => checklistKey(c.label) === checklistKey(item.label))! }
}

/** The super's signature ticks a sign-off item: their name and the signing time stay on the item. A second signature changes nothing. */
export function signChecklistItem(items: ChecklistItem[], label: unknown, s: { name: string; at: string; by: string; ref?: string }): ChecklistChange | ChecklistRefusal {
  const item = findItem(items, label)
  if (!item) return { ok: false, status: 400, error: 'That item isn’t on this job’s checklist' }
  if (itemKind(item) !== 'signoff') return { ok: false, status: 400, error: 'This item doesn’t need a signature' }
  if (item.done) return { ok: true, value: items, changed: false, item }
  const value = items.map((c) => (c === item ? { ...c, done: true, by: s.by.slice(0, 120), at: s.at, signoff: { name: s.name.slice(0, 200), at: s.at, ...(s.ref ? { ref: s.ref } : {}) } } : c))
  return { ok: true, value, changed: true, item: value.find((c) => checklistKey(c.label) === checklistKey(item.label))! }
}

/** The office adds an item to one job. An item already on the list (any case) is a resend: nothing changes. */
export function addJobChecklistItem(items: ChecklistItem[], label: unknown, kind: unknown): ChecklistChange | ChecklistRefusal {
  const clean = cleanTemplateItems([{ label, kind: kind ?? 'tick' }])
  if (!clean.ok) return { ok: false, status: 400, error: clean.error }
  const add = clean.value[0]
  if (!add) return { ok: false, status: 400, error: 'Type the item first' }
  const have = findItem(items, add.label)
  if (have) return { ok: true, value: items, changed: false, item: have }
  if (items.length >= MAX_JOB_CHECKLIST) return { ok: false, status: 409, error: `At most ${MAX_JOB_CHECKLIST} items on one job` }
  const item: ChecklistItem = add.kind === 'tick' ? { label: add.label, done: false } : { label: add.label, done: false, kind: add.kind }
  return { ok: true, value: [...items, item], changed: true, item }
}

// ---- Photo items: the photo is a job photo tagged `checklist:<item>` (any case); uploading it on the crew phone ticks the item. ----

export const CHECKLIST_PHOTO_TAG_PREFIX = 'checklist:'

export function checklistPhotoTag(label: string): string {
  return `${CHECKLIST_PHOTO_TAG_PREFIX}${checklistKey(label)}`
}

/** The item key a photo tag is for, or null when it is not a checklist photo tag. */
export function checklistKeyOfPhotoTag(tag: unknown): string | null {
  if (typeof tag !== 'string' || !tag.startsWith(CHECKLIST_PHOTO_TAG_PREFIX)) return null
  const key = tag.slice(CHECKLIST_PHOTO_TAG_PREFIX.length)
  return key && key.length <= MAX_LINE_LENGTH && key === key.trim().toLowerCase() ? key : null
}

/** An item with its photo state for a screen (`hasPhoto` only matters for photo items). */
export type ChecklistRow = ChecklistItem & { hasPhoto?: boolean }
