/**
 * Pallets used on a lot job, server side (rules in lib/lot-pallets.ts). ONE writer (`writeLotPalletsUsed`) for the crew day page and the
 * job page; both pass the already-checked actor. Company-scoped through orgDb. Before migration 202612190030 every read says
 * `ready: false` (the field is hidden) and the writer answers 503: nothing crashes.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { recordJobChanges } from '@/lib/job-changes'
import { loadLotContext } from '@/lib/lot-jobs'
import { soldPallets, type LotPallets, type PalletsInput } from '@/lib/lot-pallets'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

type Fail = { ok: false; status: number; error: string }
const NOT_READY: Fail = { ok: false, status: 503, error: 'Pallets used needs a database update first (migration 202612190030).' }
const COLS = 'id, pallets_used, pallets_used_note, pallets_used_by_label, pallets_used_at'
type Row = { id: string; pallets_used: number | string | null; pallets_used_note: string | null; pallets_used_by_label: string | null; pallets_used_at: string | null }
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

/** Sold + used per lot job. A job that is not a lot is simply absent (callers pass jobs they already know are lots, or check `has`). A failed read = nothing (hidden), never an error. */
export async function loadLotPallets(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Map<string, LotPallets>> {
  const out = new Map<string, LotPallets>()
  const ids = Array.from(new Set(jobIds))
  if (ids.length === 0) return out
  const db = orgDb(admin, orgId)
  // In chunks of 200 ids: one .in() with hundreds of ids makes a URL too long for the API (the labor report passes up to 1,000 jobs).
  const used = new Map<string, Row>()
  const byJob = new Map<string, Array<{ unit: string | null; qty: number }>>()
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    const { data, error } = await db.from('production_jobs').select(COLS).in('id', chunk)
    if (error) {
      if (!isMissingColumn(error, 'pallets_used') && !isMissingTable(error)) console.error('[lot-pallets] read failed', error.message)
      return out
    }
    for (const r of asRows<Row>(data)) used.set(r.id, r)
    const { data: lines, error: lineErr } = await db.from('lot_work_lines').select('job_id, unit, qty').in('job_id', chunk).is('removed_at', null)
    if (lineErr && !isMissingTable(lineErr)) {
      console.error('[lot-pallets] sold read failed', lineErr.message)
      return out
    }
    for (const l of asRows<{ job_id: string; unit: string | null; qty: number | string }>(lines)) {
      const list = byJob.get(l.job_id) ?? []
      list.push({ unit: l.unit, qty: Number(l.qty) })
      byJob.set(l.job_id, list)
    }
  }
  for (const id of ids) {
    const r = used.get(id)
    if (!r) continue
    out.set(id, { ready: true, sold: soldPallets(byJob.get(id) ?? []), used: r.pallets_used == null ? null : Number(r.pallets_used), note: r.pallets_used_note, byLabel: r.pallets_used_by_label, at: r.pallets_used_at })
  }
  return out
}

export type PalletsActor = { userId: string | null; label: string }

/**
 * Record the pallets used on ONE lot job. The caller has already decided WHO may (office: jobs:edit; crew link: the stop is assigned to
 * that crew; see mayLogPallets) and passes the actor; this function checks the job is a live lot in the caller's company.
 * Overwrites the previous number (the change history keeps old → new with who and when). Same numbers again writes nothing.
 */
export async function writeLotPalletsUsed(admin: SupabaseClient, orgId: string, jobId: string, input: PalletsInput, actor: PalletsActor): Promise<{ ok: true; changed: boolean } | Fail> {
  const lot = await loadLotContext(admin, jobId, orgId)
  if (!lot) return { ok: false, status: 404, error: 'That is not a lot job' }
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('production_jobs').select(`${COLS}, cancelled_at`).eq('id', jobId).maybeSingle()
  if (error) return isMissingColumn(error, 'pallets_used') ? NOT_READY : { ok: false, status: 500, error: 'Could not read the job' }
  const cur = data as (Row & { cancelled_at: string | null }) | null
  if (!cur) return { ok: false, status: 404, error: 'Job not found' }
  if (cur.cancelled_at) return { ok: false, status: 409, error: 'This job is cancelled' }
  const was = cur.pallets_used == null ? null : Number(cur.pallets_used)
  if (was === input.used && (cur.pallets_used_note ?? null) === input.note) return { ok: true, changed: false }
  const now = new Date().toISOString()
  // Conditional on what was read: two phones saving at once never silently overwrite each other's number unseen.
  let up = db.from('production_jobs').update({ pallets_used: input.used, pallets_used_note: input.note, pallets_used_by: actor.userId, pallets_used_by_label: actor.label.slice(0, 120), pallets_used_at: now }).eq('id', jobId)
  // Every write stamps a fresh pallets_used_at, so matching it (and the count) catches a same-count, different-note save too.
  up = cur.pallets_used == null ? up.is('pallets_used', null) : up.eq('pallets_used', cur.pallets_used)
  up = cur.pallets_used_at == null ? up.is('pallets_used_at', null) : up.eq('pallets_used_at', cur.pallets_used_at)
  up = cur.pallets_used_note == null ? up.is('pallets_used_note', null) : up.eq('pallets_used_note', cur.pallets_used_note)
  const { data: done, error: upErr } = await up.select('id')
  if (upErr) return isMissingColumn(upErr, 'pallets_used') ? NOT_READY : { ok: false, status: 500, error: 'Could not save' }
  if (asRows(done).length === 0) return { ok: false, status: 409, error: 'Someone just changed this. Open it again, then save.' }
  const sold = (await loadLotPallets(admin, orgId, [jobId])).get(jobId)?.sold ?? 0
  await recordJobChanges(
    admin, orgId, jobId, actor.userId, 'job_edit',
    [
      { field: 'pallets_used', label: 'Pallets used', old: was == null ? '' : String(was), new: String(input.used) },
      { field: 'pallets_used_note', label: 'Pallets note', old: cur.pallets_used_note ?? '', new: input.note ?? '' },
    ],
    `Pallets used entered by ${actor.label} (sold ${sold})`
  )
  return { ok: true, changed: true }
}

/** For the crew day page: pallets for the stops whose job is a lot. Anything that fails or is not a lot is left out (the field just hides). */
export async function loadCrewLotPallets(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Record<string, LotPallets>> {
  const ids = Array.from(new Set(jobIds))
  const all = await loadLotPallets(admin, orgId, ids).catch(() => new Map<string, LotPallets>())
  const out: Record<string, LotPallets> = {}
  await Promise.all(
    ids.map(async (id) => {
      const p = all.get(id)
      if (p && (p.sold > 0 || p.used != null) && (await loadLotContext(admin, id, orgId).catch(() => null))) out[id] = p
    })
  )
  return out
}
