/**
 * Price book item saves — the ONE writer for adding and changing an item. The price-book editor (`/api/admin/proposals`
 * POST/PATCH type 'adder') and the AI connector's price-book tools both call it; the gate (`canEditProposalSettings`) stays in
 * each caller. Cost columns (cost_price, material_cost, labor_cost, profit_margin_percent) are written only for people with
 * reports:financials (`canSeeFinancials`); everyone else's cost fields are ignored.
 *
 * `buildPricebookItemInsert` / `buildPricebookItemUpdate` work out the exact row and write nothing, so a preview can show the
 * same values the save writes. Moved from the route word for word (2026-12-18); behaviour unchanged.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { canSeeFinancials } from '@/lib/financials-access'
import { serviceUnitNotReadyMessage } from '@/lib/industry-profiles'
import { isComputedOrderLineKey } from '@/lib/materials-order-lines'
import { defaultShowToCustomer, loadOrgProfile, roofingOr, t } from '@/lib/org-profile'
import { cleanPriceOptions, optionsFloorPrice } from '@/lib/price-list'
import { cleanPricingRules, ownListIdOrNull, PRICING_RULES_NOT_READY, pricingRulesColumnsReady } from '@/lib/price-list-server'
import { saveAddOnReplaces, saveDefaultVendor } from '@/lib/pricebook-default-vendor'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'

export type ItemCaller = { id: string; role: string; custom_role_id?: string | null }
export type ItemFail = { ok: false; status: number; error: string; code?: string }
export type ItemSaved = { ok: true; item: Record<string, unknown>; warning?: string }

const ROOFING_RULES_REFUSAL = 'Pricing rules are not offered for this company.'
/** Quantity breaks, small order charges and coverage are for the other industries: the roofing price book never takes them, whatever a request says. */
async function rulesRefusedForRoofing(admin: SupabaseClient, orgId: string, rules: unknown): Promise<boolean> {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules) || Object.keys(rules as object).length === 0) return false
  return roofingOr(await loadOrgProfile(admin, orgId), true, false)
}

const mayWriteCostsOf = (admin: SupabaseClient, caller: ItemCaller) => canSeeFinancials(admin, { id: caller.id, role: caller.role, custom_role_id: caller.custom_role_id ?? null })

/**
 * "Needs ordering" (migration 202612010090) is saved on its own, after the item itself, so the item saves whether or not the column
 * exists yet. Sent only for companies that are not roofing. Returns a plain warning when the person ticked it and it could not be
 * saved; a false value on a database without the column is nothing to report.
 */
async function saveNeedsOrdering(admin: SupabaseClient, orgId: string, id: string, value: unknown): Promise<string | null> {
  if (typeof value !== 'boolean') return null
  const { error } = await orgDb(admin, orgId).from('pricebook_items').update({ needs_ordering: value }).eq('id', id)
  if (!error) return null
  if (isMissingColumn(error, 'needs_ordering')) return value ? 'The item was saved, but "Needs ordering" could not be saved yet (a database update is pending).' : null
  console.error('Error saving needs_ordering:', error)
  return 'The item was saved, but "Needs ordering" could not be saved. Try again.'
}

/** The cost columns, only for people with reports:financials (everyone else's cost fields are ignored). Mutates `row`. */
function applyCosts(row: Record<string, unknown>, data: Record<string, any>, mayWriteCosts: boolean) {
  if (mayWriteCosts && (data.material_cost || data.labor_cost)) {
    row.cost_price = (parseFloat(data.material_cost) || 0) + (parseFloat(data.labor_cost) || 0)
  }
  if (mayWriteCosts && data.material_cost) {
    row.material_cost = parseFloat(data.material_cost)
  }
  if (mayWriteCosts && data.labor_cost) {
    row.labor_cost = parseFloat(data.labor_cost)
  }
  if (mayWriteCosts && data.profit_margin_percent) {
    row.profit_margin_percent = parseFloat(data.profit_margin_percent)
  }
}

function applyManagerSpo(row: Record<string, unknown>, data: Record<string, any>) {
  const managerSpoOn = !!(data.is_commissionable && data.manager_spo_enabled)
  row.manager_spo_enabled = managerSpoOn
  row.manager_spo_percent = managerSpoOn && data.manager_spo_percent != null && data.manager_spo_percent !== '' ? parseFloat(data.manager_spo_percent) : null
}

