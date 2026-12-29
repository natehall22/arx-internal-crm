/**
 * Trade partner papers: THE reader and writer (rules in lib/trade-papers.ts). Behind the switch `tradePapers`.
 *
 * Every write is one function: permission check inside, company-scoped, a history row (`ai_audit_log`, like Fleet). The routes, the
 * screens and any later AI tool call these. Before migration 202612290300 the columns are missing: everything here answers "not ready",
 * the screen stays hidden and scheduling is as it was. Any other read error is said, never read as "no papers".
 *
 * A W-9 carries a tax id: anyone who manages crews may add one and see that it is on file, only payroll admins and owners open it.
 */
import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeAudit } from '@/lib/ai-connector/audit'
import { findStorageObjectByRecordPrefix } from '@/lib/files/direct-upload-utils'
import { signedUploadTokenForPath } from '@/lib/files/signed-upload'
import { FILES_BUCKET, safeUploadFilename } from '@/lib/files/storage'
import { signStoredDocument } from '@/lib/files/stored-document'
import { loadOrgFeatures } from '@/lib/org-features'
import { mergeOrgSettings } from '@/lib/org-settings'
import { PAYROLL_ADMIN_ROLES } from '@/lib/payroll-admin-access'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isYmd } from '@/lib/service-plans'
import { checkStoredUpload } from '@/lib/storage-head'
import { SUBS_ADMIN_ROLES } from '@/lib/subs-access'
import { isOwnerProfile } from '@/lib/super-admin'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { isPaperKind, PAPER_LABEL, PAPER_MAX_BYTES, papersNote, papersRefusalText, type CrewPapers, type PaperFacts, type PaperFile, type PaperKind, type PapersView } from '@/lib/trade-papers'

export const TRADE_PAPERS_SETTINGS_KEY = 'tradePapers'

export type PapersActor = { id: string; org_id: string; role: string; is_super_admin?: boolean | null; active?: boolean | null }
export type PapersFail = { ok: false; status: number; error: string }
const fail = (status: number, error: string): PapersFail => ({ ok: false, status, error })

const canManage = (a: PapersActor) => a.active !== false && (SUBS_ADMIN_ROLES as readonly string[]).includes(a.role)
const canOpenW9 = (a: PapersActor) => a.active !== false && ((PAYROLL_ADMIN_ROLES as readonly string[]).includes(a.role) || isOwnerProfile(a))

const FACTS = 'id, insurance_expiry, workers_comp_expiry, license_number, license_expiry, w9_on_file, tracks_time'
type FactsRow = Omit<PaperFacts, 'ours'> & { id: string; company_name?: string | null; tracks_time?: boolean | null }

type DbError = { code?: string; message?: string } | null | undefined
/** The database update has not run yet (its columns or its table are not there). */
const notReady = (e: DbError) => isMissingTable(e) || isMissingColumn(e, 'workers_comp_expiry') || isMissingColumn(e, 'license_expiry')

const factsOf = (r: FactsRow): PaperFacts => ({
  insurance_expiry: r.insurance_expiry ?? null,
  workers_comp_expiry: r.workers_comp_expiry ?? null,
  license_number: r.license_number ?? null,
  license_expiry: r.license_expiry ?? null,
  w9_on_file: r.w9_on_file === true,
  ours: r.tracks_time === true,
})

const isOn = async (admin: SupabaseClient, orgId: string) => (await loadOrgFeatures(admin, orgId)).tradePapers

/** The owner's setting "do not schedule a crew with out-of-date papers" (off unless saved on). Throws when it cannot be read. */
async function blocksExpired(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { data, error } = await admin.from('orgs').select('trade_papers:settings->tradePapers').eq('id', orgId).maybeSingle()
  if (error) throw error
  return (data as { trade_papers?: { blockExpired?: unknown } | null } | null)?.trade_papers?.blockExpired === true
}

async function audit(admin: SupabaseClient, a: PapersActor, tool: string, ids: string[], detail: string) {
  await writeAudit(admin, { orgId: a.org_id, userId: a.id, clientId: null, tool, recordIds: ids, result: 'ok', detail }).catch((e) => console.error('[trade-papers] history not written', tool, e))
}

