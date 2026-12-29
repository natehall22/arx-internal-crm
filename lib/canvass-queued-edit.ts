/**
 * A change to a saved canvass pin that waited on a phone. Pure rules, shared by the phone's queue (canvass/lib/offlineStore.ts)
 * and the route that saves it (POST /api/canvass/lead, body `queued_edit`).
 *
 * The phone sends ONLY the fields the rep changed, and for each one every value it knew the pin to have. So the server can tell
 * "nobody touched this since" from "someone else changed it", and a change that waited for hours never wipes newer work:
 *  - a field nobody else touched: the rep's value is written, as when online;
 *  - someone else's value, saved AFTER the rep's change: theirs stays, and the rep is told;
 *  - someone else's value, saved BEFORE the rep's change: the rep's is the newer one and is written;
 *  - notes are never dropped or replaced: what the rep wrote is added under theirs.
 */
import type { DoorOwner } from '@/lib/canvass-door-owner'

/** Field on the phone's pin → field on the request and the lead row. */
export const EDIT_FIELDS = {
  homeowner_name: 'homeowner_name',
  phone: 'phone',
  email: 'email',
  address_text: 'address_text',
  disposition: 'canvass_disposition',
  notes: 'canvass_notes',
} as const
export type EditField = keyof typeof EDIT_FIELDS
export type EditValues = Partial<Record<EditField, string>>
const FIELDS = Object.keys(EDIT_FIELDS) as EditField[]

const LABELS: Record<string, string> = { homeowner_name: 'name', phone: 'phone', email: 'email', address_text: 'address', canvass_disposition: 'result', canvass_notes: 'notes' }
/** "phone and result", for the rep. */
export function fieldWords(columns: string[]): string {
  const words = columns.map((c) => LABELS[c] ?? 'details')
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** The same visit, by the server's own rule (SAME_VISIT_WINDOW in log_canvass_knock): one knock, so one waiting change. */
export const SAME_VISIT_MS = 30 * 60 * 1000

/** What an edit adds to a waiting pin (CanvassPin.edit in the queue). */
export type QueuedEdit = {
  /** The pin it changes: a lead id, or the phone's own id of a door that is still waiting itself. */
  of: string
  by: DoorOwner | null
  /** Only what the rep changed; the newest value of each field. */
  changed: EditValues
  /** Per changed field, every value this phone knew the pin to have. */
  seen: Partial<Record<EditField, string[]>>
  /** When the rep first saved it: the knock's time, as if it had been sent then. */
  knocked_at: string
  /** The result on that first save: what the knock is logged with. */
  knock_disposition: string
  /** When the newest change was made. */
  at: string
  /** Counts the changes, so a send that was under way never removes a newer one. */
  rev: number
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '').trim()

function same(field: string, a: unknown, b: unknown): boolean {
  const x = text(a)
  const y = text(b)
  if (x === y) return true
  if (field === 'phone') {
    const d = x.replace(/\D/g, '')
    return d.length >= 7 && d === y.replace(/\D/g, '')
  }
  if (field === 'homeowner_name') return x.replace(/\s+/g, ' ') === y.replace(/\s+/g, ' ')
  return field === 'email' && x.toLowerCase() === y.toLowerCase()
}

/** What the rep changed on the sheet, against the pin the sheet was opened with. */
export function changedFields(pin: EditValues, form: Partial<Record<EditField, string | null>>): EditValues {
  const out: EditValues = {}
  for (const f of FIELDS) if (form[f] !== undefined && !same(f, form[f], pin[f])) out[f] = form[f] ?? ''
  return out
}

export function newEdit(input: { of: string; by: DoorOwner | null; pin: EditValues; form: Partial<Record<EditField, string | null>>; at: string }): QueuedEdit {
  const changed = changedFields(input.pin, input.form)
  const seen: QueuedEdit['seen'] = {}
  for (const f of Object.keys(changed) as EditField[]) seen[f] = [input.pin[f] ?? '']
  return { of: input.of, by: input.by, changed, seen, knocked_at: input.at, knock_disposition: input.form.disposition ?? input.pin.disposition ?? '', at: input.at, rev: 1 }
}

/** A later change of the same visit joins the one waiting: newest value per field, the first knock kept. */
export function mergeEdit(waiting: QueuedEdit, next: QueuedEdit): QueuedEdit {
  const seen: QueuedEdit['seen'] = { ...waiting.seen }
  for (const f of Object.keys(next.changed) as EditField[]) {
    // The value already waiting may have reached the server (its answer got lost), so this phone knows that one too.
    const known = [...(waiting.seen[f] ?? []), ...(waiting.changed[f] !== undefined ? [waiting.changed[f] as string] : []), ...(next.seen[f] ?? [])]
    seen[f] = Array.from(new Set(known))
  }
  return { ...waiting, changed: { ...waiting.changed, ...next.changed }, seen, at: next.at, rev: waiting.rev + 1 }
}

/** The request body of a waiting change. `now` = the phone's clock at sending: only the AGE travels, so a wrong clock does no harm. */
export function editBody(edit: QueuedEdit, now: number): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const seen: Record<string, string[]> = {}
  for (const f of Object.keys(edit.changed) as EditField[]) {
    body[EDIT_FIELDS[f]] = edit.changed[f]
    seen[EDIT_FIELDS[f]] = edit.seen[f] ?? []
  }
  return { ...body, knocked_at: edit.knocked_at, queued_edit: { age_ms: Math.max(0, now - Date.parse(edit.at)) || 0, seen, knock_disposition: edit.knock_disposition } }
}

