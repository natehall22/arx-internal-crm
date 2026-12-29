import type { SupabaseClient } from '@supabase/supabase-js'

import { isCostFile } from '@/lib/files/cost-files'
import { FILES_BUCKET } from '@/lib/files/storage'
import { pathInOrg } from '@/lib/files/storage-path-guard'
import { orgDb } from '@/lib/supabase/org-db'
import { crewAccessClosedMany, crewAccessClosedNow } from '@/lib/crew-access-window'

/**
 * Drawings (2026-12-22, Nathan): a builder's drawings, permit set and as-builts live in the EXISTING job Files
 * (`documents`, bucket `project-files`) as three more categories. A new revision is the existing Replace Version (a
 * new `documents` row, the old one `superseded`), so only the current version is "the" drawing. Never "Plans": that
 * word already means service plans and pay plans. No new table, no feature switch: every company has the categories.
 */

/** Every job document category, in the order the upload picker lists them. ONE list (the picker and the labels read it). */
export const JOB_DOCUMENT_CATEGORIES = [
  { value: 'misc', label: 'Misc' },
  { value: 'drawings', label: 'Drawings' },
  { value: 'permit_set', label: 'Permit set' },
  { value: 'as_built', label: 'As-built' },
  { value: 'contract', label: 'Contract' },
  { value: 'change_order', label: 'Change Order' },
  { value: 'permit', label: 'Permit' },
  { value: 'invoice', label: 'Invoice' },
  { value: 'warranty', label: 'Warranty' },
] as const

/** The drawing categories (revision date + note on a new version, never shrunk). */
export const DRAWING_CATEGORIES = ['drawings', 'permit_set', 'as_built'] as const
/** What crews and trade partners see on their phone: the current Drawings and Permit set (as-builts are the office's record). */
export const CREW_DRAWING_CATEGORIES = ['drawings', 'permit_set'] as const

export function isDrawingCategory(category: string | null | undefined): boolean {
  return !!category && (DRAWING_CATEGORIES as readonly string[]).includes(category)
}

/** "permit_set" -> "Permit set"; an unknown stored value (older uploads, other writers) shows as typed. */
export function documentCategoryLabel(category: string | null | undefined): string {
  if (!category) return 'Misc'
  return JOB_DOCUMENT_CATEGORIES.find((c) => c.value === category)?.label ?? (category === 'completion_certificate' ? 'Completion certificate' : category)
}

// ---- Revision date + note (stored in documents.version_note; no schema change) ------------------------------------

const REV_RE = /^Rev (\d{4}-\d{2}-\d{2})(?: · ([\s\S]*))?$/
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
export const REVISION_NOTE_MAX = 200

/**
 * The one writer of a revision's `version_note`: "Rev 2026-12-20 · Moved the garage door". A missing or malformed date
 * stores the note alone (or nothing). Read back only with `parseRevisionNote`.
 */
export function revisionVersionNote(input: { date?: unknown; note?: unknown }): string | null {
  const date = typeof input.date === 'string' && YMD_RE.test(input.date.trim()) && !Number.isNaN(Date.parse(`${input.date.trim()}T12:00:00Z`)) ? input.date.trim() : null
  const note = typeof input.note === 'string' ? input.note.replace(/\s+/g, ' ').trim().slice(0, REVISION_NOTE_MAX) : ''
  if (date) return note ? `Rev ${date} · ${note}` : `Rev ${date}`
  return note || null
}

/** Pure: a stored `version_note` -> its revision date (yyyy-MM-dd, a calendar day) and note. Any other text is the note. */
export function parseRevisionNote(versionNote: string | null | undefined): { date: string | null; note: string | null } {
  if (!versionNote) return { date: null, note: null }
  const m = REV_RE.exec(versionNote)
  if (!m) return { date: null, note: versionNote }
  return { date: m[1], note: m[2]?.trim() || null }
}

// ---- Current version vs history ------------------------------------------------------------------------------------

export type VersionedDoc = { id: string; status: string; version: number; parent_document_id?: string | null }

/**
 * Pure: the job Files list as current documents, each with its older versions newest first (walked through
 * `parent_document_id`). A superseded row no current document reaches (its newer version was removed, or fell off the
 * list) stays its own row, so nothing that was listed before disappears.
 */
export function groupDocumentVersions<T extends VersionedDoc>(docs: T[]): Array<{ current: T; history: T[] }> {
  const byId = new Map(docs.map((d) => [d.id, d]))
  const used = new Set<string>()
  const groups: Array<{ current: T; history: T[] }> = []
  for (const d of docs) {
    if (d.status === 'superseded') continue
    used.add(d.id)
    const history: T[] = []
    let parentId = d.parent_document_id ?? null
    const seen = new Set<string>([d.id])
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId)
      const p = byId.get(parentId)
      if (!p || p.status !== 'superseded') break
      history.push(p)
      used.add(p.id)
      parentId = p.parent_document_id ?? null
    }
    history.sort((a, b) => b.version - a.version)
    groups.push({ current: d, history })
  }
  for (const d of docs) if (!used.has(d.id)) groups.push({ current: d, history: [] })
  return groups
}

