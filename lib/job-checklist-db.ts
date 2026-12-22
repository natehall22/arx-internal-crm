/**
 * Server side of a job's checklist (rules: lib/job-checklist.ts). Server only.
 *
 * ONE writer: {@link applyJobChecklistAction} (tick / untick, add an item, a photo that ticks its item, the super's sign-off). Every
 * write is company-scoped, compare-and-set on `production_jobs.updated_at` (two phones and the office at once: re-read and apply on
 * top), idempotent (ticking what is ticked, adding what is there and signing what is signed change nothing — an offline replay is
 * safe) and leaves one job History line (`recordJobChanges`, source `checklist`). Callers check WHO first: the crew day route (the
 * link's own crew, a job on its stops today or yesterday), the office route (job board + jobs:edit), the crew photo link (its own job).
 *
 * Before migration 202612220020 the column is missing: reads answer `ready: false` (every screen hides the checklist) and writes 503.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { buildCustomerDocumentStoragePath, buildJobDocumentStoragePath, FILES_BUCKET } from '@/lib/files/storage'
import { newDocumentInsert } from '@/lib/files/documents'
import { recordJobChanges } from '@/lib/job-changes'
import {
  addJobChecklistItem,
  checklistBlocker,
  checklistKeyOfPhotoTag,
  itemKind,
  jobChecklistOf,
  jobChecklistStart,
  readChecklistTemplates,
  signChecklistItem,
  tapJobChecklist,
  CHECKLIST_PHOTO_TAG_PREFIX,
  type ChecklistChange,
  type ChecklistItem,
  type ChecklistRefusal,
  type ChecklistRow,
  type TemplateItem,
} from '@/lib/job-checklist'
import { checklistKey } from '@/lib/visit-checklist'
import { loadOrgTrades } from '@/lib/org-trades'
import { getDocumentBrand } from '@/lib/org-brand'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { formatDateTimeInTimezone } from '@/lib/timezone'
import { createHash } from 'crypto'

export const CHECKLIST_COLUMN = 'job_checklist'

type JobRow = { id: string; status: string | null; updated_at: string; job_type: string | null; job_checklist: unknown; customer_id: string | null; job_number?: string | null; address_text?: string | null }

export type JobChecklistView = { ready: true; started: boolean; items: ChecklistRow[] } | { ready: false }

/** The company's templates (trade slug → items). A failed read = none (a job then starts empty; nothing is written from it). */
export async function loadJobChecklistTemplates(admin: SupabaseClient, orgId: string): Promise<Record<string, TemplateItem[]>> {
  const { data, error } = await admin.from('orgs').select('jc:settings->jobChecklists').eq('id', orgId).maybeSingle()
  if (error) {
    console.error('[job-checklist] templates read failed', error.message)
    return {}
  }
  return readChecklistTemplates((data as { jc?: unknown } | null)?.jc)
}

/** Each job's trades (its crews' types of work, not cancelled), in the company's trade order; else its own job_type when that is a trade. */
async function jobTrades(admin: SupabaseClient, orgId: string, jobs: Array<Pick<JobRow, 'id' | 'job_type'>>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  if (jobs.length === 0) return out
  const [{ data }, trades] = await Promise.all([
    orgDb(admin, orgId).from('work_orders').select('job_id, trade, status').in('job_id', jobs.map((j) => j.id)).not('trade', 'is', null),
    loadOrgTrades(admin, orgId),
  ])
  const order = new Map(trades.map((t) => [t.slug, t.sort]))
  for (const r of (data ?? []) as Array<{ job_id: string | null; trade: string | null; status: string | null }>) {
    if (!r.job_id || !r.trade || r.status === 'cancelled') continue
    const list = (out[r.job_id] ??= [])
    if (!list.includes(r.trade)) list.push(r.trade)
  }
  for (const j of jobs) {
    const list = out[j.id] ?? []
    if (list.length === 0 && j.job_type && order.has(j.job_type)) list.push(j.job_type)
    out[j.id] = list.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
  }
  return out
}

