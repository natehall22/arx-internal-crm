/**
 * Add lots for a builder (server only). Each lot is a property (the ONE matcher + writer: findOrCreateProperty →
 * createProperty) carrying a development name and lot number. Optionally each gets a job with one crew row per chosen trade
 * (made by makeJobsForAddedLots, lib/lot-jobs-make.ts: the ONE lot-job maker, with its permission check and audit row). A lot job is builder work, not a sale: status 'sold' (the existing
 * "booked, not yet scheduled" step the Jobs-to-schedule list and the crew scheduling read) but no sale date, sale amount, salesperson or
 * commission base, so payroll (which plans only jobs with a sale date), commissions and sales counts never see it. A re-run is safe: a lot already on file is matched by address
 * and only gets its development / lot filled in when blank; a lot that already has an open job gets no second one.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { canonicalDevelopment, listDevelopmentsForCustomer } from '@/lib/developments-db'
import { LOTS_BATCH, placeholderLotAddress, type LotRow } from '@/lib/lots'
import { developmentKey } from '@/lib/properties'
import { makeJobsForAddedLots, NOT_ALLOWED, type LotJobsActor } from '@/lib/lot-jobs-make'
import { loadOrgTrades, activeTrades } from '@/lib/org-trades'
import { loadCustomerProperties, updateProperty } from '@/lib/properties-db'
import { findOrCreateProperty } from '@/lib/service-plans-db'

export type AddLotsInput = { development: string; rows: LotRow[]; trades: string[]; createJobs: boolean }
export type AddLotsResult = {
  added: number
  existed: number
  jobsCreated: number
  jobsSkipped: number
  failed: Array<{ lot: string; error: string }>
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

export function readAddLotsBody(body: unknown): { ok: true; value: AddLotsInput } | { ok: false; error: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  const development = clean(b.development, 120)
  if (!development) return { ok: false, error: 'Pick or enter the development' }
  if (!Array.isArray(b.rows) || b.rows.length === 0) return { ok: false, error: 'Add at least one lot' }
  if (b.rows.length > LOTS_BATCH) return { ok: false, error: `At most ${LOTS_BATCH} lots at a time` }
  const rows: LotRow[] = []
  for (const r of b.rows as Array<Record<string, unknown>>) {
    const lot = clean(r?.lot, 40)
    if (!lot) return { ok: false, error: 'Every row needs a lot number' }
    rows.push({ lot, address: clean(r.address, 200), city: clean(r.city, 100), state: clean(r.state, 50), zip: clean(r.zip, 20) })
  }
  const trades = Array.isArray(b.trades) ? Array.from(new Set((b.trades as unknown[]).filter((t): t is string => typeof t === 'string'))) : []
  return { ok: true, value: { development, rows, trades, createJobs: b.createJobs === true } }
}

export async function addLots(admin: SupabaseClient, orgId: string, userId: string, customerId: string, input: AddLotsInput, opts: { accessNotes: boolean; /** The person (needed to make jobs: lotJobsRefusal). */ profile?: LotJobsActor['profile'] }): Promise<{ ok: true; result: AddLotsResult } | { ok: false; status: number; error: string }> {
  const orgTrades = await loadOrgTrades(admin, orgId)
  const allowed = new Set(activeTrades(orgTrades).map((t) => t.slug))
  const tradeSlugs = activeTrades(orgTrades).map((t) => t.slug).filter((s) => input.trades.includes(s)) // the company's own order
  if (input.trades.some((t) => !allowed.has(t))) return { ok: false, status: 400, error: 'One of those trades is not on your list' }
  if (input.createJobs && tradeSlugs.length === 0) return { ok: false, status: 400, error: 'Pick at least one trade to make jobs' }

  // This builder's development names (never another builder's), read once for the whole batch and matched once: every lot gets the same spelling.
  const known = [...(await listDevelopmentsForCustomer(admin, orgId, customerId))]
  const development = canonicalDevelopment(input.development, known) as string
  if (!known.some((d) => d.key === developmentKey(development))) known.push({ name: development, key: developmentKey(development), lots: 0, builders: [] })
  const loaded = await loadCustomerProperties(admin, orgId, customerId, { includeInactive: true, accessNotes: false })
  if (!loaded.ready) return { ok: false, status: 503, error: 'Properties turn on once the database update for them is applied.' }
  const byId = new Map(loaded.properties.map((p) => [p.id, p]))
  const seen = loaded.properties.map((p) => ({ id: p.id, address_text: p.address_text }))

  const result: AddLotsResult = { added: 0, existed: 0, jobsCreated: 0, jobsSkipped: 0, failed: [] }
  const placed: Array<{ propertyId: string; lot: string }> = []
  for (const row of input.rows) {
    const street = row.address || placeholderLotAddress(row.lot, development)
    const body = { community: development, lot: row.lot, address_line1: street, city: row.city || null, state: row.state || null, zip: row.zip || null }
    const found = await findOrCreateProperty(admin, orgId, userId, customerId, [street, row.city, [row.state, row.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), body, { accessNotes: opts.accessNotes, known: seen, knownDevelopments: known })
    if (!found.ok) {
      result.failed.push({ lot: row.lot, error: found.error })
      continue
    }
    if (found.created) result.added += 1
    else {
      result.existed += 1
      const have = byId.get(found.propertyId)
      if (have && !have.community && !have.lot) await updateProperty(admin, orgId, userId, have, { community: development, lot: row.lot }, { accessNotes: false, knownDevelopments: known })
    }
    placed.push({ propertyId: found.propertyId, lot: row.lot })
  }

  if (input.createJobs && placed.length > 0) {
    // The ONE lot-job maker (permission, skip lots with a job, audit row): lib/lot-jobs-make.ts.
    if (!opts.profile) return { ok: false, status: 403, error: NOT_ALLOWED }
    const addressOf = new Map(seen.map((p) => [p.id, p.address_text]))
    const made = await makeJobsForAddedLots(admin, orgId, { userId, profile: opts.profile }, {
      customerId,
      development,
      trades: tradeSlugs,
      lots: placed.map((p) => {
        const have = byId.get(p.propertyId)
        return { propertyId: p.propertyId, lot: p.lot, addressText: addressOf.get(p.propertyId) ?? '', lat: have?.lat ?? null, lng: have?.lng ?? null }
      }),
    })
    if (!made.ok) {
      // A lookup that fails stops with no job made: guessing "no job yet" would make a second job for every lot.
      return made.status === 500 ? { ok: false, status: 500, error: 'The lots were saved, but their jobs could not be checked, so none were made. Run it again.' } : made
    }
    result.jobsCreated = made.made.length
    result.jobsSkipped = made.skipped.length
    for (const f of made.failed) result.failed.push({ lot: f.lot, error: f.error === 'The job could not be made' ? 'The lot was saved, but its job was not' : f.error })
  }
  return { ok: true, result }
}