/** Everything the papers screen shows. `{ on: false }` = switched off, or the database update has not run. */
export async function loadPapersView(admin: SupabaseClient, a: PapersActor): Promise<{ ok: true; view: PapersView } | PapersFail> {
  if (!canManage(a)) return fail(403, 'Forbidden')
  if (!(await isOn(admin, a.org_id))) return { ok: true, view: { on: false } }
  const db = orgDb(admin, a.org_id)
  const [subs, papers] = await Promise.all([
    db.from('sub_contractors').select(`${FACTS}, company_name`).order('company_name'),
    db.from('sub_contractor_papers').select('id, sub_contractor_id, kind, filename, created_at, uploaded_by').is('removed_at', null).order('created_at', { ascending: false }),
  ])
  if (notReady(subs.error) || notReady(papers.error)) return { ok: true, view: { on: false } }
  if (subs.error || papers.error) {
    console.error('[trade-papers] read failed', subs.error ?? papers.error)
    return fail(503, 'Could not load the papers. Try again.')
  }
  type P = { id: string; sub_contractor_id: string; kind: PaperKind; filename: string; created_at: string; uploaded_by: string | null }
  const rows = (papers.data ?? []) as P[]
  const people = Array.from(new Set(rows.map((p) => p.uploaded_by).filter(Boolean))) as string[]
  const names = people.length ? await db.from('users').select('id, full_name').in('id', people) : { data: [] }
  const nameOf = new Map(((names.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]))
  const files = new Map<string, PaperFile[]>()
  for (const p of rows) {
    const list = files.get(p.sub_contractor_id) ?? []
    list.push({ id: p.id, kind: p.kind, filename: p.filename, created_at: p.created_at, by: (p.uploaded_by && nameOf.get(p.uploaded_by)) || null, canOpen: p.kind !== 'w9' || canOpenW9(a) })
    files.set(p.sub_contractor_id, list)
  }
  let block: boolean
  try {
    block = await blocksExpired(admin, a.org_id)
  } catch {
    return fail(503, 'Could not load the papers. Try again.')
  }
  return {
    ok: true,
    view: {
      on: true,
      today: await orgTodayYmd(admin, a.org_id),
      rows: ((subs.data ?? []) as FactsRow[]).map((r) => ({ ...factsOf(r), id: r.id, name: r.company_name ?? 'Crew', files: files.get(r.id) ?? [] })),
      block,
      canSetBlock: isOwnerProfile(a),
    },
  }
}

/** This company's trade partner, for a write. */
async function loadSub(admin: SupabaseClient, a: PapersActor, subId: unknown): Promise<{ ok: true; row: FactsRow } | PapersFail> {
  if (!canManage(a)) return fail(403, 'Forbidden')
  if (!(await isOn(admin, a.org_id))) return fail(403, 'Trade partner papers are turned off for this company')
  if (!isUuid(subId)) return fail(404, 'Not found')
  const { data, error } = await orgDb(admin, a.org_id).from('sub_contractors').select(`${FACTS}, company_name`).eq('id', subId).maybeSingle()
  if (notReady(error)) return fail(503, 'Papers are not switched on yet (database update pending).')
  if (error) return fail(503, 'Could not read this record. Try again.')
  return data ? { ok: true, row: data as FactsRow } : fail(404, 'Not found')
}

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

const DATE_FIELDS = ['insurance_expiry', 'workers_comp_expiry', 'license_expiry'] as const
const FIELD_LABEL = { insurance_expiry: 'Insurance to', workers_comp_expiry: 'Workers’ comp to', license_expiry: 'License to', license_number: 'License number', w9_on_file: 'W-9 on file' } as const  // roofing-ok: a crew's own liability insurance, not a homeowner's claim
type Field = keyof typeof FIELD_LABEL