/** Which items of these jobs have their photo (`photos.photo_tag` = `checklist:<item>`), by job id. */
async function checklistPhotoKeys(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Record<string, Set<string>>> {
  const out: Record<string, Set<string>> = {}
  if (jobIds.length === 0) return out
  const { data, error } = await orgDb(admin, orgId).from('photos').select('job_id, photo_tag').in('job_id', jobIds).like('photo_tag', `${CHECKLIST_PHOTO_TAG_PREFIX}%`).is('deleted_at', null).limit(2000)
  if (error) throw error
  for (const r of (data ?? []) as Array<{ job_id: string; photo_tag: string | null }>) {
    const key = checklistKeyOfPhotoTag(r.photo_tag)
    if (key) (out[r.job_id] ??= new Set()).add(key)
  }
  return out
}

const withPhotos = (items: ChecklistItem[], keys: Set<string> | undefined): ChecklistRow[] =>
  items.map((c) => (itemKind(c) === 'photo' ? { ...c, hasPhoto: !!keys?.has(checklistKey(c.label)) } : c))

/**
 * The checklists of several jobs of one company (the crew day page: its stops' jobs). Null = the database update is not in (hide it).
 * A job with no items is left out (nothing to show, nothing locked).
 */
export async function loadJobChecklists(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Record<string, ChecklistRow[]> | null> {
  const ids = Array.from(new Set(jobIds)).slice(0, 100)
  if (ids.length === 0) return {}
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select(`id, job_type, ${CHECKLIST_COLUMN}`).in('id', ids)
  if (error) {
    if (isMissingColumn(error, CHECKLIST_COLUMN)) return null
    throw error
  }
  const rows = (data ?? []) as Array<Pick<JobRow, 'id' | 'job_type' | 'job_checklist'>>
  const unstarted = rows.filter((r) => r.job_checklist == null)
  const [templates, trades, photos] = await Promise.all([
    unstarted.length ? loadJobChecklistTemplates(admin, orgId) : Promise.resolve({} as Record<string, TemplateItem[]>),
    unstarted.length ? jobTrades(admin, orgId, unstarted) : Promise.resolve({} as Record<string, string[]>),
    checklistPhotoKeys(admin, orgId, rows.map((r) => r.id)),
  ])
  const out: Record<string, ChecklistRow[]> = {}
  for (const r of rows) {
    const { items } = jobChecklistOf(r.job_checklist, jobChecklistStart(templates, trades[r.id] ?? []))
    if (items.length) out[r.id] = withPhotos(items, photos[r.id])
  }
  return out
}

/** One job's checklist (the office panel). The job was already loaded in this company by the caller. */
export async function loadJobChecklist(admin: SupabaseClient, orgId: string, jobId: string): Promise<JobChecklistView> {
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select(`id, job_type, ${CHECKLIST_COLUMN}`).eq('id', jobId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, CHECKLIST_COLUMN)) return { ready: false }
    throw error
  }
  const row = data as Pick<JobRow, 'id' | 'job_type' | 'job_checklist'> | null
  if (!row) return { ready: true, started: false, items: [] }
  const started = row.job_checklist != null
  const start = started ? [] : jobChecklistStart(await loadJobChecklistTemplates(admin, orgId), (await jobTrades(admin, orgId, [row]))[row.id] ?? [])
  const { items } = jobChecklistOf(row.job_checklist, start)
  const photos = await checklistPhotoKeys(admin, orgId, [jobId])
  return { ready: true, started, items: withPhotos(items, photos[jobId]) }
}

/** Is the column there (the office board's Checklist tab and Settings card show only then)? A read error other than "missing" = no. */
export async function jobChecklistsReady(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { error } = await orgDb(admin, orgId).from('production_jobs').select(`id, ${CHECKLIST_COLUMN}`).limit(1)
  if (error && !isMissingColumn(error, CHECKLIST_COLUMN)) console.error('[job-checklist] ready check failed', error.message)
  return !error
}

/**
 * "Mark done" on the crew phone (the stop Done route): the words that refuse it while an item is open, else null. Before the migration
 * there is no checklist (null). A read error answers `unknown` so the caller can ask the phone to try again.
 */
