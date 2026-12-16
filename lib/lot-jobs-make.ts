/**
 * Make lot jobs (server only): ONE job per builder lot, with one crew per chosen work type. The ONE writer of lot jobs; every door
 * calls it: the Developments board's "Make jobs" sheet (POST /api/ops/developments/jobs), Add lots with "make jobs" (lib/lots-db.ts)
 * and the AI connector's make_lot_jobs (which only PREPARES it through planLotJobs; the person approves, then makeLotJobs runs).
 *
 *  - Permission lives HERE (lotJobsRefusal): property tools on, not limited to some work categories, and `canMakeLotJobs`
 *    (owners, admins, operations; lib/ops-access.ts). Crew leads, managers and field roles are refused.
 *  - Idempotent: a lot that already has a live (not cancelled) job is skipped and reported, never given a second job. The check runs
 *    right before each create, and once migration 202612160010 is applied a unique index on `production_jobs.lot_property_id` makes a
 *    second live job impossible even for two taps at the same instant (the loser is reported as "already has a job").
 *  - Every job made gets a row in the job's change history (`recordJobChanges`, the job audit).
 *  - The job itself is createLotJob (builder work, no sale, no money): see its header.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { MAKE_LOT_JOBS_BATCH, MAKE_LOT_JOBS_MAX, isLotLiveJobClash } from '@/lib/lot-jobs-rules'
import { recordJobChanges } from '@/lib/job-changes'
import { addManualTrade } from '@/lib/job-trades-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { activeTrades, loadOrgTrades, MIXED_JOB_TYPE } from '@/lib/org-trades'
import { resolveOpsAccess } from '@/lib/ops-access'
import { developmentKey, lotLabel } from '@/lib/properties'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export { MAKE_LOT_JOBS_MAX, MAKE_LOT_JOBS_BATCH }

export type LotJobsActor = {
  userId: string
  profile: { role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: unknown }
}
export type MakeLotJobsInput = { customerId: string; development: string; propertyIds: string[]; trades: string[] }
export type Refusal = { ok: false; status: number; error: string }
type LotTarget = { propertyId: string; lot: string; addressText: string; lat: number | null; lng: number | null }

export type LotJobsPlan = {
  ok: true
  customerId: string
  development: string
  /** Work types to add, in the company's order (slug + label). */
  trades: Array<{ slug: string; label: string }>
  make: LotTarget[]
  /** Lots left alone: they already have a job, or they are not this builder's active lots in this development. */
  skipped: Array<{ propertyId: string; lot: string | null; reason: 'has_job' | 'not_found' }>
}
export type MakeLotJobsResult = {
  ok: true
  made: Array<{ propertyId: string; lot: string; jobId: string }>
  skipped: LotJobsPlan['skipped']
  failed: Array<{ propertyId: string; lot: string; error: string }>
}

export const NOT_ALLOWED = 'Only owners, admins and operations can make lot jobs.'
const asRows = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : [])

/** THE gate for making lot jobs. null = allowed. */
export async function lotJobsRefusal(admin: SupabaseClient, orgId: string, actor: LotJobsActor): Promise<Refusal | null> {
  // The board and lots are property tools; a person limited to some work categories does not get them (same as the board page).
  if (categoryScopeOf(actor.profile as never).limited) return { ok: false, status: 404, error: 'Not found' }
  if (!(await isOrgFeatureOn(orgId, 'projectTools'))) return { ok: false, status: 403, error: 'Property tools are turned off for this company' }
  const access = await resolveOpsAccess(admin, actor.userId, actor.profile).catch(() => null)
  if (!access?.canMakeLotJobs) return { ok: false, status: 403, error: NOT_ALLOWED }
  return null
}

/** The company's active work types that were picked, in the company's order. A pick that is not on the list refuses the whole call. */
async function pickTrades(admin: SupabaseClient, orgId: string, picked: readonly string[]): Promise<Array<{ slug: string; label: string }> | Refusal> {
  const active = activeTrades(await loadOrgTrades(admin, orgId))
  const wanted = new Set(picked)
  if (picked.some((t) => !active.some((a) => a.slug === t))) return { ok: false, status: 400, error: 'One of those work types is not on your list' }
  const out = active.filter((t) => wanted.has(t.slug)).map((t) => ({ slug: t.slug, label: t.label }))
  if (out.length === 0) return { ok: false, status: 400, error: 'Pick at least one work type' }
  return out
}