/** Save the dates, the license number and the W-9 mark. Only the fields sent change; the same save twice writes once. */
export async function savePapers(admin: SupabaseClient, a: PapersActor, subId: unknown, input: Record<string, unknown> | null): Promise<{ ok: true; changed: boolean } | PapersFail> {
  const sub = await loadSub(admin, a, subId)
  if (!sub.ok) return sub
  const body = input ?? {}
  const set: Partial<Record<Field, string | boolean | null>> = {}
  for (const f of DATE_FIELDS) {
    if (!(f in body)) continue
    const v = body[f] === '' ? null : body[f]
    if (v !== null && (!isYmd(v) || v < '2000-01-01' || v > '2100-12-31')) return fail(400, `${FIELD_LABEL[f]}: pick a real date`)
    set[f] = v as string | null
  }
  if ('license_number' in body) {
    const v = body.license_number
    if (v !== null && typeof v !== 'string') return fail(400, 'License number must be text')
    set.license_number = v?.replace(/\s+/g, ' ').trim().slice(0, 80) || null
  }
  if ('w9_on_file' in body) {
    if (typeof body.w9_on_file !== 'boolean') return fail(400, 'W-9 on file must be yes or no')
    set.w9_on_file = body.w9_on_file
  }
  const before = factsOf(sub.row)
  const changed = (Object.keys(set) as Field[]).filter((f) => set[f] !== before[f])
  if (!changed.length) return { ok: true, changed: false }
  const { data, error } = await orgDb(admin, a.org_id).from('sub_contractors').update(Object.fromEntries(changed.map((f) => [f, set[f]]))).eq('id', sub.row.id).select('id')
  if (error || !(data ?? []).length) {
    if (error) console.error('[trade-papers] save failed', error.message)
    return fail(500, 'Could not save. Try again.')
  }
  const say = (v: unknown) => (v === true ? 'yes' : v === false ? 'no' : v ? String(v) : 'blank')
  await audit(admin, a, 'trade_papers.save', [sub.row.id], changed.map((f) => `${FIELD_LABEL[f]}: ${say(before[f])} → ${say(set[f])}`).join('; '))
  return { ok: true, changed: true }
}

const folder = (orgId: string, subId: string) => `${orgId}/trade-partners/${subId}/papers`

/** Step 1 of an upload: an id and a one-time upload slot. Nothing is recorded yet. */
export async function startPaperUpload(admin: SupabaseClient, a: PapersActor, subId: unknown, input: { kind?: unknown; filename?: unknown; size?: unknown } | null): Promise<{ ok: true; paperId: string; bucket: string; storagePath: string; token: string } | PapersFail> {
  const sub = await loadSub(admin, a, subId)
  if (!sub.ok) return sub
  if (!isPaperKind(input?.kind)) return fail(400, 'Say which paper this is')
  if (typeof input?.size === 'number' && input.size > PAPER_MAX_BYTES) return fail(400, 'That file is over 20 MB. Pick a smaller one.')
  const paperId = randomUUID()
  const storagePath = `${folder(a.org_id, sub.row.id)}/${paperId}_${safeUploadFilename(typeof input?.filename === 'string' ? input.filename : '', input.kind)}`
  const t = await signedUploadTokenForPath(admin, FILES_BUCKET, storagePath)
  if ('error' in t) return fail(500, 'Could not start the upload. Try again.')
  return { ok: true, paperId, bucket: FILES_BUCKET, storagePath, token: t.token }
}

