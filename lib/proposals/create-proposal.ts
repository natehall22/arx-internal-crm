import type { SupabaseClient } from '@supabase/supabase-js'
import { computeFinancedContractTotal } from '@/lib/financing'
import { roundMoney } from '@/lib/money'
import { ownListIdOrNull, PRICE_BOOK_READ_MESSAGE, PriceBookReadError, priceQuoteLines } from '@/lib/price-list-server'
import { cleanRecurringLines } from '@/lib/quotes/recurring-lines'
import { isRecurringLine } from '@/lib/quotes/recurring'
import { legacyProposalMoneyFields, proposalSalesTaxFields } from '@/lib/sales-tax-server'
import { loadOrgProfile, roofingOr, t } from '@/lib/org-profile'
import { isMissingColumn } from '@/lib/supabase/errors'
import { isMissingFunction } from '@/lib/org-settings'
import { assessQuote, chargeEditsOf, type QuoteAssessment, type QuotePricingSettings } from '@/lib/quote-pricing'
import { loadQuotePricing, mayPriceFreely, PRICE_CHECK_UNKNOWN, priceLockReady, QuotePricingReadError, settlePriceState } from '@/lib/quote-pricing-db'

/**
 * THE proposal create writer (moved out of POST /api/proposals/builder unchanged, 2026-12-02). The builder's POST and the roof
 * measure "Generate estimate" draft (/api/ai/generate-estimate) both call `createProposal`; never insert a proposal anywhere else.
 * The caller does the auth, the sales-doc bar and the deal check; this checks the fields, prices the lines from the price book,
 * computes the money (sales tax: proposalSalesTaxFields / legacyProposalMoneyFields, both computeProposalTotals) and writes.
 */

/** Said after a save when the server changed a price or an automatic charge (never on a save it left alone). */
export const PRICE_NOTE = 'Some prices were updated from your price book.'

/** Unique index on proposals (org_id, estimate_source_key): one quote per roof measure drawing (migration 202612020120). */
export const ESTIMATE_SOURCE_KEY_INDEX = 'proposals_estimate_source_key_uniq'

export type CreateProposalResult =
  | { ok: true; proposal: Record<string, any>; priceNote?: string; priceApproval?: Record<string, unknown> }
  | { ok: false; status: number; error: string; code?: string }

/** The person saving (the price lock asks whether they may price freely). */
export type Actor = { id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }

export type PriceLock = { on: false } | { on: true; free: boolean; settings: QuotePricingSettings }

/** Is the price lock on for this company (and the migration there)? Off = nothing in the save changes. Settings that cannot be read THROW (QuotePricingReadError): the save answers 503, it never assumes "off". */
export async function priceLockFor(admin: SupabaseClient, orgId: string, actor: Actor): Promise<PriceLock> {
  const settings = await loadQuotePricing(admin, orgId)
  if (!settings.lockPrices) return { on: false }
  if (!(await priceLockReady(admin, orgId))) {
    console.error('[builder] the price lock is on but migration 202612030020 is not applied; saving without it')
    return { on: false }
  }
  return { on: true, free: await mayPriceFreely(admin, actor), settings }
}

/** Lines as the lock sees them: only a lock-on save keeps `price_reason` (a browser never names these columns otherwise). `list_price` and `auto_kind` are always the server's to write (priceQuoteLines drops the browser's). */
export function withoutLockFields<T extends Record<string, unknown>>(lines: readonly T[]): T[] {
  return lines.map((l) => { const { list_price: _a, price_reason: _b, ...rest } = l as Record<string, unknown>; return rest as T })
}

/**
 * After the proposal and its lines are saved with the lock on: decide the approval state from the STORED rows and log the changes. The
 * browser's own numbers play no part. A quote that was asked to go out ("sent") is marked sent here, only now, only when the gate is clear
 * (nothing is written and then taken back); a check that could not finish leaves it unsent and says so.
 */