/** Lots (of those given) that already have a live job. A failed read THROWS: guessing "no job yet" would make a second job for every lot. */
export async function lotsWithJobs(admin: SupabaseClient, orgId: string, propertyIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const ids = Array.from(new Set(propertyIds))
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('property_id, status').in('property_id', ids.slice(i, i + 100)).is('cancelled_at', null)
    if (error) throw new Error(`lot jobs: existing-job lookup failed: ${error.message}`)
    for (const j of asRows<{ property_id: string; status: string | null }>(data)) if (j.status !== 'cancelled') out.add(j.property_id)
  }
  return out
}

/** Clean the body (route / connector): ids are strings, de-duplicated, within the cap. */
export function readMakeLotJobsInput(body: unknown): { ok: true; value: MakeLotJobsInput } | Refusal {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const strs = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64))) : [])
  const customerId = typeof b.customerId === 'string' ? b.customerId : ''
  const development = typeof b.development === 'string' ? b.development.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
  const propertyIds = strs(b.propertyIds)
  const trades = strs(b.trades)
  if (!customerId || !development) return { ok: false, status: 400, error: 'Pick the builder and development' }
  if (propertyIds.length === 0) return { ok: false, status: 400, error: 'Pick at least one lot' }
  if (propertyIds.length > MAKE_LOT_JOBS_MAX) return { ok: false, status: 400, error: `At most ${MAKE_LOT_JOBS_MAX} lots at a time` }
  if (trades.length === 0) return { ok: false, status: 400, error: 'Pick at least one work type' }
  return { ok: true, value: { customerId, development, propertyIds, trades } }
}

/**
 * What makeLotJobs WOULD do, with the same gate and the same checks (the connector's preview and the apply run this one function).
 * Only this builder's ACTIVE lots in this development count; any other id is "not found" (never says whose it is).
 */
export async function planLotJobs(admin: SupabaseClient, orgId: string, actor: LotJobsActor, input: MakeLotJobsInput): Promise<LotJobsPlan | Refusal> {
  const refusal = await lotJobsRefusal(admin, orgId, actor)
  if (refusal) return refusal
  if (input.propertyIds.length === 0 || input.propertyIds.length > MAKE_LOT_JOBS_MAX) return { ok: false, status: 400, error: `Pick between 1 and ${MAKE_LOT_JOBS_MAX} lots` }
  const trades = await pickTrades(admin, orgId, input.trades)
  if (!Array.isArray(trades)) return trades
  const ids = Array.from(new Set(input.propertyIds))
  const { data, error } = await orgDb(admin, orgId).from('properties').select('id, customer_id, community, lot, address_text, lat, lng, active').eq('customer_id', input.customerId).eq('active', true).in('id', ids)
  if (error) return { ok: false, status: 500, error: 'Could not read the lots' }
  const key = developmentKey(input.development)
  const lots = asRows<{ id: string; community: string | null; lot: string | null; address_text: string | null; lat: number | null; lng: number | null }>(data).filter((p) => key !== '' && developmentKey(p.community) === key)
  const byId = new Map(lots.map((p) => [p.id, p]))
  let taken: Set<string>
  try {
    taken = await lotsWithJobs(admin, orgId, lots.map((p) => p.id))
  } catch (e) {
    console.error('[lot-jobs] plan', e)
    return { ok: false, status: 500, error: 'Could not check which lots already have a job. Nothing was made.' }
  }
  const plan: LotJobsPlan = { ok: true, customerId: input.customerId, development: lots[0]?.community?.trim() || input.development, trades, make: [], skipped: [] }
  for (const id of ids) {
    const p = byId.get(id)
    if (!p) plan.skipped.push({ propertyId: id, lot: null, reason: 'not_found' })
    else if (taken.has(id)) plan.skipped.push({ propertyId: id, lot: lotLabel({ lot: p.lot }) ?? p.address_text, reason: 'has_job' })
    else plan.make.push({ propertyId: id, lot: lotLabel({ lot: p.lot }) ?? p.address_text ?? 'Lot', addressText: p.address_text ?? '', lat: p.lat, lng: p.lng })
  }
  return plan
}