/** The row a new item would be inserted as (writes nothing). */
export async function buildPricebookItemInsert(admin: SupabaseClient, orgId: string, caller: ItemCaller, data: Record<string, any>): Promise<{ ok: true; insert: Record<string, unknown> } | ItemFail> {
  if (data?.replaces_order_line && !isComputedOrderLineKey(data.replaces_order_line)) return { ok: false, status: 400, error: 'That order line does not exist.' }
  // The price list this item goes in: the one chosen (must be this company's), else the default.
  const chosenListId = await ownListIdOrNull(admin, orgId, data.pricebook_id)
  if (data.pricebook_id && !chosenListId) {
    return { ok: false, status: 409, error: 'That price list is retired or does not exist. Restore it to add items.' }
  }
  const { data: pricebook } = chosenListId ? { data: { id: chosenListId } } : await orgDb(admin, orgId).from('pricebooks').select('id').eq('is_default', true).single()

  // Size options (lib/price-list.ts): the item's own price is its lowest option ("from $45").
  const options = cleanPriceOptions(data.price_options)
  if (!options.ok) return { ok: false, status: 400, error: options.error }
  // Pricing rules (quantity breaks, small order charge, coverage; labor hours and kit only with reports:financials). Only what the editor sent.
  if (await rulesRefusedForRoofing(admin, orgId, data.pricing_rules)) return { ok: false, status: 400, error: ROOFING_RULES_REFUSAL }
  const mayWriteCosts = await mayWriteCostsOf(admin, caller)
  const rules = await cleanPricingRules(admin, orgId, data.pricing_rules, {
    canSeeCosts: mayWriteCosts,
    hasOptions: !!options.value,
    unit: data.price_type === 'percentage' ? 'percent' : data.unit,
    pricebookId: chosenListId ?? null,
  })
  if (!rules.ok) return { ok: false, status: 400, error: rules.error }
  if (Object.keys(rules.patch).length > 0 && !(await pricingRulesColumnsReady(admin, orgId))) return { ok: false, status: 409, error: PRICING_RULES_NOT_READY, code: 'pricing_rules_not_ready' }

  // Commission: is_commissionable=true with no percent/cap = flows through the regular comp plan (commission_percent=null);
  // with percent/cap = custom commission (does NOT flow through the comp plan); is_commissionable=false = no commission at all.
  let commissionPercent = null
  let commissionCap = null
  if (data.is_commissionable) {
    if (data.commission_percent) commissionPercent = parseFloat(data.commission_percent)
    if (data.commission_cap) commissionCap = parseFloat(data.commission_cap)
  }

  // Build insert object - only include optional fields if they have values
  const insertData: Record<string, unknown> = {
    pricebook_id: (pricebook as { id?: string } | null)?.id,
    name: data.name,
    category: data.category || 'addons',
    item_type: 'addon', // Required field for pricebook_items
    unit: data.price_type === 'percentage' ? 'percent' : data.unit || 'each',
    unit_price: options.value ? optionsFloorPrice(options.value) : parseFloat(data.unit_price) || 0,
    ...(options.value ? { price_options: options.value } : {}),
    ...rules.patch,
    ...(typeof data.description === 'string' && data.description.trim() ? { description: data.description.trim().slice(0, 500) } : {}),
    is_adder: true,
    adder_category: data.adder_category || 'Other',
    price_type: data.price_type || 'fixed',
    is_commissionable: data.is_commissionable ?? true,
    show_to_customer: typeof data.show_to_customer === 'boolean' ? data.show_to_customer : defaultShowToCustomer(await loadOrgProfile(admin, orgId)), // Customer visibility: roofing hides add-ons by default, other companies list every line
    // Sales tax (lib/sales-tax.ts): the default for lines added from this item; changeable per line on a quote.
    is_taxable: data.is_taxable !== false,
    // Labor flag (lib/labor-line.ts): only written when the editor sent it.
    ...(typeof data.is_labor === 'boolean' ? { is_labor: data.is_labor } : {}),
    visibility: 'sales_reps',
    active: true,
  }
  applyCosts(insertData, data, mayWriteCosts)
  if (commissionPercent !== null) insertData.commission_percent = commissionPercent
  if (commissionCap !== null) insertData.commission_cap = commissionCap
  applyManagerSpo(insertData, data)
  return { ok: true, insert: insertData }
}