export async function settleAndGate(admin: SupabaseClient, orgId: string, proposalId: string, actor: Actor, free: boolean, band: number, send: { wanted: boolean; sentAtBefore: string | null } | null) {
  const r = await settlePriceState(admin, orgId, proposalId, actor, free)
  if (r.error || !r.assessment) return { failed: true as const, error: r.error ?? 'failed' }
  let notSent = false
  let sentNow: { status: string; sent_at: string } | null = null
  if (send?.wanted) {
    if (r.blocked) notSent = true
    else {
      // Only the first time: a quote that was ever sent keeps its original date.
      const patch = { status: 'sent', sent_at: send.sentAtBefore ?? new Date().toISOString() }
      const { data, error } = await admin.from('proposals').update(patch).eq('id', proposalId).eq('org_id', orgId).select('id')
      if (error || (data ?? []).length === 0) return { failed: true as const, error: error?.message ?? 'not updated' }
      sentNow = patch
    }
  }
  return { failed: false as const, sentNow, summary: { state: r.state, belowPercent: r.assessment.belowPercent, bandPercent: band, listTotalCents: r.assessment.listTotalCents, quotedNetCents: r.assessment.quotedNetCents, ...(notSent ? { notSent: true } : {}) } }
}

export const PRICE_CHECK_FAILED = 'Your changes were saved, but the price check could not finish, so the quote was not sent. Try again in a moment.'

const SOLD_SQUARE_FIELDS = [
  'measured_squares',
  'sold_waste_percent',
  'sold_squares',
  'recommended_order_squares',
] as const

export function stripSoldSquareFields<T extends Record<string, unknown>>(proposal: T): T {
  const next = { ...proposal }
  for (const field of SOLD_SQUARE_FIELDS) {
    delete next[field]
  }
  return next as T
}

export function missingSoldSquareColumn(error: { message?: string } | null | undefined): boolean {
  const message = String(error?.message || '').toLowerCase()
  return SOLD_SQUARE_FIELDS.some((field) => message.includes(field))
}

export async function mergeFinancingIntoProposal(
  adminClient: SupabaseClient,
  orgId: string,
  proposal: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const baseTotal = roundMoney(Number(proposal.total) || 0)
  const financingAvailable = Boolean(proposal.financing_available)
  const programId = (proposal.financing_program_id as string | null | undefined) || null

  if (!financingAvailable) {
    return {
      financing_program_id: null,
      financing_lender_name: null,
      dealer_fee_percent: null,
      dealer_fee_amount: 0,
      financed_contract_total: baseTotal,
      monthly_payment: null,
    }
  }

  let financing_program_id: string | null = null
  let financing_lender_name: string | null = null
  let dealer_fee_percent: number | null = null
  let dealer_fee_amount = 0
  let financed_contract_total = baseTotal
  let rate = Number(proposal.financing_rate ?? 0)
  let months = Number(proposal.financing_term_months ?? 60)

  if (programId) {
    const { data: program } = await adminClient
      .from('financing_programs')
      .select('*')
      .eq('id', programId)
      .eq('org_id', orgId)
      .eq('active', true)
      .maybeSingle()

    if (program) {
      const comp = computeFinancedContractTotal(baseTotal, program.dealer_fee_percent)
      financing_program_id = program.id
      financing_lender_name = program.lender_name
      dealer_fee_percent = Number(program.dealer_fee_percent)
      dealer_fee_amount = comp.dealerFeeAmount
      financed_contract_total = comp.financedContractTotal
      rate = Number(program.financing_rate)
      months = Number(program.term_months) || 60
    } else {
      const comp = computeFinancedContractTotal(baseTotal, null)
      dealer_fee_amount = comp.dealerFeeAmount
      financed_contract_total = comp.financedContractTotal
    }
  } else {
    const comp = computeFinancedContractTotal(baseTotal, null)
    dealer_fee_amount = comp.dealerFeeAmount
    financed_contract_total = comp.financedContractTotal
  }

  const principal = financed_contract_total
  const monthlyRate = rate / 100 / 12
  let monthly_payment: number | null = null
  if (months > 0) {
    if (monthlyRate === 0) monthly_payment = roundMoney(principal / months)
    else {
      monthly_payment = roundMoney(
        (principal * (monthlyRate * Math.pow(1 + monthlyRate, months))) /
          (Math.pow(1 + monthlyRate, months) - 1)
      )
    }
  }

  return {
    financing_program_id,
    financing_lender_name,
    dealer_fee_percent,
    dealer_fee_amount,
    financed_contract_total,
    financing_rate: rate,
    financing_term_months: months,
    monthly_payment,
  }
}