// ─── Server ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The refusal's code when the pin is not there any more. */
export const PIN_GONE = 'PIN_GONE'

export type QueuedEditBody = { ageMs: number; seen: Record<string, string[]>; knockDisposition: string | null }

/** `queued_edit` as it arrived, or null when this is not a change that waited (an online save, the iPhone app). */
export function readQueuedEdit(raw: unknown): QueuedEditBody | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const seen: Record<string, string[]> = {}
  if (r.seen && typeof r.seen === 'object') {
    for (const [k, v] of Object.entries(r.seen)) if (Array.isArray(v)) seen[k] = v.filter((x): x is string => typeof x === 'string')
  }
  const age = Number(r.age_ms)
  return { ageMs: Number.isFinite(age) && age > 0 ? age : 0, seen, knockDisposition: text(r.knock_disposition) || null }
}

/** Their notes, then what the rep added (without repeating what both already have). */
function joinNotes(theirs: string, ours: string, seen: string[]): string {
  const base = seen.map(text).filter((s) => s && ours.startsWith(s)).sort((a, b) => b.length - a.length)[0] ?? ''
  const added = ours.slice(base.length).replace(/^[\s.,;-]+/, '').trim()
  return !added || theirs.includes(added) ? theirs : `${theirs}\n${added}`
}

/**
 * Which of the rep's values to write over the lead as it is now. `patch` holds column → value (only the changed fields are looked
 * at); the fields where someone else's newer value stays come back in `kept`.
 */
export function resolveQueuedEdit(patch: Record<string, unknown>, row: Record<string, unknown>, edit: QueuedEditBody, now = Date.now()): { patch: Record<string, unknown>; kept: string[] } {
  const out = { ...patch }
  const kept: string[] = []
  const rowSaved = Date.parse(String(row.updated_at ?? row.created_at ?? ''))
  const theirsIsNewer = Number.isFinite(rowSaved) && rowSaved > now - edit.ageMs
  for (const col of Object.values(EDIT_FIELDS)) {
    if (!(col in patch)) continue
    // The sheet shows the lead's own notes when the pin has none.
    const current = text(row[col]) || (col === 'canvass_notes' ? text(row.notes) : '')
    if (same(col, current, patch[col]) || (edit.seen[col] ?? []).some((v) => same(col, current, v))) continue
    if (col === 'canvass_notes') {
      const ours = text(patch[col])
      if (ours) out[col] = joinNotes(current, ours, edit.seen[col] ?? [])
      else {
        delete out[col]
        kept.push(col)
      }
    } else if (theirsIsNewer) {
      delete out[col]
      kept.push(col)
    }
  }
  return { patch: out, kept }
}