/** Add an item (the price-book editor's POST). */
export async function createPricebookItem(admin: SupabaseClient, orgId: string, caller: ItemCaller, data: Record<string, any>): Promise<ItemSaved | ItemFail> {
  const built = await buildPricebookItemInsert(admin, orgId, caller, data)
  if (!built.ok) return built
  const insertData = built.insert
  const { data: newAdder, error: adderError } = await orgDb(admin, orgId).from('pricebook_items').insert(insertData).select().single()
  if (adderError) {
    const notReady = serviceUnitNotReadyMessage(adderError, insertData.unit)
    if (notReady) return { ok: false, status: 409, error: notReady, code: 'unit_not_ready' }
    console.error('Error creating adder:', adderError)
    return { ok: false, status: 500, error: `Failed to create ${t(await loadOrgProfile(admin, orgId), 'addOn').toLowerCase()}: ${adderError.message}` }
  }
  const id = (newAdder as { id: string }).id
  const needsOrderingWarning = await saveNeedsOrdering(admin, orgId, id, data.needs_ordering)
  const vendorWarning = await saveDefaultVendor(admin, orgId, id, data)
  const replaces = await saveAddOnReplaces(admin, orgId, id, data)
  const warning = [needsOrderingWarning, vendorWarning, replaces.ok ? replaces.warning : replaces.error].filter(Boolean).join(' ')
  return { ok: true, item: newAdder as Record<string, unknown>, ...(warning ? { warning } : {}) }
}

/** The values an edit would write to item `data.id` (writes nothing). */
export async function buildPricebookItemUpdate(admin: SupabaseClient, orgId: string, caller: ItemCaller, data: Record<string, any>): Promise<{ ok: true; update: Record<string, unknown> } | ItemFail> {
  if (data?.replaces_order_line && !isComputedOrderLineKey(data.replaces_order_line)) return { ok: false, status: 400, error: 'That order line does not exist.' }
  let commissionPercent = null
  let commissionCap = null
  if (data.is_commissionable) {
    if (data.commission_percent) commissionPercent = parseFloat(data.commission_percent)
    if (data.commission_cap) commissionCap = parseFloat(data.commission_cap)
  }

  const options = cleanPriceOptions(data.price_options)
  if (!options.ok) return { ok: false, status: 400, error: options.error }
  if (await rulesRefusedForRoofing(admin, orgId, data.pricing_rules)) return { ok: false, status: 400, error: ROOFING_RULES_REFUSAL }
  const mayWriteCosts = await mayWriteCostsOf(admin, caller)
  const rules = await cleanPricingRules(admin, orgId, data.pricing_rules, {
    canSeeCosts: mayWriteCosts,
    itemId: typeof data.id === 'string' ? data.id : null,
    hasOptions: !!options.value,
    unit: data.price_type === 'percentage' ? 'percent' : data.unit,
  })
  if (!rules.ok) return { ok: false, status: 400, error: rules.error }
  if (Object.keys(rules.patch).length > 0 && !(await pricingRulesColumnsReady(admin, orgId))) return { ok: false, status: 409, error: PRICING_RULES_NOT_READY, code: 'pricing_rules_not_ready' }

  // The new columns (price_options, description) are touched only when the editor sent something for them, or the item
  // already has something there (so it can be cleared). A plain edit of an item without them — every roofing item — never
  // names the columns, so this code does not depend on migration 202611220030 being applied first.
  const sentDescription = typeof data.description === 'string' ? data.description.trim() : ''
  let existingNew: { price_options?: unknown; description?: unknown } | null = null
  if (!options.value || !sentDescription) {
    const { data: cur, error: curErr } = await orgDb(admin, orgId).from('pricebook_items').select('price_options, description').eq('id', data.id).maybeSingle()
    existingNew = curErr ? null : (cur as { price_options?: unknown; description?: unknown } | null)
  }
  const touchOptions = !!options.value || (Array.isArray(existingNew?.price_options) && (existingNew!.price_options as unknown[]).length > 0)
  const touchDescription = !!sentDescription || (typeof existingNew?.description === 'string' && (existingNew.description as string).length > 0)

  const updateData: Record<string, unknown> = {
    name: data.name,
    category: data.category || 'addons',
    unit: data.price_type === 'percentage' ? 'percent' : data.unit || 'each',
    unit_price: options.value ? optionsFloorPrice(options.value) : parseFloat(data.unit_price) || 0,
    ...(touchOptions ? { price_options: options.value } : {}),
    ...rules.patch,
    ...(touchDescription ? { description: sentDescription.slice(0, 500) || null } : {}),
    adder_category: data.adder_category || 'Other',
    price_type: data.price_type || 'fixed',
    is_commissionable: data.is_commissionable ?? true,
    show_to_customer: typeof data.show_to_customer === 'boolean' ? data.show_to_customer : defaultShowToCustomer(await loadOrgProfile(admin, orgId)), // Customer visibility: roofing hides add-ons by default, other companies list every line
    ...(typeof data.is_taxable === 'boolean' ? { is_taxable: data.is_taxable } : {}),
    ...(typeof data.is_labor === 'boolean' ? { is_labor: data.is_labor } : {}),
    commission_percent: commissionPercent,
    commission_cap: commissionCap,
  }
  applyCosts(updateData, data, mayWriteCosts)
  applyManagerSpo(updateData, data)
  return { ok: true, update: updateData }
}