/** One proposal_line_items row from a builder line (POST and PUT). `taxable` only when the builder sent it (company rates). */
export function proposalLineItemRow(item: any, index: number, orgId: string, proposalId: string): Record<string, unknown> {
  const qty = Number(item.quantity)
  const unitPrice = Number(item.unit_price)
  const lineTotal = Number(item.line_total)
  return {
    org_id: orgId,
    proposal_id: proposalId,
    pricebook_item_id: item.pricebook_item_id || null,
    category: String(item.category ?? 'General').trim() || 'General',
    name: String(item.name ?? 'Line item').trim() || 'Line item',
    description: item.description != null ? String(item.description) : '',
    unit: String(item.unit ?? 'each').trim() || 'each',
    quantity: Number.isFinite(qty) ? qty : 0,
    unit_price: Number.isFinite(unitPrice) ? roundMoney(unitPrice) : 0,
    line_total: Number.isFinite(lineTotal) ? roundMoney(lineTotal) : 0,
    is_adder: item.is_adder || false,
    show_to_customer: item.show_to_customer ?? false,
    sort_order: index,
    ...(typeof item.taxable === 'boolean' ? { taxable: item.taxable } : {}),
    // Quote approval flags: written only when set, so a roofing save sends and stores exactly what it did before.
    // Size option the rep tapped (stamped from the price book by priceQuoteLines, never taken from the browser).
    ...(typeof item.price_option_name === 'string' && item.price_option_name ? { price_option_key: typeof item.price_option_key === 'string' ? item.price_option_key : null, price_option_name: item.price_option_name, price_option_price: roundMoney(Number(item.price_option_price) || 0) } : {}),
    // Automatic small-order line (stamped by priceQuoteLines) and the area a quantity came from: written only when set, so a save without them never names the columns.
    ...(item.auto_kind === 'small_order' ? { auto_kind: 'small_order' } : {}),
    // Price lock (migration 202612030020): the price book's price and the reason, written only by a lock-on save.
    ...(typeof item.list_price === 'number' && Number.isFinite(item.list_price) ? { list_price: roundMoney(item.list_price) } : {}),
    ...(typeof item.price_reason === 'string' && item.price_reason.trim() ? { price_reason: item.price_reason.trim().slice(0, 300) } : {}),
    ...(Number.isFinite(Number(item.measured_sqft)) && Number(item.measured_sqft) > 0 ? { measured_sqft: roundMoney(Number(item.measured_sqft)) } : {}),
    ...(item.is_optional === true ? { is_optional: true, optional_default_on: item.optional_default_on === true } : {}),
    // Recurring service line (already checked by cleanRecurringLines): written only when set.
    ...(typeof item.service_plan_template_id === 'string' && item.service_plan_template_id ? { service_plan_template_id: item.service_plan_template_id, plan_start_date: item.plan_start_date, plan_weekday: item.plan_weekday ?? null } : {}),
  }
}

/**
 * The next P-<n> for this company. SQL `next_proposal_number` (migration 202612020120: a per-company counter whose row lock
 * serializes saves). Before it is applied: the highest P-<n> + 1 (the old COUNT(*) + 1 repeated a number after a delete).
 */