/** Step 2: the file is in storage. Checked by its own bytes (a PDF or a picture), then recorded. The same call twice records once. */
export async function finishPaperUpload(admin: SupabaseClient, a: PapersActor, subId: unknown, input: { kind?: unknown; paperId?: unknown } | null): Promise<{ ok: true } | PapersFail> {
  const sub = await loadSub(admin, a, subId)
  if (!sub.ok) return sub
  const kind = input?.kind
  if (!isPaperKind(kind) || !isUuid(input?.paperId)) return fail(400, 'Say which paper this is')
  const paperId = input.paperId
  const db = orgDb(admin, a.org_id)
  const markW9 = async () => {
    if (kind !== 'w9' || sub.row.w9_on_file === true) return true
    const { error } = await db.from('sub_contractors').update({ w9_on_file: true }).eq('id', sub.row.id)
    return !error
  }
  const W9_NOT_MARKED = 'The file is saved, but “W-9 on file” could not be checked. Check it and save.'
  const had = await db.from('sub_contractor_papers').select('id, sub_contractor_id, removed_at').eq('id', paperId).maybeSingle()
  if (had.error) return fail(503, 'Could not check the file. Try again.')
  const was = had.data as { sub_contractor_id: string; removed_at: string | null } | null
  if (was) {
    if (was.sub_contractor_id !== sub.row.id) return fail(404, 'Not found')
    // A late retry of a file someone has since taken off the list changes nothing.
    return was.removed_at || (await markW9()) ? { ok: true } : fail(500, W9_NOT_MARKED)
  }

  const found = await findStorageObjectByRecordPrefix(admin, FILES_BUCKET, folder(a.org_id, sub.row.id), paperId)
  if (!found) return fail(400, 'The file did not arrive. Try uploading it again.')
  const content = (found.size ?? 0) > PAPER_MAX_BYTES ? ({ ok: false, reason: 'refused' } as const) : await checkStoredUpload(admin, FILES_BUCKET, found.storagePath, 'photo_or_pdf')
  if (!content.ok) {
    if (content.reason === 'unreadable') return fail(503, 'Could not check the file. Try again.')
    await admin.storage.from(FILES_BUCKET).remove([found.storagePath])
    return fail(400, 'Use a PDF or a picture, up to 20 MB.')
  }
  const { error } = await db.from('sub_contractor_papers').insert({ id: paperId, sub_contractor_id: sub.row.id, kind, storage_path: found.storagePath, filename: found.displayFilename.slice(0, 200), mime_type: content.mime, file_size: found.size, uploaded_by: a.id })
  // 23505 = the same finish landed a moment earlier: that one recorded it.
  if (error && error.code !== '23505') {
    console.error('[trade-papers] file not recorded', error.message)
    return fail(500, 'Could not save the file. Try again.')
  }
  if (!error) await audit(admin, a, 'trade_papers.add_file', [sub.row.id, paperId], `${PAPER_LABEL[kind]}: ${found.displayFilename}`)
  return (await markW9()) ? { ok: true } : fail(500, W9_NOT_MARKED)
}

/** Take a file off the list (kept in the database and in storage). The last W-9 file going also clears "W-9 on file". */
export async function removePaper(admin: SupabaseClient, a: PapersActor, subId: unknown, paperId: unknown): Promise<{ ok: true } | PapersFail> {
  const sub = await loadSub(admin, a, subId)
  if (!sub.ok) return sub
  if (!isUuid(paperId)) return fail(404, 'Not found')
  const db = orgDb(admin, a.org_id)
  const { data, error } = await db.from('sub_contractor_papers').update({ removed_at: new Date().toISOString(), removed_by: a.id }).eq('id', paperId).eq('sub_contractor_id', sub.row.id).is('removed_at', null).select('id, kind, filename')
  if (error) return fail(500, 'Could not remove it. Try again.')
  const gone = ((data ?? []) as Array<{ kind: PaperKind; filename: string }>)[0]
  if (!gone) return { ok: true } // already off the list (a second tap)
  await audit(admin, a, 'trade_papers.remove_file', [sub.row.id, paperId], `${PAPER_LABEL[gone.kind]}: ${gone.filename}`)
  if (gone.kind === 'w9') {
    const left = await db.from('sub_contractor_papers').select('id').eq('sub_contractor_id', sub.row.id).eq('kind', 'w9').is('removed_at', null).limit(1)
    if (!left.error && !(left.data ?? []).length) {
      const { error: markError } = await db.from('sub_contractors').update({ w9_on_file: false }).eq('id', sub.row.id)
      if (markError) return fail(500, 'The file is off the list, but “W-9 on file” is still checked. Uncheck it and save.')
    }
  }
  return { ok: true }
}

/** A link to one file that works for five minutes. */
export async function paperUrl(admin: SupabaseClient, a: PapersActor, subId: unknown, paperId: unknown): Promise<{ ok: true; url: string } | PapersFail> {
  const sub = await loadSub(admin, a, subId)
  if (!sub.ok) return sub
  if (!isUuid(paperId)) return fail(404, 'Not found')
  const { data, error } = await orgDb(admin, a.org_id).from('sub_contractor_papers').select('kind, storage_path').eq('id', paperId).eq('sub_contractor_id', sub.row.id).is('removed_at', null).maybeSingle()
  if (error) return fail(503, 'Could not open the file. Try again.')
  const row = data as { kind: PaperKind; storage_path: string } | null
  if (!row) return fail(404, 'Not found')
  if (row.kind === 'w9' && !canOpenW9(a)) return fail(403, 'Only an owner, an admin or operations can open a W-9.')
  const url = await signStoredDocument(admin, a.org_id, row.storage_path, 300)
  return url ? { ok: true, url } : fail(503, 'Could not open the file. Try again.')
}