/** Change an item (the price-book editor's PATCH). Only an item of this company: the update is company-scoped. */
export async function updatePricebookItem(admin: SupabaseClient, orgId: string, caller: ItemCaller, data: Record<string, any>): Promise<ItemSaved | ItemFail> {
  const built = await buildPricebookItemUpdate(admin, orgId, caller, data)
  if (!built.ok) return built
  const updateData = built.update
  const { data: updatedAdder, error: updateError } = await orgDb(admin, orgId).from('pricebook_items').update(updateData).eq('id', data.id).select().single()
  if (updateError) {
    const notReady = serviceUnitNotReadyMessage(updateError, updateData.unit)
    if (notReady) return { ok: false, status: 409, error: notReady, code: 'unit_not_ready' }
    console.error('Error updating adder:', updateError)
    return { ok: false, status: 500, error: `Failed to update ${t(await loadOrgProfile(admin, orgId), 'addOn').toLowerCase()}: ${updateError.message}` }
  }
  const needsOrderingWarning = await saveNeedsOrdering(admin, orgId, data.id, data.needs_ordering)
  // Only for an item this company owns: the update above is org-scoped and returned the row.
  const vendorWarning = updatedAdder ? await saveDefaultVendor(admin, orgId, data.id, data) : null
  const replaces = updatedAdder ? await saveAddOnReplaces(admin, orgId, data.id, data) : null
  const warning = [needsOrderingWarning, vendorWarning, replaces ? (replaces.ok ? replaces.warning : replaces.error) : null].filter(Boolean).join(' ')
  return { ok: true, item: updatedAdder as Record<string, unknown>, ...(warning ? { warning } : {}) }
}

/**
 * Retire (active=false) or restore an item. A retired item leaves the quote builder, the instant estimate, the price-book
 * editor's lists and the package editor's item picker (they read `active` items only); quotes, invoices and plans already made
 * keep their lines. Conditional on the opposite state, so a second tap is a "no change" answer, never a flip back.
 */
export async function setPricebookItemActive(admin: SupabaseClient, orgId: string, id: string, active: boolean): Promise<{ ok: true } | ItemFail> {
  // A blank `active` counts as active (as every reader treats it): retire matches "not false", restore matches false.
  const q = orgDb(admin, orgId).from('pricebook_items').update({ active }).eq('id', id)
  const { data, error } = await (active ? q.eq('active', false) : q.not('active', 'is', false)).select('id')
  if (error) {
    console.error('Error retiring price book item:', error)
    return { ok: false, status: 500, error: 'The item could not be saved.' }
  }
  if (!Array.isArray(data) || data.length === 0) return { ok: false, status: 409, error: active ? 'This item is not retired.' : 'This item is already retired.' }
  return { ok: true }
}