export async function nextProposalNumber(adminClient: SupabaseClient, orgId: string): Promise<string> {
  const { data, error } = await adminClient.rpc('next_proposal_number', { p_org_id: orgId })
  if (!error && typeof data === 'string' && data) return data
  if (error && !isMissingFunction(error)) throw new Error(`proposal number: ${error.message}`)
  // Highest by NUMBER (text order puts P-100000 before P-99999), read in pages so no company is cut off at 1,000 rows.
  let highest = 0
  for (let from = 0; ; from += 1000) {
    const { data: page, error: readError } = await adminClient
      .from('proposals')
      .select('proposal_number')
      .eq('org_id', orgId)
      .like('proposal_number', 'P-%')
      .order('id')
      .range(from, from + 999)
    if (readError) throw new Error(`proposal number: ${readError.message}`)
    const rows = (page as Array<{ proposal_number?: string | null }> | null) ?? []
    for (const r of rows) {
      const m = /^P-(\d{1,15})$/.exec(String(r.proposal_number ?? ''))
      if (m) highest = Math.max(highest, Number(m[1]))
    }
    if (rows.length < 1000) break
  }
  const next = highest + 1
  return `P-${next < 100000 ? String(next).padStart(5, '0') : String(next)}`
}

export type CreateProposalInput = { proposal: any; lineItems: any; sourceKey?: string | null; roofMeasurementId?: string | null; smallOrderEdits?: Record<string, unknown> | null; softWashTemplateId?: string | null }

/** What `createProposal` would write, worked out WITHOUT writing (no proposal number taken): the AI connector's draft_quote preview reads this, so its preview and the save are the same code. */
export type ProposalPlan = { cleanProposal: Record<string, unknown>; savedLines: Record<string, unknown>[]; priceAdjusted: boolean; lock: PriceLock }

