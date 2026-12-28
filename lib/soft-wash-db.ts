/**
 * The door soft wash sale (server only). ONE tool, `sellSoftWashAtPin`: the web canvass app, the iPhone app and (later) an agent
 * call this same function through `/api/canvass/soft-wash`. Nothing here is a second sales path — it chains the existing writers:
 *   customer  → `customerIdForLead` (the canvass deal's customer rule: the one matching rule, `upsertCustomer`)
 *   deal      → `insertOpportunityRow` (the ONE opportunity insert), on the pin's lead, the rep as closer (sale credit source)
 *   quote     → `createProposal` (THE proposal writer) with ONE recurring line on the company's soft-wash template
 *   link      → `createQuoteLink` (kept sealed so a retry hands back the SAME link) → the customer signs on `/q/<token>`
 * Approval (lib/quotes/approve.ts) wins the deal and makes the one-off plan whose visit goes to the soft-wash sub.
 *
 * Double tap / retry: the request key becomes the proposal's `estimate_source_key` (`softwash:<key>`, unique per company, migration
 * 202612020120, applied). The same key always answers with the same quote and the same link; a race on the key is lost by one request,
 * which then waits for the winner's link instead of making a second one. A deal made for a key whose quote failed is reused by the
 * retry (this person's empty soft-wash deal on this pin from the last 10 minutes).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, leadInScope } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { customerIdForLead } from '@/lib/customer-file/ensure-customer'
import { chunks } from '@/lib/id-chunks'
import { resolveIsCrewFieldRole } from '@/lib/effective-permissions'
import { softWashBookedCounts } from '@/lib/soft-wash-capacity'
import { insertOpportunityRow } from '@/lib/new-deal'
import { companyAsksForCard } from '@/lib/online-payments/door-card'
import { loadOrgFeatures } from '@/lib/org-features'
import { createProposal } from '@/lib/proposals/create-proposal'
import { createQuoteLink, reopenQuoteLink } from '@/lib/quotes/links'
import { loadTemplate } from '@/lib/service-plans-db'
import { addDaysYmd, weekdayOfYmd, ymdInZone } from '@/lib/service-plans'
import {
  SOFT_WASH_HOLD_MS,
  SOFT_WASH_KEY_PREFIX,
  SOFT_WASH_LAST_DAY_OFFSET,
  readSoftWashSettings,
  roleMaySellSoftWash,
  softWashOpenDays,
  softWashPriceRefusal,
  softWashReady,
  washDayLabel,
  withSavedCardTerms,
  type SoftWashSaleInput,
  type SoftWashSettings,
} from '@/lib/soft-wash'
import { orgDb } from '@/lib/supabase/org-db'

export type SoftWashActor = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; category_limit?: unknown }

export type SoftWashRefusal = { status: number; error: string }

/** The note on a soft wash deal (also how a retry finds the empty deal it made). Nothing internal: field roles read deal notes. */
export const SOFT_WASH_DEAL_NOTE = 'Soft wash sold at the door.'
const REUSE_DEAL_MS = 10 * 60 * 1000

/** The company's soft wash setup, or a refusal (switches off, crew, not set up). The route's 403/404 and the tool's own check are this ONE function. */
export async function softWashGate(admin: SupabaseClient, actor: SoftWashActor): Promise<{ ok: true; settings: SoftWashSettings } | ({ ok: false } & SoftWashRefusal)> {
  const f = await loadOrgFeatures(admin, actor.org_id)
  // softWash already requires servicePlans (resolveOrgFeatures); the sale starts from a canvass pin, so door knocking must be on too.
  if (!f.softWash || !f.canvassing) return { ok: false, status: 404, error: 'Soft wash is not turned on' }
  if (!roleMaySellSoftWash(actor.role) || (await resolveIsCrewFieldRole(admin, actor))) return { ok: false, status: 403, error: 'Ask the office to sell this one' }
  const { data, error } = await admin.from('orgs').select('settings').eq('id', actor.org_id).maybeSingle()
  if (error || !data) return { ok: false, status: 503, error: 'Could not load the soft wash setup. Try again.' }
  const settings = readSoftWashSettings((data as { settings?: unknown }).settings)
  if (!softWashReady(settings)) return { ok: false, status: 409, error: 'Soft wash isn’t set up yet. Ask the office to finish Settings → Jobs & plans → Soft wash at the door.' }
  return { ok: true, settings }
}