export async function jobChecklistLock(admin: SupabaseClient, orgId: string, jobId: string): Promise<string | null | 'unknown'> {
  try {
    const lists = await loadJobChecklists(admin, orgId, [jobId])
    if (!lists) return null
    return checklistBlocker(lists[jobId] ?? [])
  } catch (e) {
    console.error('[job-checklist] lock read failed', jobId, e instanceof Error ? e.message : e)
    return 'unknown'
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The ONE writer
// ---------------------------------------------------------------------------------------------------------------------

export type ChecklistActor = { kind: 'crew'; name: string } | { kind: 'user'; userId: string; name: string }

export type ChecklistAction =
  | { type: 'tick'; label: unknown; done: unknown }
  | { type: 'add'; label: unknown; kind?: unknown }
  /** A crew photo tagged `checklist:<key>` reached the job: tick that photo item. */
  | { type: 'photo'; key: string }
  | { type: 'signoff'; label: unknown; name: string; at: string; ref?: string }

export type ChecklistWrite = { ok: true; items: ChecklistRow[]; changed: boolean } | ChecklistRefusal | { ok: false; status: 503; error: string }

const TRIES = 4
const NOT_READY = { ok: false as const, status: 503 as const, error: 'Checklists turn on once the database update for them is applied' }

const doneWord = (done: boolean) => (done ? 'Done' : 'Not done')

export async function applyJobChecklistAction(
  admin: SupabaseClient,
  a: { orgId: string; jobId: string; actor: ChecklistActor; action: ChecklistAction; now?: Date }
): Promise<ChecklistWrite> {
  const db = orgDb(admin, a.orgId)
  const at = (a.now ?? new Date()).toISOString()
  let start: ChecklistItem[] | null = null
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { data, error } = await db.from('production_jobs').select(`id, status, updated_at, job_type, ${CHECKLIST_COLUMN}`).eq('id', a.jobId).maybeSingle()
    if (error) {
      if (isMissingColumn(error, CHECKLIST_COLUMN)) return NOT_READY
      console.error('[job-checklist] read failed', error.message)
      return { ok: false, status: 503, error: 'Could not read the checklist. Try again.' }
    }
    const row = data as JobRow | null
    if (!row) return { ok: false, status: 404, error: 'Job not found' }
    if (row.status === 'cancelled') return { ok: false, status: 409, error: 'This job was cancelled' }
    if (row.job_checklist == null && start === null) start = jobChecklistStart(await loadJobChecklistTemplates(admin, a.orgId), (await jobTrades(admin, a.orgId, [row]))[row.id] ?? [])
    const { items } = jobChecklistOf(row.job_checklist, start ?? [])
    const photoKeys = (await checklistPhotoKeys(admin, a.orgId, [a.jobId]).catch(() => ({}) as Record<string, Set<string>>))[a.jobId]
    const res = decide(items, a.action, { by: a.actor.name, at, office: a.actor.kind === 'user', photoKeys })
    if (!res.ok) return res
    if (!res.changed) return { ok: true, items: withPhotos(res.value, photoKeys), changed: false }
    const { data: saved, error: saveErr } = await db.from('production_jobs').update({ [CHECKLIST_COLUMN]: res.value }).eq('id', a.jobId).eq('updated_at', row.updated_at).select('id')
    if (saveErr) {
      if (isMissingColumn(saveErr, CHECKLIST_COLUMN)) return NOT_READY
      console.error('[job-checklist] save failed', saveErr.message)
      return { ok: false, status: 503, error: 'Could not save that. Try again.' }
    }
    if (saved && saved.length > 0) {
      if (checklistBlocker(items) !== null && checklistBlocker(res.value) === null) await completeWaitingTrades(admin, a.orgId, a.jobId)
      await recordJobChanges(admin, a.orgId, a.jobId, a.actor.kind === 'user' ? a.actor.userId : null, 'checklist', historyLines(a.action, res, items), a.actor.kind === 'crew' ? `${a.actor.name} (crew phone)` : null)
      return { ok: true, items: withPhotos(res.value, photoKeys), changed: true }
    }
    // Someone else changed the job between the read and the write: read again and apply this one on top.
  }
  return { ok: false, status: 503, error: 'Someone else just changed this job — try again' }
}

function decide(items: ChecklistItem[], action: ChecklistAction, ctx: { by: string; at: string; office: boolean; photoKeys: Set<string> | undefined }): ChecklistChange | ChecklistRefusal {
  switch (action.type) {
    case 'tick': {
      const label = typeof action.label === 'string' ? action.label : ''
      return tapJobChecklist(items, action.label, action.done, { by: ctx.by, at: ctx.at, office: ctx.office, hasPhoto: !!ctx.photoKeys?.has(checklistKey(label)) })
    }
    case 'add':
      if (!ctx.office) return { ok: false, status: 403, error: 'Ask the office to add items' }
      return addJobChecklistItem(items, action.label, action.kind)
    case 'photo': {
      const item = items.find((c) => itemKind(c) === 'photo' && checklistKey(c.label) === action.key)
      if (!item) return { ok: false, status: 404, error: 'No photo item for that photo' }
      return tapJobChecklist(items, item.label, true, { by: ctx.by, at: ctx.at, office: ctx.office, hasPhoto: true })
    }
    case 'signoff':
      return signChecklistItem(items, action.label, { name: action.name, at: action.at, by: ctx.by, ref: action.ref })
  }
}

function historyLines(action: ChecklistAction, res: ChecklistChange, before: ChecklistItem[]) {
  const was = before.find((c) => checklistKey(c.label) === checklistKey(res.item.label))
  if (action.type === 'add') return [{ field: 'checklist_item', label: 'Checklist item added', old: null, new: res.item.label }]
  if (action.type === 'signoff') return [{ field: 'checklist', label: `Checklist: ${res.item.label}`, old: doneWord(false), new: `Signed by ${action.name}` }]
  return [{ field: 'checklist', label: `Checklist: ${res.item.label}`, old: doneWord(!!was?.done), new: doneWord(res.item.done) }]
}

/**
 * The change that FINISHED the checklist: a crew whose four walk-around photos came in while the list was still open was refused by
 * the completer (and a non-lot stop never sends a Done of its own), so run the same completer again for the job's open trades. It is
 * idempotent and checks the photos itself; a failure is logged and never undoes the tick.
 */
async function completeWaitingTrades(admin: SupabaseClient, orgId: string, jobId: string): Promise<void> {
  try {
    const { data } = await orgDb(admin, orgId).from('work_orders').select('id, status, trade').eq('job_id', jobId).not('trade', 'is', null)
    const open = ((data ?? []) as Array<{ id: string; status: string | null }>).filter((w) => w.status !== 'completed' && w.status !== 'cancelled')
    if (open.length === 0) return
    const { completeTradeFromCrewPhotos } = await import('@/lib/job-status-events')
    for (const w of open) await completeTradeFromCrewPhotos(admin, { orgId, jobId, workOrderId: w.id })
  } catch (e) {
    console.error('[job-checklist] completing waiting trades failed', jobId, e instanceof Error ? e.message : e)
  }
}

/** A crew photo for a photo item reached the job (the trade's crew photo link): tick it. Never throws; a failure is logged. */
export async function tickChecklistFromPhoto(admin: SupabaseClient, a: { orgId: string; jobId: string; photoTag: string; crewName: string }): Promise<void> {
  const key = checklistKeyOfPhotoTag(a.photoTag)
  if (!key) return
  try {
    const r = await applyJobChecklistAction(admin, { orgId: a.orgId, jobId: a.jobId, actor: { kind: 'crew', name: a.crewName }, action: { type: 'photo', key } })
    if (!r.ok && r.status !== 404) console.error('[job-checklist] photo tick refused', a.jobId, r.error)
  } catch (e) {
    console.error('[job-checklist] photo tick failed', a.jobId, e instanceof Error ? e.message : e)
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The super's sign-off: a one-page PDF on the job AND on the customer (the builder), then the item ticks with the name and time
// ---------------------------------------------------------------------------------------------------------------------

export type SignoffInput = { orgId: string; jobId: string; actor: ChecklistActor; label: unknown; name: string; signature: string; signedAt: string }

/**
 * The tick comes FIRST and decides who signed: the signature's fingerprint (`ref`, a hash of job + item + name + signature) is stored on the
 * item in the same compare-and-set write. Only the request whose ref is on the item files the PDF (job documents AND the customer's
 * documents, object names from the ref, so a resend files nothing twice); a second, different signature that lost the race is a no-op
 * before anything is drawn or stored (no orphan PDF). A storage failure answers 503: the phone sends the same tap again, finds its own
 * ref already on the item and files again. A documents-row failure is logged (the PDF is stored; the item keeps the name and time).
 */
export async function saveJobSignoff(admin: SupabaseClient, s: SignoffInput): Promise<ChecklistWrite & { filed?: number }> {
  const db = orgDb(admin, s.orgId)
  const { data, error } = await db.from('production_jobs').select(`id, status, job_number, address_text, customer_id, job_type, ${CHECKLIST_COLUMN}`).eq('id', s.jobId).maybeSingle()
  if (error) return isMissingColumn(error, CHECKLIST_COLUMN) ? NOT_READY : { ok: false, status: 503, error: 'Could not read the checklist. Try again.' }
  const job = data as JobRow | null
  if (!job) return { ok: false, status: 404, error: 'Job not found' }
  if (job.status === 'cancelled') return { ok: false, status: 409, error: 'This job was cancelled' }
  const start = job.job_checklist == null ? jobChecklistStart(await loadJobChecklistTemplates(admin, s.orgId), (await jobTrades(admin, s.orgId, [job]))[job.id] ?? []) : []
  const { items } = jobChecklistOf(job.job_checklist, start)
  const pre = signChecklistItem(items, s.label, { name: s.name, at: s.signedAt, by: s.actor.name })
  if (!pre.ok) return pre
  const label = pre.item.label
  const ref = createHash('sha256').update(`${s.jobId}\n${checklistKey(label)}\n${s.name}\n${s.signature}`).digest('hex').slice(0, 16)

  // Claim: the one writer ticks the item with this signature's ref (a no-op when the item is already signed).
  const claim = await applyJobChecklistAction(admin, { orgId: s.orgId, jobId: s.jobId, actor: s.actor, action: { type: 'signoff', label, name: s.name, at: s.signedAt, ref } })
  if (!claim.ok) return claim
  const signed = claim.items.find((c) => checklistKey(c.label) === checklistKey(label))
  if (signed?.signoff?.ref !== ref) return { ...claim, changed: false } // someone else's signature is on it: nothing is filed
  const signedAt = signed.signoff.at

  const tz = await loadOrgTimeZone(admin, s.orgId)
  const brand = await getDocumentBrand(admin, s.orgId)
  const when = formatDateTimeInTimezone(signedAt, tz)
  const { buildJobSignoffPdf } = await import('@/lib/pdf/job-signoff')
  const pdf = buildJobSignoffPdf({ companyName: brand.name, jobNumber: job.job_number ?? null, address: job.address_text ?? null, item: label, name: s.name, when, crew: s.actor.name, signature: s.signature })
  const filename = `Sign-off ${label}.pdf`.replace(/[^A-Za-z0-9 ._-]/g, '')
  const title = `${label} — ${s.name}, ${when}`
  const targets = [
    { jobId: s.jobId as string | null, path: buildJobDocumentStoragePath({ orgId: s.orgId, jobId: s.jobId, documentId: `signoff-${ref}`, filename: 'signoff.pdf' }) },
    ...(job.customer_id ? [{ jobId: null as string | null, path: buildCustomerDocumentStoragePath({ orgId: s.orgId, customerId: job.customer_id, documentId: `signoff-${ref}`, filename: 'signoff.pdf' }) }] : []),
  ]
  for (const t of targets) {
    const up = await admin.storage.from(FILES_BUCKET).upload(t.path, pdf, { contentType: 'application/pdf', upsert: true })
    if (up.error) {
      console.error('[job-checklist] sign-off upload failed', up.error.message)
      return { ok: false, status: 503, error: 'Could not save the signature. It sends again when there is signal.' }
    }
  }
  let filed = 0
  try {
    const { data: have, error: readErr } = await db.from('documents').select('storage_path').in('storage_path', targets.map((t) => t.path))
    if (readErr) throw readErr
    const exists = new Set(((have ?? []) as Array<{ storage_path: string }>).map((d) => d.storage_path))
    const rows = targets
      .filter((t) => !exists.has(t.path))
      .map((t) => newDocumentInsert({ orgId: s.orgId, jobId: t.jobId, customerId: job.customer_id, storagePath: t.path, filename, fileSize: pdf.byteLength, mimeType: 'application/pdf', category: 'misc', title, description: `Signed on the crew phone (${s.actor.name}).`, uploadedBy: null }))
    if (rows.length) {
      const ins = await db.from('documents').insert(rows)
      if (ins.error) throw ins.error
    }
    filed = targets.length
  } catch (e) {
    console.error('[job-checklist] sign-off not filed in documents', s.jobId, e instanceof Error ? e.message : e)
  }
  return { ...claim, filed }
}