export async function planProposal(
  adminClient: SupabaseClient,
  caller: { userId: string; orgId: string; actor: Actor },
  input: CreateProposalInput
): Promise<{ ok: true; plan: ProposalPlan } | { ok: false; status: number; error: string; code?: string }> {
  const { userId, orgId, actor } = caller
  const { proposal, lineItems } = input
  const smallOrderEdits = input.smallOrderEdits ?? null
  const sourceKey = input.sourceKey || null
  const roofMeasurementId = input.roofMeasurementId || null
  const orgProfile = await loadOrgProfile(adminClient, orgId)

  // Validate required fields
  if (!proposal.customer_name?.trim()) {
    return { ok: false, status: 400, error: 'Customer name is required' }
  }
  if (!proposal.customer_address?.trim()) {
    return { ok: false, status: 400, error: 'Customer address is required' }
  }

  // Clean up proposal data - ensure required fields are not empty. (The proposal number is taken by createProposal, only when it writes.)
  const cleanProposal: Record<string, unknown> = {
    org_id: orgId,
    created_by: userId,
    customer_name: proposal.customer_name.trim(),
    customer_email: proposal.customer_email?.trim() || null,
    customer_phone: proposal.customer_phone?.trim() || null,
    customer_address: proposal.customer_address.trim(),
    opportunity_id: proposal.opportunity_id || null,
    title: proposal.title || roofingOr(orgProfile, 'Roofing Proposal', t(orgProfile, 'proposal')),
    status: 'draft',
    subtotal: roundMoney(proposal.subtotal || 0),
    discount_amount: roundMoney(proposal.discount_amount || 0),
    discount_percent: proposal.discount_percent || 0,
    tax_rate: proposal.tax_rate || 0,
    tax_amount: roundMoney(proposal.tax_amount || 0),
    total: roundMoney(proposal.total || 0),
    financing_available: proposal.financing_available || false,
    financing_program_id: proposal.financing_program_id || null,
    financing_term_months: proposal.financing_term_months || null,
    financing_rate: proposal.financing_rate || null,
    monthly_payment: proposal.monthly_payment ? roundMoney(proposal.monthly_payment) : null,
    scope_of_work: proposal.scope_of_work || null,
    materials_description: proposal.materials_description || null,
    warranty_info: proposal.warranty_info || null,
    measured_squares: proposal.measured_squares != null ? Number(proposal.measured_squares) : null,
    sold_waste_percent: proposal.sold_waste_percent != null ? Number(proposal.sold_waste_percent) : null,
    sold_squares: proposal.sold_squares != null ? Number(proposal.sold_squares) : null,
    recommended_order_squares:
      proposal.recommended_order_squares != null ? Number(proposal.recommended_order_squares) : null,
    accent_color: proposal.accent_color || '#4f46e5',
  }

  // Price list this quote was built from (only when the browser sent one that is this company's own).
  const quoteListId = await ownListIdOrNull(adminClient, orgId, proposal.pricebook_id)
  if (quoteListId) cleanProposal.pricebook_id = quoteListId
  // The price book prices the lines (size option, quantity break, automatic small-order line): lib/price-list-server.ts priceQuoteLines.
  let lock: PriceLock
  try {
    lock = await priceLockFor(adminClient, orgId, actor)
  } catch (e) {
    if (e instanceof QuotePricingReadError) {
      console.error('[builder] price settings unreadable, save refused', e.message)
      return { ok: false, status: 503, error: PRICE_CHECK_UNKNOWN }
    }
    throw e
  }
  let priced: Awaited<ReturnType<typeof priceQuoteLines>> | null = null
  try {
    priced = Array.isArray(lineItems) ? await priceQuoteLines(adminClient, orgId, lock.on ? (lineItems as Record<string, unknown>[]) : withoutLockFields(lineItems as Record<string, unknown>[]), { withList: lock.on, smallOrderEdits }) : null
  } catch (e) {
    if (e instanceof PriceBookReadError) {
      console.error('[builder] price book unreadable, save refused', e.message)
      return { ok: false, status: 503, error: PRICE_BOOK_READ_MESSAGE }
    }
    throw e
  }
  // The small-order rules are frozen onto the quote (customer page, fingerprint and approval read only this copy).
  if (priced && Object.keys(priced.smallOrderRules).length > 0) cleanProposal.small_order_rules = priced.smallOrderRules
  const stampedLines = priced ? priced.lines : lineItems
  // Recurring (service plan) lines: checked against the template + company switches, saved with no one-time amount. With the lock on the template's price is stamped as their list price.
  let recurringChecked: Awaited<ReturnType<typeof cleanRecurringLines>> | null
  try {
    recurringChecked = Array.isArray(stampedLines) ? await cleanRecurringLines(adminClient, orgId, stampedLines as Record<string, unknown>[], { withList: lock.on, ...(input.softWashTemplateId ? { softWashTemplateId: input.softWashTemplateId } : {}) }) : null
  } catch (e) {
    console.error('[builder] recurring line check failed', e)
    return { ok: false, status: 503, error: PRICE_CHECK_UNKNOWN }
  }
  if (recurringChecked && !recurringChecked.ok) return { ok: false, status: 400, error: recurringChecked.error }
  const savedLines = recurringChecked ? recurringChecked.lines : stampedLines
  // Price lock: every price that differs from the price book (recurring lines: from the plan's price) needs a reason before anything is written.
  // The approval decision itself is made AFTER the save from the stored rows (settleAndGate), never from these numbers.
  const assessment: QuoteAssessment | null = lock.on && Array.isArray(savedLines) ? assessQuote({ lines: savedLines as never, discountAmount: Number(cleanProposal.discount_amount) || 0, discountPercent: Number(cleanProposal.discount_percent) || 0, settings: lock.settings, free: lock.free, chargeEdits: chargeEditsOf(priced?.smallOrderRules) }) : null
  if (assessment?.refusal) return { ok: false, status: 400, error: assessment.refusal, code: 'price_reason_needed' }

  // Company sales-tax rates: the server recomputes the money fields (lib/sales-tax-server.ts). Legacy quotes: unchanged.
  const taxFields = await proposalSalesTaxFields(adminClient, orgId, cleanProposal.opportunity_id ? { ...proposal, opportunity_id: cleanProposal.opportunity_id } : proposal, Array.isArray(lineItems) ? ((priced?.adjusted ? priced.lines : (lineItems as Record<string, unknown>[])) as Record<string, unknown>[]).filter((li) => !isRecurringLine(li)) : [])
  if (taxFields) Object.assign(cleanProposal, taxFields)
  // The server changed a price or added a small-order line and this company has no saved tax rates: recompute the money from the lines.
  else if (priced?.adjusted) Object.assign(cleanProposal, legacyProposalMoneyFields(cleanProposal, priced.lines.filter((li) => !isRecurringLine(li))))

  const financingMerged = await mergeFinancingIntoProposal(adminClient, orgId, {
    ...cleanProposal,
    financing_program_id: proposal.financing_program_id,
  })
  Object.assign(cleanProposal, financingMerged)

  // The roof measure draft's key + saved drawing (migration 202612020120): written only when given, dropped if not there yet.
  if (sourceKey) cleanProposal.estimate_source_key = sourceKey
  if (roofMeasurementId) cleanProposal.roof_measurement_id = roofMeasurementId

  return { ok: true, plan: { cleanProposal, savedLines: (Array.isArray(savedLines) ? savedLines : []) as Record<string, unknown>[], priceAdjusted: priced?.adjusted === true, lock } }
}