/** Marked replaced, but nothing in the list came after it: its new version was never saved (or was removed). It can be replaced like a current one. */
export function hasNoNewerVersion(doc: VersionedDoc, docs: readonly VersionedDoc[]): boolean {
  return doc.status === 'superseded' && !docs.some((d) => d.parent_document_id === doc.id)
}

// ---- Crews and trade partners (no money, current versions only, their own job and company) --------------------------

/** What a crew phone or a trade partner gets per drawing: never a price, a note or who uploaded it. */
export type CrewDrawing = { id: string; title: string; category: string; categoryLabel: string; version: number; revisionDate: string | null }

type DocRow = { id: string; job_id: string; title: string | null; filename: string; category: string; version: number; version_note: string | null; storage_path: string }

function toCrewDrawing(r: DocRow): CrewDrawing {
  return { id: r.id, title: r.title || r.filename, category: r.category, categoryLabel: documentCategoryLabel(r.category), version: r.version, revisionDate: parseRevisionNote(r.version_note).date }
}

/**
 * The current Drawings and Permit set of these jobs, by job id (job ids must come from the caller's own, already
 * checked list: a crew's stops, the sub's assigned job). One company only (orgDb). A failed read throws.
 */
export async function loadCurrentCrewDrawings(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Record<string, CrewDrawing[]>> {
  const ids = Array.from(new Set(jobIds.filter(Boolean))).slice(0, 100)
  if (ids.length === 0) return {}
  // A finished or cancelled job lists nothing: THE crew / sub rule, with the company's grace hours (lib/crew-link.ts crewAccessClosed; KR-130).
  const { data: jobs, error: jobErr } = await orgDb(admin, orgId).from('production_jobs').select('id, status, completed_at, cancelled_at').in('id', ids)
  if (jobErr) throw jobErr
  const jobRows = (jobs ?? []) as Array<{ id: string; status: string | null; completed_at: string | null; cancelled_at: string | null }>
  const closed = await crewAccessClosedMany(admin, orgId, jobRows.map((j) => jobAccessRow(j)))
  const openIds = jobRows.filter((_, i) => !closed[i]).map((j) => j.id)
  if (openIds.length === 0) return {}
  const { data, error } = await orgDb(admin, orgId)
    .from('documents')
    .select('id, job_id, title, filename, category, version, version_note, storage_path')
    .in('job_id', openIds)
    .in('category', CREW_DRAWING_CATEGORIES as unknown as string[])
    .eq('status', 'active')
    .is('deleted_at', null)
    .order('category', { ascending: true })
    .order('updated_at', { ascending: false })
  if (error) throw error
  const out: Record<string, CrewDrawing[]> = {}
  for (const r of (data ?? []) as DocRow[]) if (!isCostFile(r)) (out[r.job_id] ??= []).push(toCrewDrawing(r))
  return out
}

/** A job row as the crew / sub access rule reads it. */
const jobAccessRow = (j: { status: string | null; completed_at?: string | null; cancelled_at: string | null }) => ({ jobStatus: j.status, jobCompletedAt: j.completed_at ?? null, jobCancelledAt: j.cancelled_at })

/**
 * A short signed link to ONE current crew drawing of this job in this company, or null (not found, an older version,
 * not a crew category, removed, or the job is closed). The caller has already proved the job is the crew's / sub's.
 */
export async function signCrewDrawing(admin: SupabaseClient, orgId: string, jobId: string, documentId: string): Promise<string | null> {
  const db = orgDb(admin, orgId)
  const { data: job, error: jobErr } = await db.from('production_jobs').select('id, status, completed_at, cancelled_at').eq('id', jobId).maybeSingle()
  const j = job as { status: string | null; completed_at: string | null; cancelled_at: string | null } | null
  if (jobErr || !j || (await crewAccessClosedNow(admin, orgId, jobAccessRow(j)))) return null
  const { data: doc, error } = await db
    .from('documents')
    .select('id, storage_path, category, status')
    .eq('id', documentId)
    .eq('job_id', jobId)
    .eq('status', 'active')
    .in('category', CREW_DRAWING_CATEGORIES as unknown as string[])
    .is('deleted_at', null)
    .maybeSingle()
  // The stored path must sit in this company's folder (a row's storage_path can be edited; never sign another company's file).
  if (error || !doc || isCostFile(doc) || !pathInOrg(doc.storage_path, orgId)) return null
  const { data: signed, error: signErr } = await admin.storage.from(FILES_BUCKET).createSignedUrl(doc.storage_path, 60 * 10)
  if (signErr || !signed?.signedUrl) return null
  return signed.signedUrl
}