export { softWashBookedCounts } from '@/lib/soft-wash-capacity'

/** The days a rep may offer right now (company time zone; tomorrow through the visit window). */
export async function loadSoftWashOpenDays(admin: SupabaseClient, orgId: string, s: SoftWashSettings, now = new Date()): Promise<{ today: string; days: string[] }> {
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const booked = await softWashBookedCounts(admin, orgId, s, addDaysYmd(today, 1), addDaysYmd(today, SOFT_WASH_LAST_DAY_OFFSET), now)
  return { today, days: softWashOpenDays(today, s, booked) }
}

export type SoftWashSaleResult =
  | { ok: true; url: string; proposalId: string; proposalNumber: string | null; date: string; priceCents: number; reused: boolean }
  | ({ ok: false } & SoftWashRefusal)

type LeadRow = { id: string; homeowner_name: string | null; phone: string | null; email: string | null; address_text: string | null; lat: number | null; lng: number | null; customer_id: string | null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The quote this request key already made (by this person), or null. */
async function quoteForKey(admin: SupabaseClient, orgId: string, key: string): Promise<{ id: string; proposal_number: string | null; created_by: string | null; created_at: string | null } | null> {
  const { data, error } = await orgDb(admin, orgId).from('proposals').select('id, proposal_number, created_by, created_at').eq('estimate_source_key', `${SOFT_WASH_KEY_PREFIX}${key}`).maybeSingle()
  if (error) throw new Error(`soft wash: find quote: ${error.message}`)
  return (data as { id: string; proposal_number: string | null; created_by: string | null; created_at: string | null } | null) ?? null
}

/**
 * The same sale again: the SAME link. Never makes a link while another request may still be making the first one (a new link would
 * revoke the one already open on the customer's screen): it waits briefly for it, then answers 503 "try again".
 */
async function answerExisting(
  admin: SupabaseClient,
  actor: SoftWashActor,
  q: { id: string; proposal_number: string | null; created_by: string | null; created_at: string | null },
  input: SoftWashSaleInput,
  priceCents: number,
  now: Date,
  raceLoser: boolean
): Promise<SoftWashSaleResult> {
  // Another person's key (only a forged request could collide): the same answer as "not found".
  if (q.created_by !== actor.id) return { ok: false, status: 404, error: 'Not found' }
  for (let i = 0; i < 6; i++) {
    const link = await reopenQuoteLink(admin, actor.org_id, q.id, actor.id)
    if (link) return { ok: true, url: link.url, proposalId: q.id, proposalNumber: q.proposal_number, date: input.date, priceCents, reused: true }
    await sleep(400)
  }
  // The race loser never makes a link. A plain retry makes one only when the first request is surely gone (its quote is over a minute
  // old and has no live link), and never after the hold has ended (the day may be sold to someone else by now).
  const madeAt = q.created_at ? Date.parse(q.created_at) : NaN
  if (raceLoser || !(now.getTime() - madeAt > 60_000)) return { ok: false, status: 503, error: 'Still saving the first tap. Wait a moment and tap Sell again.' }
  if (now.getTime() >= madeAt + SOFT_WASH_HOLD_MS) return { ok: false, status: 409, error: 'This sale has expired. Sell it again with a new day.' }
  const link = await createQuoteLink(admin, actor.org_id, q.id, actor.id, 1, now, { keepToken: true, expiresAt: new Date(madeAt + SOFT_WASH_HOLD_MS).toISOString() })
  return { ok: true, url: link.url, proposalId: q.id, proposalNumber: q.proposal_number, date: input.date, priceCents, reused: true }
}

/** When a sale made now stops holding its day: the quote and its link end then (the customer signs at the door, or the rep sells again). */
function holdEnd(now: Date): string {
  return new Date(now.getTime() + SOFT_WASH_HOLD_MS).toISOString()
}

/**
 * THE door soft wash sale. Gate → price floor → pin (this company, inside the person's category limit, a pin on the map) → same key? →
 * the day is open → customer → deal → quote → link → audit note. Returns the `/q` link the rep opens for the homeowner to sign.
 */
export async function sellSoftWashAtPin(admin: SupabaseClient, actor: SoftWashActor, input: SoftWashSaleInput, now = new Date()): Promise<SoftWashSaleResult> {
  const orgId = actor.org_id
  const db = orgDb(admin, orgId)
  const gate = await softWashGate(admin, actor)
  if (!gate.ok) return gate
  const s = gate.settings
  const priceProblem = softWashPriceRefusal(input.priceCents, s)
  if (priceProblem) return { ok: false, status: 400, error: priceProblem }
  const priceCents = input.priceCents ?? s.priceCents

  // The pin: read-only first; nothing is written for a pin this person may not work.
  if (!(await leadInScope(admin, orgId, categoryScopeOf(actor as never), input.leadId))) return { ok: false, status: 404, error: 'House not found' }
  const { data: l, error: lErr } = await db.from('leads').select('id, homeowner_name, phone, email, address_text, lat, lng, customer_id').eq('id', input.leadId).maybeSingle()
  if (lErr) return { ok: false, status: 503, error: 'Could not load the house. Try again.' }
  const lead = l as LeadRow | null
  if (!lead) return { ok: false, status: 404, error: 'House not found' }
  if (lead.lat == null || lead.lng == null || !(lead.address_text ?? '').trim()) return { ok: false, status: 409, error: 'This house needs an address on the map first.' }

  // Same request again (double tap, a retry after a lost answer): the sale it already made.
  try {
    const have = await quoteForKey(admin, orgId, input.requestKey)
    if (have) return await answerExisting(admin, actor, have, input, priceCents, now, false)
  } catch (e) {
    console.error('[soft-wash] key check failed', e)
    return { ok: false, status: 503, error: 'Could not check this sale. Try again.' }
  }

  // The day must be one the sub works with room left (counted now, from the database).
  let open: { today: string; days: string[] }
  try {
    open = await loadSoftWashOpenDays(admin, orgId, s, now)
  } catch (e) {
    console.error('[soft-wash] open days failed', e)
    return { ok: false, status: 503, error: 'Could not check the wash days. Try again.' }
  }
  if (!open.days.includes(input.date)) return { ok: false, status: 409, error: 'That day is full or not a wash day. Pick another day.' }

  const template = await loadTemplate(admin, orgId, s.templateId as string)
  if (!template || !template.active) return { ok: false, status: 409, error: 'Soft wash isn’t set up yet. Ask the office to finish Settings → Jobs & plans → Soft wash at the door.' }

  // Customer: the canvass deal rule, with what the rep typed at the door.
  const customerId = await customerIdForLead(admin, orgId, { id: lead.id, customer_id: lead.customer_id, homeowner_name: input.name, phone: input.phone, email: input.email, address_text: lead.address_text })
  if (!customerId) return { ok: false, status: 500, error: 'Could not save the customer. Try again.' }

  // Deal: this person's empty soft wash deal on this pin from the last 10 minutes (a retry after a failed quote), else a new one.
  let opportunityId: string | null = null
  {
    const { data: recent, error } = await db
      .from('opportunities')
      .select('id, notes')
      .eq('lead_id', lead.id)
      .eq('owner_user_id', actor.id)
      .eq('status', 'open')
      .gte('created_at', new Date(now.getTime() - REUSE_DEAL_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(5)
    if (error) return { ok: false, status: 503, error: 'Could not check for a sale you just started. Try again.' }
    const mine = ((recent ?? []) as Array<{ id: string; notes: string | null }>).filter((o) => o.notes === SOFT_WASH_DEAL_NOTE)
    if (mine.length > 0) {
      const { data: quoted, error: qErr } = await db.from('proposals').select('opportunity_id').in('opportunity_id', mine.map((o) => o.id))
      if (qErr) return { ok: false, status: 503, error: 'Could not check for a sale you just started. Try again.' }
      const has = new Set(((quoted ?? []) as Array<{ opportunity_id: string | null }>).map((q) => q.opportunity_id))
      opportunityId = mine.find((o) => !has.has(o.id))?.id ?? null
    }
  }
  if (!opportunityId) {
    const { data: opp, error } = await insertOpportunityRow(admin, orgId, {
      org_id: orgId,
      lead_id: lead.id,
      customer_id: customerId,
      // The rep who sold it is the closer: sale credit's source (lib/deal-sale-credit.ts reads owner_user_id); the later pay branch pays the rep's 25% from it.
      owner_user_id: actor.id,
      setter_user_id: null,
      status: 'open',
      address_text: lead.address_text,
      lat: lead.lat,
      lng: lead.lng,
      notes: SOFT_WASH_DEAL_NOTE,
    }, 'id')
    opportunityId = (opp as { id?: string } | null)?.id ?? null
    if (error || !opportunityId) return { ok: false, status: 500, error: 'Could not save the sale. Try again.' }
  }

  // The quote: one recurring line on the soft wash template, priced at the door, on the chosen day.
  const created = await createProposal(
    admin,
    { userId: actor.id, orgId, actor },
    {
      proposal: { customer_name: input.name, customer_email: input.email, customer_phone: input.phone, customer_address: lead.address_text, opportunity_id: opportunityId, title: template.name },
      lineItems: [{ service_plan_template_id: template.id, plan_start_date: input.date, plan_weekday: weekdayOfYmd(input.date), unit_price: priceCents / 100, name: template.name, description: '' }],
      sourceKey: `${SOFT_WASH_KEY_PREFIX}${input.requestKey}`,
      softWashTemplateId: template.id,
    }
  )
  if (!created.ok) {
    if (created.status === 409 && created.error === 'duplicate_source_key') {
      // Two taps at the very same instant: the other request made the quote; hand back ITS link.
      try {
        const winner = await quoteForKey(admin, orgId, input.requestKey)
        if (winner) return await answerExisting(admin, actor, winner, input, priceCents, now, true)
      } catch (e) {
        console.error('[soft-wash] winner lookup failed', e)
      }
      return { ok: false, status: 503, error: 'Could not finish the sale. Try again.' }
    }
    return { ok: false, status: created.status >= 500 ? 503 : 400, error: created.error }
  }
  const proposal = created.proposal as { id: string; proposal_number?: string | null }

  // The agreement's terms (the customer reads them on the signing page and in the signed copy; no cancel-before-scheduled clause), and
  // the hold: the quote ends when its day stops being held, so a late signature can never take a day sold to someone else since.
  const terms = (await companyAsksForCard(admin, orgId)) ? withSavedCardTerms(s.terms) : s.terms
  const { error: tErr } = await db.from('proposals').update({ terms_conditions: terms, expires_at: holdEnd(now) }).eq('id', proposal.id)
  if (tErr) {
    console.error('[soft-wash] terms / hold not saved', tErr)
    return { ok: false, status: 503, error: 'Could not finish the sale. Tap Sell again.' }
  }

  let url: string
  try {
    url = (await createQuoteLink(admin, orgId, proposal.id, actor.id, 1, now, { keepToken: true, expiresAt: holdEnd(now) })).url
  } catch (e) {
    console.error('[soft-wash] link failed', e)
    return { ok: false, status: 503, error: 'The sale is saved but the signing page could not open. Tap Sell again.' }
  }
  // Out with the customer = sent (the stamp the quote-link route writes).
  await db.from('proposals').update({ status: 'sent', sent_at: now.toISOString() }).eq('id', proposal.id).eq('status', 'draft')

  // Audit row on the deal (no price: field roles read deal notes).
  await db.from('activities').insert({ org_id: orgId, lead_id: lead.id, customer_id: customerId, opportunity_id: opportunityId, user_id: actor.id, type: 'status_change', body: `Soft wash sold at the door for ${washDayLabel(input.date)}${proposal.proposal_number ? ` (quote ${proposal.proposal_number})` : ''}. Waiting for the customer to sign.` })

  return { ok: true, url, proposalId: proposal.id, proposalNumber: proposal.proposal_number ?? null, date: input.date, priceCents, reused: false }
}

/** How far ahead "upcoming" soft wash visits are looked for when a sub is picked (the visit window plus moves). */
const UPCOMING_DAYS = 90

/** Upcoming (today on, scheduled) soft wash visits on `crew` (null = still on no crew): what picking / changing the sub would move. Read errors throw. */
export async function loadUpcomingSoftWashVisits(admin: SupabaseClient, orgId: string, crew: string | null, now = new Date()): Promise<Array<{ id: string; day: string }>> {
  const today = ymdInZone(now, await loadOrgTimeZone(admin, orgId))
  const { softWashPlanVisits } = await import('@/lib/soft-wash-capacity')
  return (await softWashPlanVisits(admin, orgId, today, addDaysYmd(today, UPCOMING_DAYS), { crew })).filter((v) => v.status === 'scheduled')
}

/** Upcoming soft wash visits still on no crew. */
export function loadUnassignedSoftWashVisits(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Array<{ id: string; day: string }>> {
  return loadUpcomingSoftWashVisits(admin, orgId, null, now)
}

/**
 * The sub was just picked or changed in the setup (owner, 2026-12-20/21): upcoming soft wash visits on `fromCrew` (null = on no crew;
 * an id = the previous sub's, only when the owner said yes) go to `toSub`, in one conditional write per chunk (only rows still on
 * `fromCrew` and scheduled, so a visit the office moved in between keeps its crew), with an audit row. Their crew-day link then lists
 * them (it reads the visit's crew live). Returns how many moved. Throws on a read / write error.
 */
export async function moveUpcomingSoftWashVisits(admin: SupabaseClient, orgId: string, toSub: string, userId: string, fromCrew: string | null, now = new Date()): Promise<number> {
  if (fromCrew === toSub) return 0
  const ids = (await loadUpcomingSoftWashVisits(admin, orgId, fromCrew, now)).map((v) => v.id)
  if (ids.length === 0) return 0
  const db = orgDb(admin, orgId)
  let moved: string[] = []
  for (const part of chunks(ids)) {
    let q = db.from('work_orders').update({ assigned_sub_id: toSub, stop_order: null }).in('id', part).eq('status', 'scheduled')
    q = fromCrew === null ? q.is('assigned_sub_id', null) : q.eq('assigned_sub_id', fromCrew)
    const { data, error } = await q.select('id')
    if (error) throw new Error(`soft wash: assign visits: ${error.message}`)
    moved = moved.concat(((data ?? []) as Array<{ id: string }>).map((r) => r.id))
  }
  if (moved.length) {
    const { writeAudit } = await import('@/lib/ai-connector/audit')
    const what = fromCrew === null ? 'on no crew' : 'from the previous soft wash sub'
    await writeAudit(admin, { orgId, userId, clientId: null, tool: 'soft_wash.assign_to_sub', recordIds: moved, result: 'ok', detail: `${moved.length} upcoming soft wash visit(s) ${what} assigned to the soft wash sub` }).catch((e) =>
      console.error('[soft wash] audit row not written for assign', { orgId, error: e })
    )
  }
  return moved.length
}

/** Upcoming soft wash visits on no crew go to the sub just picked. */
export function assignUnassignedSoftWashVisits(admin: SupabaseClient, orgId: string, subId: string, userId: string, now = new Date()): Promise<number> {
  return moveUpcomingSoftWashVisits(admin, orgId, subId, userId, null, now)
}