export async function createProposal(
  adminClient: SupabaseClient,
  caller: { userId: string; orgId: string; actor: Actor },
  input: CreateProposalInput
): Promise<CreateProposalResult> {
  const { orgId, actor } = caller
  const sourceKey = input.sourceKey || null
  const planned = await planProposal(adminClient, caller, input)
  if (!planned.ok) return planned
  const { cleanProposal, savedLines, lock } = planned.plan
  cleanProposal.proposal_number = await nextProposalNumber(adminClient, orgId)

  // Create the proposal
  let { data: newProposal, error: proposalError } = await adminClient
    .from('proposals')
    .insert(cleanProposal)
    .select()
    .single()

  if (proposalError && (isMissingColumn(proposalError, 'estimate_source_key') || isMissingColumn(proposalError, 'roof_measurement_id'))) {
    delete cleanProposal.estimate_source_key
    delete cleanProposal.roof_measurement_id
    ;({ data: newProposal, error: proposalError } = await adminClient
      .from('proposals')
      .insert(cleanProposal)
      .select()
      .single())
  }

  if (proposalError && missingSoldSquareColumn(proposalError)) {
    ;({ data: newProposal, error: proposalError } = await adminClient
      .from('proposals')
      .insert(stripSoldSquareFields(cleanProposal))
      .select()
      .single())
  }

  if (proposalError) {
    console.error('Proposal creation error:', proposalError)
    if (sourceKey && proposalError.code === '23505' && String(proposalError.message || '').includes(ESTIMATE_SOURCE_KEY_INDEX)) {
      return { ok: false, status: 409, error: 'duplicate_source_key' }
    }
    return { ok: false, status: 400, error: `Failed to create proposal: ${proposalError.message}` }
  }

  // Create line items (required for a coherent proposal — rollback on failure)
  if (savedLines && savedLines.length > 0) {
    const lineItemsToInsert = savedLines.map((item: any, index: number) => proposalLineItemRow(item, index, orgId, newProposal.id))

    const { error: lineItemsError } = await adminClient
      .from('proposal_line_items')
      .insert(lineItemsToInsert)

    if (lineItemsError) {
      console.error('Line items creation error:', lineItemsError)
      await adminClient.from('proposals').delete().eq('id', newProposal.id).eq('org_id', orgId)
      return { ok: false, status: 400, error: `Failed to save proposal line items: ${lineItemsError.message}` }
    }
  }
  const gate = lock.on ? await settleAndGate(adminClient, orgId, newProposal.id, actor, lock.free, lock.settings.repBandPercent, null) : null
  if (gate?.failed) console.error('[builder] price check after create failed', gate.error) // the quote is a draft: nothing went out, and the send gate recomputes on its own
  return { ok: true, proposal: newProposal, ...(planned.plan.priceAdjusted ? { priceNote: PRICE_NOTE } : {}), ...(gate && !gate.failed ? { priceApproval: gate.summary } : {}) }
}