/** Make the jobs for lots already checked to be this builder's (both public doors come through here; the gate runs again). */
async function makeFor(admin: SupabaseClient, orgId: string, actor: LotJobsActor, a: { customerId: string; development: string; lots: LotTarget[]; trades: Array<{ slug: string; label: string }>; from: string }): Promise<MakeLotJobsResult | Refusal> {
  const refusal = await lotJobsRefusal(admin, orgId, actor)
  if (refusal) return refusal
  const out: MakeLotJobsResult = { ok: true, made: [], skipped: [], failed: [] }
  let taken: Set<string>
  try {
    // Read again right before creating: the plan may be minutes old (the connector), or another tap may have made some.
    taken = await lotsWithJobs(admin, orgId, a.lots.map((l) => l.propertyId))
  } catch (e) {
    console.error('[lot-jobs] make', e)
    return { ok: false, status: 500, error: 'Could not check which lots already have a job. Nothing was made.' }
  }
  const names = a.trades.map((t) => t.label).join(', ')
  let keyLot = true // once one insert finds the lot-key column missing (before the migration), the rest of the call skips it
  for (const lot of a.lots) {
    if (taken.has(lot.propertyId)) {
      out.skipped.push({ propertyId: lot.propertyId, lot: lot.lot, reason: 'has_job' })
      continue
    }
    const made = await createLotJob(admin, orgId, actor.userId, { customerId: a.customerId, propertyId: lot.propertyId, addressText: lot.addressText, lat: lot.lat, lng: lot.lng, trades: a.trades.map((t) => t.slug), keyLot })
    if (made.jobId || made.result === 'exists') keyLot = made.lotKeyed
    if (made.result === 'exists') {
      out.skipped.push({ propertyId: lot.propertyId, lot: lot.lot, reason: 'has_job' })
      continue
    }
    if (!made.jobId) {
      out.failed.push({ propertyId: lot.propertyId, lot: lot.lot, error: lot.addressText ? 'The job could not be made' : 'The lot has no address' })
      continue
    }
    await recordJobChanges(admin, orgId, made.jobId, actor.userId, 'job_edit', [{ field: 'lot_job', label: 'Job made for lot', old: null, new: `${a.development} · ${lot.lot} · ${names}` }], a.from)
    out.made.push({ propertyId: lot.propertyId, lot: lot.lot, jobId: made.jobId })
    if (made.result === 'partial') out.failed.push({ propertyId: lot.propertyId, lot: lot.lot, error: 'The job was made, but not every crew was added: open it and use + Add trade' })
    // Before migration 202612160010 two taps at the same instant could both pass the check: say so instead of hiding it.
    if (!made.lotKeyed) {
      const { data } = await orgDb(admin, orgId).from('production_jobs').select('id').eq('property_id', lot.propertyId).is('cancelled_at', null).neq('status', 'cancelled')
      if (asRows<{ id: string }>(data).length > 1) out.failed.push({ propertyId: lot.propertyId, lot: lot.lot, error: 'This lot now has more than one job (made at the same moment elsewhere). Cancel the extra one.' })
    }
  }
  return out
}

/** THE action: one job per picked lot (skipping lots that already have one), with a crew per picked work type. */
export async function makeLotJobs(admin: SupabaseClient, orgId: string, actor: LotJobsActor, input: MakeLotJobsInput): Promise<MakeLotJobsResult | Refusal> {
  const plan = await planLotJobs(admin, orgId, actor, input)
  if (!plan.ok) return plan
  const made = await makeFor(admin, orgId, actor, { customerId: plan.customerId, development: plan.development, lots: plan.make, trades: plan.trades, from: 'Made from the Developments board' })
  if (!made.ok) return made
  return { ...made, skipped: [...plan.skipped, ...made.skipped] }
}