/** Owners: stop crews with out-of-date papers from being scheduled (default off: warn only). */
export async function setPapersBlock(admin: SupabaseClient, a: PapersActor, on: unknown): Promise<{ ok: true } | PapersFail> {
  if (!isOwnerProfile(a)) return fail(403, 'Only an owner can change this')
  if (typeof on !== 'boolean') return fail(400, 'Must be on or off')
  const { error } = await mergeOrgSettings(admin, a.org_id, { blockExpired: on }, { path: [TRADE_PAPERS_SETTINGS_KEY] })
  if (error) return fail(500, 'Could not save. Try again.')
  await audit(admin, a, 'trade_papers.block', [], on ? 'Scheduling stops on out-of-date papers' : 'Scheduling only warns')
  return { ok: true }
}

/* ---- Scheduling ------------------------------------------------------------------------------------------------------------- */

/**
 * Adds each crew's paper dates for the schedule screens' warnings (`papersNote`). Switch off or update not run: the same rows, untouched.
 * A read that failed marks every crew 'unread', so the screen says it could not check.
 */
export async function withCrewPapers<T extends { id: string }>(admin: SupabaseClient, orgId: string, subs: T[]): Promise<Array<T & { papers?: CrewPapers }>> {
  if (!subs.length || !(await isOn(admin, orgId))) return subs
  const { data, error } = await orgDb(admin, orgId).from('sub_contractors').select('id, insurance_expiry, workers_comp_expiry, license_expiry, tracks_time').in('id', subs.map((s) => s.id))
  if (notReady(error)) return subs
  if (error) {
    console.error('[trade-papers] crews not read', error.message)
    return subs.map((s) => ({ ...s, papers: 'unread' as const }))
  }
  const by = new Map(((data ?? []) as FactsRow[]).map((r) => [r.id, r]))
  return subs.map((s) => {
    const r = by.get(s.id)
    return r ? { ...s, papers: { insurance_expiry: r.insurance_expiry ?? null, workers_comp_expiry: r.workers_comp_expiry ?? null, license_expiry: r.license_expiry ?? null, ours: r.tracks_time === true } } : s
  })
}

/** The warning for one crew on work that ends on `lastDay`, or null. */
export async function crewPapersNote(admin: SupabaseClient, orgId: string, sub: { id: string; name: string }, lastDay: string): Promise<string | null> {
  const [crew] = await withCrewPapers(admin, orgId, [{ id: sub.id }])
  return papersNote(sub.name, crew.papers, lastDay)
}

/**
 * The owner's block, for the writers that put a crew on work: a refusal, or null (setting off, papers fine, nothing on file).
 * `lastDayOf` is asked only when the block is on (null = this save does not put the crew on new work).
 */
export async function papersRefusal(admin: SupabaseClient, orgId: string, subId: string, lastDayOf: () => Promise<string | null>): Promise<PapersFail | null> {
  if (!(await isOn(admin, orgId))) return null
  try {
    if (!(await blocksExpired(admin, orgId))) return null
    const lastDay = await lastDayOf()
    if (!lastDay) return null
    const { data, error } = await orgDb(admin, orgId).from('sub_contractors').select('company_name').eq('id', subId).maybeSingle()
    if (error) throw error
    if (!data) return null // not this company's: the writer itself says so
    const [crew] = await withCrewPapers(admin, orgId, [{ id: subId }])
    if (crew.papers === 'unread') throw new Error('papers not read')
    const note = papersNote((data as { company_name?: string | null }).company_name || 'This crew', crew.papers, lastDay)
    return note ? fail(409, papersRefusalText(note)) : null
  } catch (e) {
    console.error('[trade-papers] block not checked', e)
    return fail(503, 'Could not check this crew’s papers. Try again.')
  }
}