/** Add lots with "make jobs": the lots were just placed by addLots for this builder (matched or created), so they go straight to the maker. */
export async function makeJobsForAddedLots(admin: SupabaseClient, orgId: string, actor: LotJobsActor, a: { customerId: string; development: string; lots: LotTarget[]; trades: string[] }): Promise<MakeLotJobsResult | Refusal> {
  const trades = await pickTrades(admin, orgId, a.trades)
  if (!Array.isArray(trades)) return trades
  return makeFor(admin, orgId, actor, { customerId: a.customerId, development: a.development, lots: a.lots, trades, from: 'Made with Add lots' })
}

/**
 * A job for one lot, at the property's FULL address (and its map point when it has one; the crew rows copy the job's address).
 * No sale, no money (see the header). Its project is the plain wrapper every job hangs on; the crews are one work order per trade
 * through the existing addManualTrade. Why not POST /api/ops/jobs: that path turns a signed sale into a job (sale amount, commission
 * base, contract lookups) and a builder's lot has none of that (Known Redundancy #29).
 *
 * Every write is checked. The job number is made by the database (highest + 1), so two jobs made at once can collide: one retry.
 * If the job still cannot be made, the project made for it is set to 'cancelled' (never deleted), so no live orphan is left.
 *
 * `production_jobs.lot_property_id` (migration 202612160010) marks the job as THE live job of its lot; a unique index makes a second
 * one impossible ('exists'). Before that migration the column is missing and the insert goes without it (`lotKeyed: false`).
 * Callers: makeFor (above) only.
 */
export async function createLotJob(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  a: { customerId: string; propertyId: string; addressText: string; lat: number | null; lng: number | null; trades: string[]; /** false = the column is known to be missing (an earlier lot of the same call found out): skip the keyed try. */ keyLot?: boolean }
): Promise<{ result: 'done' | 'partial' | 'failed' | 'exists'; jobId: string | null; lotKeyed: boolean }> {
  if (!a.addressText) return { result: 'failed', jobId: null, lotKeyed: false }
  const db = orgDb(admin, orgId)
  const { data: project, error: pe } = await db.from('projects').insert({ customer_id: a.customerId, address_text: a.addressText, lat: a.lat, lng: a.lng, status: 'in_progress', owner_user_id: userId }).select('id').single()
  if (pe || !project) {
    console.error('[lots] project insert failed', pe)
    return { result: 'failed', jobId: null, lotKeyed: false }
  }
  const projectId = (project as { id: string }).id
  const jobRow = { project_id: projectId, customer_id: a.customerId, property_id: a.propertyId, address_text: a.addressText, lat: a.lat, lng: a.lng, job_type: a.trades.length === 1 ? a.trades[0] : MIXED_JOB_TYPE, created_by: userId }
  let lotKeyed = a.keyLot !== false
  let exists = false
  let job: { id: string } | null = null
  for (let attempt = 0; attempt < 3 && !job; attempt++) {
    const { data, error } = await db.from('production_jobs').insert(lotKeyed ? { ...jobRow, lot_property_id: a.propertyId } : jobRow).select('id').single()
    if (data && !error) job = data as { id: string }
    else {
      const e = error as { code?: string; message?: string } | null
      if (lotKeyed && isMissingColumn(e, 'lot_property_id')) {
        lotKeyed = false // before migration 202612160010: same insert without the lot key (does not count as a retry)
        attempt -= 1
        continue
      }
      if (isLotLiveJobClash(e)) {
        exists = true // another request made this lot's job a moment ago
        break
      }
      console.error('[lots] job insert failed', attempt, error)
      if (e?.code !== '23505' || attempt >= 1) break
    }
  }
  if (!job) {
    const { error } = await db.from('projects').update({ status: 'cancelled' }).eq('id', projectId)
    if (error) console.error('[lots] could not close the project of a failed job', projectId, error)
    return { result: exists ? 'exists' : 'failed', jobId: null, lotKeyed }
  }
  let ok = true
  for (const slug of a.trades) {
    const t = await addManualTrade(admin, orgId, job.id, slug, userId)
    if ('error' in t) {
      console.error('[lots] trade failed', slug, t.error)
      ok = false
    }
  }
  return { result: ok ? 'done' : 'partial', jobId: job.id, lotKeyed }
}
