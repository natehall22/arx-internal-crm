/**
 * Price book + service plan template / package tools (owner-approved exception to "no settings tools", Nathan 2026-12-18).
 * Two read tools (to find ids) and five change tools that only PREPARE (writeTool); the person taps Approve in the CRM.
 * No new write path lives here — each tool calls the screen's own writer behind the screen's own gate:
 *   add_price_book_item / change_price_book_item → createPricebookItem / updatePricebookItem (lib/pricebook-item-save.ts, the
 *     writer behind /api/admin/proposals POST/PATCH; gate canEditProposalSettings; cost fields only with reports:financials)
 *   retire_price_book_item → setPricebookItemActive (active=false / restore; nothing is deleted)
 *   save_plan_template / save_package → planTemplateSave (preview) + saveTemplate (lib/service-plans-db.ts, the writer behind
 *     /api/admin/service-plan-templates; gate canManageTemplates = admin / owner). Plans already sold keep their copy; the AI
 *     never pushes a template to sold plans ("Update plans" stays on the screen).
 * Field roles are refused first (deny before grant). Every id the AI sends is loaded company-scoped (orgDb).
 */
import { z } from 'zod'

import { writeTool } from '@/lib/ai-connector/changes'
import { ID, ToolError, type ChangePreview, type McpTool, type ToolContext } from '@/lib/ai-connector/tools/types'
import { optPlain, plain } from '@/lib/ai-connector/tools/writes'
import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import { sameValue } from '@/lib/change-log'
import { canSeeFinancials } from '@/lib/financials-access'
import { hasAtMost2Decimals } from '@/lib/invoice-lines'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { loadOrgProfile } from '@/lib/org-profile'
import { activeTrades, loadOrgTrades } from '@/lib/org-trades'
import { canEditProposalSettings, canViewProposalSettings } from '@/lib/price-list-access'
import { loadPriceLists } from '@/lib/price-list-server'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import { buildPricebookItemInsert, buildPricebookItemUpdate, createPricebookItem, setPricebookItemActive, updatePricebookItem, type ItemCaller, type ItemFail } from '@/lib/pricebook-item-save'
import { formatMoney } from '@/lib/purchase-orders'
import { loadHourlyOrgFacts } from '@/lib/hourly-billing-db'
import { cleanPriceOptions } from '@/lib/price-list'
import { isMissingColumn } from '@/lib/supabase/errors'
import { DEFAULT_TERM_MONTHS, MAX_INCLUDED_SERVICES, MAX_PER_YEAR, MAX_TERM_MONTHS, type IncludedService } from '@/lib/service-packages'
import { BILLING_BASES, BILLING_BASIS_LABELS, SERVICE_FREQUENCIES, SERVICE_FREQUENCY_LABELS, monthDayLabel, type BillingBasis, type PlanPricing, type PricingTier, type Season, type ServicePlanTemplate } from '@/lib/service-plans'
import { canManageTemplates, resolveServicePlanAccess } from '@/lib/service-plans-access'
import { loadTemplate, loadTemplates, planTemplateSave, saveTemplate, type TemplateSavePlan } from '@/lib/service-plans-db'
import { orgDb } from '@/lib/supabase/org-db'
import { isSuperAdmin } from '@/lib/super-admin'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { isFieldRole } from '@/lib/threads/visibility'

const REFUSED = 'You do not have permission to make this change in the app, so the AI cannot either.'
const link = (label: string, path: string) => ({ label, path })
const money = (n: unknown) => formatMoney(Math.round(Number(n ?? 0) * 100))
const yesNo = (v: unknown) => (v === true ? 'Yes' : v === false ? 'No' : '(empty)')
const dollars = z.number().finite().min(0).max(1_000_000).refine(hasAtMost2Decimals, 'Prices are in dollars and cents')
/** A typed name used as a LIKE pattern matches only itself (% and _ are literal). */
const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`)
const PRICE_LOCK_WARNING = 'Quotes already sent keep the prices they were quoted at. If the company\'s price lock is on, quotes not sent yet are checked against the new price.'

/** Deny before grant: a field role never changes prices or plans, whatever else they hold. */
async function denyFieldRole(ctx: ToolContext) {
  const viewer = await resolveThreadViewer(ctx.admin, ctx.profile)
  if (isFieldRole(viewer)) throw new ToolError('denied', REFUSED, 'field_role')
}

const callerOf = (ctx: ToolContext): ItemCaller => ({ id: ctx.userId, role: ctx.profile.role, custom_role_id: (ctx.profile as { custom_role_id?: string | null }).custom_role_id ?? null })

/** A writer's refusal as a tool answer (404 = the not-found answer; never a raw database message for 500s). */
function refusal(r: ItemFail | { ok: false; status: number; error: string }, reason: string): ToolError {
  if (r.status === 404) return new ToolError('not_found', undefined, reason)
  if (r.status === 403) return new ToolError('denied', REFUSED, reason)
  if (r.status >= 500) return new ToolError('unavailable', r.status === 503 ? r.error : 'Not saved. Something went wrong; try again in the app.', reason)
  return new ToolError('bad_input', r.error, reason)
}

/* ---- price book ------------------------------------------------------------------------------------------------------ */

type ItemRow = Record<string, unknown> & { id: string; name: string | null; pricebook_id: string | null; active: boolean | null; unit: string | null; unit_price: number | string | null; price_type: string | null; price_options: unknown }

/** The price-book editor's door (`/api/admin/proposals` POST/PATCH): canEditProposalSettings; costs only with reports:financials. */
async function priceBookGate(ctx: ToolContext) {
  await denyFieldRole(ctx)
  if (!canEditProposalSettings(ctx.profile.role)) throw new ToolError('denied', REFUSED, 'no_permission')
  const caller = callerOf(ctx)
  return { caller, canSeeCosts: await canSeeFinancials(ctx.admin, caller) }
}

async function loadItem(ctx: ToolContext, id: string): Promise<ItemRow> {
  const { data } = await orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('*').eq('id', id).maybeSingle()
  if (!data) throw new ToolError('not_found')
  return data as ItemRow
}

/** The list's plain name for a one-line summary ("Default Pricebook"). */
async function listPlainName(ctx: ToolContext, id: unknown): Promise<string> {
  const lists = await loadPriceLists(ctx.admin, ctx.orgId, { includeRetired: true })
  return lists.find((x) => x.id === id)?.name ?? 'the price list'
}

async function listName(ctx: ToolContext, id: unknown): Promise<string> {
  const lists = await loadPriceLists(ctx.admin, ctx.orgId, { includeRetired: true })
  const l = lists.find((x) => x.id === id)
  return l ? `${l.name}${l.is_default ? ' (default)' : ''}${l.retired_at ? ' (retired)' : ''}` : 'Price list'
}

/** Units and categories the editor offers this company (its industry profile; roof-square units only with squares pricing on). The item's own current value stays allowed. */
async function choices(ctx: ToolContext) {
  const profile = await loadOrgProfile(ctx.admin, ctx.orgId)
  const squares = await isOrgFeatureOn(ctx.orgId, 'squaresPricing')
  return {
    units: profile.pricebook.units.filter((u) => squares || (u.value !== 'square' && u.value !== 'sqft')).map((u) => u.value),
    categories: [...profile.pricebook.adderCategories],
  }
}
function checkChoice(value: string | undefined, allowed: string[], current: unknown, what: string) {
  if (value === undefined || value === current || allowed.includes(value)) return
  throw new ToolError('bad_input', `That ${what} is not offered. Pick one of: ${allowed.join(', ')}.`, `bad_${what}`)
}

const COST_KEYS = ['material_cost', 'labor_cost', 'profit_margin_percent'] as const
function refuseCostsWithoutAccess(a: Record<string, unknown>, canSeeCosts: boolean) {
  if (!canSeeCosts && COST_KEYS.some((k) => a[k] !== undefined)) throw new ToolError('denied', 'Costs and margins need financial access in the app, so the AI cannot set them for you either.', 'cost_fields')
}

const ITEM_LABELS: Record<string, string> = {
  name: 'Name',
  unit_price: 'Price',
  unit: 'Unit',
  adder_category: 'Category',
  category: 'Section',
  description: 'Description',
  is_taxable: 'Sales tax by default',
  show_to_customer: 'Shown to the customer',
  price_type: 'Price type',
  price_options: 'Size options',
  is_commissionable: 'Commissionable',
  commission_percent: 'Custom commission %',
  commission_cap: 'Commission cap',
  manager_spo_enabled: 'Manager SPO',
  manager_spo_percent: 'Manager SPO %',
  is_labor: 'Labor item',
  cost_price: 'Cost',
  material_cost: 'Material cost',
  labor_cost: 'Labor cost',
  profit_margin_percent: 'Profit margin %',
}
const MONEY_FIELDS = new Set(['unit_price', 'cost_price', 'material_cost', 'labor_cost', 'commission_cap'])
const COST_FIELD_LIST = ['cost_price', 'material_cost', 'labor_cost', 'profit_margin_percent'] as const

function showItemValue(field: string, v: unknown, priceType: unknown): string {
  if (v === null || v === undefined || v === '') return '(empty)'
  if (typeof v === 'boolean') return yesNo(v)
  if (field === 'unit_price' && priceType === 'percentage') return `${Number(v)}%`
  if (MONEY_FIELDS.has(field)) return money(v)
  if (Array.isArray(v)) return v.map((o) => (o && typeof o === 'object' ? `${(o as { label?: string }).label ?? ''} ${money((o as { price?: unknown }).price)}`.trim() : String(o))).join(', ') || '(none)'
  return String(v)
}
/** Numbers from the database may come back as text: equal when they are the same number. */
function sameItemValue(a: unknown, b: unknown): boolean {
  const num = (x: unknown) => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x))) ? Number(x) : null)
  const na = num(a)
  const nb = num(b)
  if (na !== null && nb !== null) return na === nb
  return sameValue(a === '' ? null : a, b === '' ? null : b)
}

const cleanedOptions = (raw: unknown) => {
  const r = cleanPriceOptions(raw)
  return r.ok ? (r.value ?? null) : raw
}

/**
 * Time-and-materials time not yet billed is priced from the CURRENT item (lib/hourly-billing-db.ts): every hour-unit item
 * (machines), the trip-charge item, and any item a job uses as its labor rate. A read that fails counts as "yes" (the person
 * is told rather than not).
 */
async function billsUnbilledTime(ctx: ToolContext, item: ItemRow): Promise<boolean> {
  if (item.unit === 'hour') return true
  try {
    const facts = await loadHourlyOrgFacts(ctx.admin, ctx.orgId)
    if (facts.settings.tripChargeItemId === item.id) return true
  } catch {
    return true
  }
  const { data, error } = await orgDb(ctx.admin, ctx.orgId).from('production_jobs').select('id').eq('hourly_rate_item_id', item.id).limit(1)
  if (error) return !isMissingColumn(error, 'hourly_rate_item_id')
  return Array.isArray(data) && data.length > 0
}
const UNBILLED_TIME_WARNING = 'Time not yet billed on jobs that use this rate bills at the new price. Quotes and invoices already made are not changed.'

const itemFields = {
  unit: z.string().max(40).optional(),
  category: z.string().max(60).optional(),
  description: optPlain(500),
  taxable: z.boolean().optional(),
  material_cost: dollars.optional(),
  labor_cost: dollars.optional(),
  profit_margin_percent: z.number().finite().min(0).max(100).optional(),
}
const itemProps = {
  unit: { type: 'string', description: 'Unit (each, linear ft, hour, ... — one the company\'s price book offers). Default: each' },
  category: { type: 'string', description: 'Category the price book shows it under (one the company offers)' },
  description: { type: 'string', maxLength: 500 },
  taxable: { type: 'boolean', description: 'Charge sales tax by default on lines made from it (default true)' },
  material_cost: { type: 'number', minimum: 0, description: 'Dollars. Only for people with financial access' },
  labor_cost: { type: 'number', minimum: 0, description: 'Dollars. Only for people with financial access' },
  profit_margin_percent: { type: 'number', minimum: 0, maximum: 100, description: 'Only for people with financial access' },
}

const addItemSchema = z.object({ list_id: z.string().regex(ID).optional(), name: plain(120), price: dollars, ...itemFields }).strict()

async function addItemInput(ctx: ToolContext, a: z.infer<typeof addItemSchema>) {
  const g = await priceBookGate(ctx)
  refuseCostsWithoutAccess(a, g.canSeeCosts)
  const c = await choices(ctx)
  checkChoice(a.unit, c.units, undefined, 'unit')
  checkChoice(a.category, c.categories, undefined, 'category')
  const data: Record<string, unknown> = {
    name: a.name,
    unit_price: a.price,
    price_type: 'fixed',
    is_commissionable: true,
    ...(a.list_id ? { pricebook_id: a.list_id } : {}),
    ...(a.unit ? { unit: a.unit } : {}),
    ...(a.category ? { adder_category: a.category } : {}),
    ...(a.description ? { description: a.description } : {}),
    ...(a.taxable !== undefined ? { is_taxable: a.taxable } : {}),
    ...(g.canSeeCosts ? Object.fromEntries(COST_KEYS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]])) : {}),
  }
  // An id from the AI that is not this company's list is the same answer as no such list.
  if (a.list_id && !(await loadPriceLists(ctx.admin, ctx.orgId, { includeRetired: true })).some((l) => l.id === a.list_id)) throw new ToolError('not_found')
  const built = await buildPricebookItemInsert(ctx.admin, ctx.orgId, g.caller, data)
  if (!built.ok) throw refusal(built, 'item_refused')
  if (!built.insert.pricebook_id) throw new ToolError('bad_input', 'This company has no default price list. Pick a price list.', 'no_list')
  return { ...g, data, row: built.insert }
}

export const addPriceBookItem = writeTool({
  name: 'add_price_book_item',
  title: 'Add a price book item',
  description: 'Adds an item to one of the company\'s price lists (default list if none is given), with a fixed price in dollars. Costs and margins only for people with financial access. Use list_price_book to find list ids.',
  inputSchema: {
    type: 'object',
    properties: { list_id: { type: 'string', description: 'Price list id from list_price_book (default: the company\'s default list)' }, name: { type: 'string', maxLength: 120 }, price: { type: 'number', minimum: 0, description: 'Dollars per unit' }, ...itemProps },
    required: ['name', 'price'],
    additionalProperties: false,
  },
  schema: addItemSchema,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const g = await addItemInput(ctx, a)
      const r = g.row
      const { data: same } = await orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('id').eq('pricebook_id', r.pricebook_id).eq('active', true).ilike('name', likeEscape(String(r.name))).limit(1)
      return {
        title: 'Add a price book item',
        summary: `Add "${String(r.name)}" — ${money(r.unit_price)} per ${r.unit} to ${await listPlainName(ctx, r.pricebook_id)}`,
        lines: [
          { label: 'Price list', value: await listName(ctx, r.pricebook_id) },
          { label: 'Name', value: String(r.name) },
          { label: 'Price', value: `${money(r.unit_price)} per ${r.unit}` },
          { label: 'Category', value: String(r.adder_category) },
          ...(r.description ? [{ label: 'Description', value: String(r.description) }] : []),
          { label: 'Sales tax by default', value: yesNo(r.is_taxable) },
          { label: 'Shown to the customer', value: yesNo(r.show_to_customer) },
          { label: 'Commissionable', value: yesNo(r.is_commissionable) },
          ...COST_FIELD_LIST.filter((f) => r[f] !== undefined).map((f) => ({ label: ITEM_LABELS[f], value: showItemValue(f, r[f], 'fixed') })),
        ],
        links: [link('Open the price book', '/admin/pricing?tab=price-book')],
        recordIds: [String(r.pricebook_id)],
        warnings: (same ?? []).length > 0 ? ['An item with this name is already on this price list.'] : [],
      }
    },
    async apply(ctx, a) {
      const g = await addItemInput(ctx, a)
      const r = await createPricebookItem(ctx.admin, ctx.orgId, g.caller, g.data)
      if (!r.ok) throw refusal(r, 'item_refused')
      const id = String(r.item.id)
      return { summary: `Price book item "${g.row.name}" added.${r.warning ? ` ${r.warning}` : ''}`, links: [link('Open the price book', '/admin/pricing?tab=price-book')], recordIds: [String(g.row.pricebook_id), id] }
    },
  },
})

const changeItemSchema = z
  .object({ item_id: z.string().regex(ID), name: plain(120).optional(), price: dollars.optional(), ...itemFields })
  .strict()
  .refine((a) => Object.keys(a).some((k) => k !== 'item_id'), { message: 'Say what to change' })

/** The item as it is, with the AI's changes on top, in the shape the editor sends — so the writer changes nothing else. */
async function changeItemInput(ctx: ToolContext, a: z.infer<typeof changeItemSchema>) {
  const g = await priceBookGate(ctx)
  refuseCostsWithoutAccess(a, g.canSeeCosts)
  const item = await loadItem(ctx, a.item_id)
  if (item.active === false) throw new ToolError('bad_input', 'This item is retired. Restore it first (retire_price_book_item with restore true).', 'retired')
  const hasOptions = Array.isArray(item.price_options) && item.price_options.length > 0
  if (a.price !== undefined && hasOptions) throw new ToolError('bad_input', 'This item is priced by size options. Change its prices on the price book screen.', 'has_options')
  if (a.unit !== undefined && item.price_type === 'percentage') throw new ToolError('bad_input', 'This item is a percentage of the quote; it has no unit.', 'percent_unit')
  const c = await choices(ctx)
  checkChoice(a.unit, c.units, item.unit, 'unit')
  checkChoice(a.category, c.categories, item.adder_category, 'category')
  const keep = (k: string) => (item[k] === undefined ? {} : { [k]: item[k] })
  const data: Record<string, unknown> = {
    id: item.id,
    name: a.name ?? item.name,
    category: item.category,
    unit: a.unit ?? item.unit,
    unit_price: a.price ?? item.unit_price,
    ...(hasOptions ? { price_options: item.price_options } : {}),
    description: a.description !== undefined ? a.description : (item.description ?? ''),
    adder_category: a.category ?? item.adder_category,
    price_type: item.price_type,
    ...keep('is_commissionable'),
    ...(typeof item.show_to_customer === 'boolean' ? { show_to_customer: item.show_to_customer } : {}),
    ...(a.taxable !== undefined ? { is_taxable: a.taxable } : typeof item.is_taxable === 'boolean' ? { is_taxable: item.is_taxable } : {}),
    ...(typeof item.is_labor === 'boolean' ? { is_labor: item.is_labor } : {}),
    ...keep('commission_percent'),
    ...keep('commission_cap'),
    ...keep('manager_spo_enabled'),
    ...keep('manager_spo_percent'),
    ...(g.canSeeCosts ? Object.fromEntries(COST_KEYS.map((k) => [k, a[k] !== undefined ? a[k] : item[k]])) : {}),
  }
  const built = await buildPricebookItemUpdate(ctx.admin, ctx.orgId, g.caller, data)
  if (!built.ok) throw refusal(built, 'item_refused')
  // Size options are compared cleaned on both sides: re-saving the same options is no change.
  const changed = Object.keys(built.update).filter((k) => (k === 'price_options' ? !sameValue(cleanedOptions(item[k]), built.update[k] ?? null) : !sameItemValue(item[k], built.update[k])))
  if (changed.length === 0) throw new ToolError('bad_input', 'That is already how the item is. Nothing to change.', 'no_change')
  const timeRate = changed.includes('unit_price') && (await billsUnbilledTime(ctx, item))
  return { ...g, item, data, update: built.update, changed, timeRate }
}

export const changePriceBookItem = writeTool({
  name: 'change_price_book_item',
  title: 'Change a price book item',
  description: 'Changes an item\'s name, price (dollars), unit, category, description or sales-tax default; costs and margins only for people with financial access. Only the fields you give change. Items priced by size options change their prices on the screen. Use list_price_book to find item ids.',
  inputSchema: {
    type: 'object',
    properties: { item_id: { type: 'string', description: 'Item id from list_price_book' }, name: { type: 'string', maxLength: 120 }, price: { type: 'number', minimum: 0, description: 'Dollars per unit (a percentage item: the percent)' }, ...itemProps },
    required: ['item_id'],
    additionalProperties: false,
  },
  schema: changeItemSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const g = await changeItemInput(ctx, a)
      const pt = g.item.price_type
      return {
        title: 'Change a price book item',
        summary: `Change "${g.item.name ?? 'Item'}" on ${await listPlainName(ctx, g.item.pricebook_id)}`,
        lines: [
          { label: 'Item', value: g.item.name ?? 'Item' },
          { label: 'Price list', value: await listName(ctx, g.item.pricebook_id) },
          // Old → new for every value the save changes (cost lines exist only when the person may see and set costs).
          ...g.changed.map((f) => ({ label: ITEM_LABELS[f] ?? f, value: `${showItemValue(f, g.item[f], pt)} → ${showItemValue(f, g.update[f], pt)}` })),
        ],
        links: [link('Open the price book', '/admin/pricing?tab=price-book')],
        recordIds: [g.item.id],
        warnings: [...(g.changed.includes('unit_price') ? [PRICE_LOCK_WARNING] : []), g.timeRate ? UNBILLED_TIME_WARNING : 'Quotes, invoices and plans already made are not changed.'],
      }
    },
    async apply(ctx, a) {
      const g = await changeItemInput(ctx, a)
      const r = await updatePricebookItem(ctx.admin, ctx.orgId, g.caller, g.data)
      if (!r.ok) throw refusal(r, 'item_refused')
      return { summary: `Price book item "${g.data.name}" changed.${r.warning ? ` ${r.warning}` : ''}`, links: [link('Open the price book', '/admin/pricing?tab=price-book')], recordIds: [g.item.id] }
    },
  },
})

const retireSchema = z.object({ item_id: z.string().regex(ID), restore: z.boolean().optional() }).strict()

async function retireInput(ctx: ToolContext, a: z.infer<typeof retireSchema>) {
  await priceBookGate(ctx)
  const item = await loadItem(ctx, a.item_id)
  const restore = a.restore === true
  if (restore && item.active !== false) throw new ToolError('bad_input', 'This item is not retired.', 'not_retired')
  if (!restore && item.active === false) throw new ToolError('bad_input', 'This item is already retired.', 'already_retired')
  return { item, restore }
}

export const retirePriceBookItem = writeTool({
  name: 'retire_price_book_item',
  title: 'Retire (or restore) a price book item',
  description: 'Retires an item so it is no longer offered on new quotes; nothing is deleted, and quotes, invoices and plans already made keep their lines. With restore true, brings a retired item back.',
  inputSchema: {
    type: 'object',
    properties: { item_id: { type: 'string', description: 'Item id from list_price_book' }, restore: { type: 'boolean', description: 'True to bring a retired item back' } },
    required: ['item_id'],
    additionalProperties: false,
  },
  schema: retireSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const g = await retireInput(ctx, a)
      return {
        title: g.restore ? 'Restore a price book item' : 'Retire a price book item',
        summary: `${g.restore ? 'Restore' : 'Retire'} "${g.item.name ?? 'Item'}" on ${await listPlainName(ctx, g.item.pricebook_id)}`,
        lines: [
          { label: 'Item', value: g.item.name ?? 'Item' },
          { label: 'Price list', value: await listName(ctx, g.item.pricebook_id) },
          { label: 'Price', value: showItemValue('unit_price', g.item.unit_price, g.item.price_type) },
          { label: 'Change', value: g.restore ? 'Offered again on new quotes' : 'No longer offered on new quotes' },
        ],
        links: [link('Open the price book', '/admin/pricing?tab=price-book')],
        recordIds: [g.item.id],
        warnings: g.restore ? [] : ['Nothing is deleted. Quotes, invoices and plans already made keep their lines. The price book screen does not list retired items; ask the AI to restore it if needed.'],
      }
    },
    async apply(ctx, a) {
      const g = await retireInput(ctx, a)
      const r = await setPricebookItemActive(ctx.admin, ctx.orgId, g.item.id, g.restore)
      if (!r.ok) throw refusal(r, 'retire_refused')
      return { summary: `Price book item "${g.item.name ?? 'Item'}" ${g.restore ? 'restored' : 'retired'}.`, links: [link('Open the price book', '/admin/pricing?tab=price-book')], recordIds: [g.item.id] }
    },
  },
})

const listBookSchema = z.object({ list_id: z.string().regex(ID).optional(), search: z.string().max(80).optional(), include_retired: z.boolean().optional() }).strict()

export const listPriceBook: McpTool = {
  name: 'list_price_book',
  title: 'List price book items',
  description: 'The company\'s price lists and the items on one list (default list if none is given): ids, names, prices, units, categories. Costs and margins only for people with financial access. Up to 300 items.',
  inputSchema: {
    type: 'object',
    properties: { list_id: { type: 'string', description: 'Price list id (default: the default list)' }, search: { type: 'string', maxLength: 80, description: 'Only items whose name contains this' }, include_retired: { type: 'boolean', description: 'Also list retired items (to restore one)' } },
    additionalProperties: false,
  },
  schema: listBookSchema,
  readOnly: true,
  async run(ctx, a: z.infer<typeof listBookSchema>) {
    await denyFieldRole(ctx)
    // The price-book editor's own reading door (GET /api/admin/proposals).
    if (!canViewProposalSettings(ctx.profile.role)) throw new ToolError('denied')
    const lists = await loadPriceLists(ctx.admin, ctx.orgId, { includeRetired: true })
    const list = a.list_id ? lists.find((l) => l.id === a.list_id) : (lists.find((l) => l.is_default) ?? lists[0])
    if (a.list_id && !list) throw new ToolError('not_found')
    const canSeeCosts = await canSeeFinancials(ctx.admin, callerOf(ctx))
    let rows: Array<Record<string, unknown>> = []
    if (list) {
      let query = orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('*')
      // One list only (the editor's rule: with a single list, every item is on it).
      if (lists.length > 1) query = query.eq('pricebook_id', list.id)
      if (!a.include_retired) query = query.not('active', 'is', false)
      const q = (a.search ?? '').trim()
      if (q) query = query.ilike('name', `%${likeEscape(q)}%`)
      const { data } = await query.order('name').limit(301)
      rows = (data ?? []) as Array<Record<string, unknown>>
    }
    const items = stripPricebookCosts(rows.slice(0, 300), canSeeCosts).map((r) => ({
      id: r.id,
      name: wrapUntrusted(r.name, 120),
      price: r.unit_price == null ? null : Number(r.unit_price),
      price_type: r.price_type ?? 'fixed',
      unit: r.unit,
      category: r.adder_category ?? r.category,
      ...(Array.isArray(r.price_options) && r.price_options.length ? { has_size_options: true } : {}),
      ...(r.description ? { description: wrapUntrusted(r.description, 300) } : {}),
      taxable: r.is_taxable !== false,
      ...(r.active === false ? { retired: true } : {}),
      ...(canSeeCosts ? Object.fromEntries(COST_FIELD_LIST.filter((f) => r[f] != null).map((f) => [f, Number(r[f])])) : {}),
    }))
    return {
      data: {
        lists: lists.map((l) => ({ id: l.id, name: wrapUntrusted(l.name, 120), default: l.is_default, ...(l.retired_at ? { retired: true } : {}) })),
        list_id: list?.id ?? null,
        items,
        ...(rows.length > 300 ? { note: 'Showing the first 300. Use search to narrow.' } : {}),
        can_change: canEditProposalSettings(ctx.profile.role),
      },
      recordIds: list ? [list.id] : [],
    }
  },
}

/* ---- plan templates + packages ---------------------------------------------------------------------------------------- */

/** The template screen's door (`servicePlanRouteAuth('templates')`): service plans on, admin role or owner. */
async function templatesGate(ctx: ToolContext) {
  await denyFieldRole(ctx)
  const access = await resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)
  if (!access.feature) throw new ToolError('denied', REFUSED, 'feature_off')
  if (!canManageTemplates(access.feature, ctx.profile.role, isSuperAdmin(ctx.profile))) throw new ToolError('denied', 'Only an admin or owner can change plan templates and packages.', 'no_permission')
}

const isPackage = (t: Pick<ServicePlanTemplate, 'included_services'>) => (t.included_services ?? []).length > 0
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const tiersText = (p: PlanPricing | null | undefined) => (p?.tiers?.length ? p.tiers.map((t) => `${t.label} ${money(t.price)} ${BILLING_BASIS_LABELS[t.billingBasis] ?? ''}${t.conditions.length ? ' (when the home matches)' : ''}`.trim()).join('; ') : 'No set price (priced when sold)')
const seasonsText = (s: Season[] | null | undefined) => (s ?? []).map((x) => `${monthDayLabel(x.from)}–${monthDayLabel(x.to)} ${SERVICE_FREQUENCY_LABELS[x.frequency] ?? x.frequency}`).join('; ') || '(none)'
const includedText = (l: IncludedService[] | null | undefined, items: Map<string, string>) => (l ?? []).map((s) => `${s.name} ${s.per_year}×/yr (${s.months.map((m) => MONTHS[m - 1]).join(', ')})${s.item_id ? ` [price book item: ${items.get(s.item_id) ?? 'not found'}]` : ''}`).join('; ') || '(none)'

function showTemplateValue(field: string, v: unknown, trades: Map<string, string>, items: Map<string, string>): string {
  if (field === 'pricing') return tiersText(v as PlanPricing)
  if (field === 'seasons') return seasonsText(v as Season[])
  if (field === 'included_services') return includedText(v as IncludedService[], items)
  if (field === 'billing_basis') return BILLING_BASIS_LABELS[v as BillingBasis] ?? String(v)
  if (field === 'trade') return trades.get(String(v)) ?? String(v)
  if (field === 'taxable' || field === 'active') return yesNo(v)
  if (field === 'service_lines') return Array.isArray(v) && v.length ? v.join(', ') : '(none)'
  if (field === 'steps') return Array.isArray(v) ? `${v.length} step${v.length === 1 ? '' : 's'}` : '(none)'
  return v === null || v === undefined || v === '' ? '(empty)' : String(v)
}

/** Names of the price-book items a package's services point at (this company's only), so a changed link is visible in the preview. */
async function itemNames(ctx: ToolContext, ...lists: Array<IncludedService[] | null | undefined>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(lists.flatMap((l) => (l ?? []).map((s) => s.item_id)).filter((x): x is string => !!x)))
  if (!ids.length) return new Map()
  const { data } = await orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('id, name').in('id', ids)
  return new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name ?? 'Unnamed']))
}
const tradeNames = async (ctx: ToolContext) => new Map((await loadOrgTrades(ctx.admin, ctx.orgId)).map((t) => [t.slug, t.label]))
const keyOf = (label: string, taken: Set<string>) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([^a-z])/, 't_$1').slice(0, 34) || 'tier'
  let k = base
  for (let i = 2; taken.has(k); i++) k = `${base}_${i}`
  taken.add(k)
  return k
}

/** What a save would do (writes nothing): the writer's own plan, turned into the preview the person approves. */
async function templatePreview(ctx: ToolContext, kind: 'template' | 'package', id: string | null, body: Record<string, unknown>): Promise<{ plan: TemplateSavePlan; preview: ChangePreview }> {
  const planned = await planTemplateSave(ctx.admin, ctx.orgId, id, body)
  if (!planned.ok) throw refusal(planned, 'template_refused')
  const plan = planned.plan
  const trades = await tradeNames(ctx)
  const items = await itemNames(ctx, plan.old?.included_services, plan.pkgServices)
  const word = kind === 'package' ? 'package' : 'plan template'
  const editPath = kind === 'package' ? (plan.old ? `/admin/packages/${plan.old.id}` : '/admin/s/jobs#packages') : '/admin/s/jobs'
  if (plan.old) {
    if (plan.changes.length === 0) throw new ToolError('bad_input', `That is already how the ${word} is. Nothing to change.`, 'no_change')
    const pricing = plan.changes.some((c) => c.field === 'pricing')
    return {
      plan,
      preview: {
        title: `Change a ${word}`,
        lines: [{ label: kind === 'package' ? 'Package' : 'Template', value: plan.old.name }, ...plan.changes.map((c) => ({ label: c.label, value: `${showTemplateValue(c.field, c.old, trades, items)} → ${showTemplateValue(c.field, c.new, trades, items)}` }))],
        links: [link(`Open the ${word}`, editPath)],
        recordIds: [plan.old.id],
        warnings: [
          'Plans already sold keep their copy and price. Only plans sold from now on use this version (a quote line keeps the price it was quoted at). Changing sold plans is done on purpose with Update plans on the screen; the AI never does it.',
          ...(pricing ? [PRICE_LOCK_WARNING] : []),
        ],
      },
    }
  }
  const v = { ...plan.values, included_services: plan.pkgServices, term_months: plan.pkgTerm }
  const lines = [
    { label: 'Name', value: String(v.name ?? '') },
    { label: 'Service type', value: showTemplateValue('trade', v.trade, trades, items) },
    ...(kind === 'package'
      ? [
          { label: 'Monthly price', value: tiersText(v.pricing) },
          { label: 'Term', value: `${v.term_months ?? DEFAULT_TERM_MONTHS} months` },
          { label: 'Included services', value: includedText(v.included_services, items) },
        ]
      : [
          { label: 'Billed', value: showTemplateValue('billing_basis', v.billing_basis, trades, items) },
          { label: 'Prices', value: tiersText(v.pricing) },
          { label: 'Seasons', value: seasonsText(v.seasons) },
          ...(v.service_lines?.length ? [{ label: 'What\'s included', value: v.service_lines.join(', ') }] : []),
        ]),
    ...(v.description ? [{ label: 'Description', value: String(v.description) }] : []),
    { label: 'Sales tax', value: yesNo(v.taxable) },
    { label: 'Offered', value: yesNo(v.active !== false) },
  ]
  return { plan, preview: { title: `Add a ${word}`, lines, links: [link(`Open ${kind === 'package' ? 'packages' : 'plan templates'}`, kind === 'package' ? '/admin/s/jobs#packages' : '/admin/s/jobs')], recordIds: [], warnings: [] } }
}

async function saveFromPreview(ctx: ToolContext, kind: 'template' | 'package', id: string | null, body: Record<string, unknown>) {
  const { plan } = await templatePreview(ctx, kind, id, body)
  // The version the preview was built on: a template changed in between is refused (409), never overwritten.
  const r = await saveTemplate(ctx.admin, ctx.orgId, ctx.userId, id, plan.old ? { ...body, expectedUpdatedAt: plan.old.updated_at } : body)
  if (!r.ok) throw refusal(r, 'template_refused')
  return r.template
}

async function loadOwnTemplate(ctx: ToolContext, id: string, kind: 'template' | 'package') {
  const t = await loadTemplate(ctx.admin, ctx.orgId, id)
  if (!t) throw new ToolError('not_found')
  if (kind === 'package' && !isPackage(t)) throw new ToolError('bad_input', 'That is a plan template, not a package. Use save_plan_template.', 'not_package')
  if (kind === 'template' && isPackage(t)) throw new ToolError('bad_input', 'That is a membership package. Use save_package.', 'is_package')
  return t
}

const seasonSchema = z.object({ from: z.string().regex(/^\d{2}-\d{2}$/), to: z.string().regex(/^\d{2}-\d{2}$/), frequency: z.enum(SERVICE_FREQUENCIES) }).strict()
const priceSchema = z.object({ label: plain(60), price: dollars }).strict()
const templateSchema = z
  .object({
    template_id: z.string().regex(ID).optional(),
    name: plain(120).optional(),
    trade: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
    description: optPlain(2000),
    whats_included: z.array(plain(120)).max(30).optional(),
    billing: z.enum(BILLING_BASES).optional(),
    taxable: z.boolean().optional(),
    seasons: z.array(seasonSchema).min(1).max(12).optional(),
    prices: z.array(priceSchema).min(1).max(10).optional(),
    offered: z.boolean().optional(),
  })
  .strict()
  .refine((a) => (a.template_id ? Object.keys(a).length > 1 : !!(a.name && a.trade && a.seasons)), { message: 'A new template needs name, trade and seasons; a change needs template_id and something to change' })

/** Price tiers from the AI: a tier with the same name keeps its key and home-fact rules; with questions about the home, only prices of existing tiers change. */
function tiersFrom(prices: Array<{ label: string; price: number }>, basis: BillingBasis, old: PlanPricing | null): PlanPricing {
  const byLabel = new Map((old?.tiers ?? []).map((t) => [t.label.trim().toLowerCase(), t]))
  if (old && old.fields.length > 0) {
    const missing = prices.find((p) => !byLabel.has(p.label.trim().toLowerCase()))
    if (missing) throw new ToolError('bad_input', `This template prices by answers about the home. Only the prices of its tiers (${old.tiers.map((t) => t.label).join(', ')}) can change here; change the rules on the screen.`, 'priced_by_rules')
    return { ...old, tiers: old.tiers.map((t) => ({ ...t, price: prices.find((p) => p.label.trim().toLowerCase() === t.label.trim().toLowerCase())?.price ?? t.price })) }
  }
  const taken = new Set<string>()
  const tiers: PricingTier[] = prices.map((p) => {
    const prev = byLabel.get(p.label.trim().toLowerCase())
    if (prev) taken.add(prev.key)
    return prev ? { ...prev, label: p.label, price: p.price, billingBasis: basis } : { key: '', label: p.label, price: p.price, billingBasis: basis, conditions: [] }
  })
  for (const t of tiers) if (!t.key) t.key = keyOf(t.label, taken)
  return { fields: [], tiers, allowCustom: old?.allowCustom ?? true }
}

async function templateBody(ctx: ToolContext, a: z.infer<typeof templateSchema>) {
  await templatesGate(ctx)
  const old = a.template_id ? await loadOwnTemplate(ctx, a.template_id, 'template') : null
  const basis = a.billing ?? old?.billing_basis ?? 'per_visit'
  const body: Record<string, unknown> = {
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(a.trade !== undefined ? { trade: a.trade } : {}),
    ...(a.description !== undefined ? { description: a.description } : {}),
    ...(a.whats_included !== undefined ? { service_lines: a.whats_included } : {}),
    ...(a.billing !== undefined ? { billing_basis: a.billing } : {}),
    ...(a.taxable !== undefined ? { taxable: a.taxable } : {}),
    ...(a.seasons !== undefined ? { seasons: a.seasons } : {}),
    ...(a.prices !== undefined ? { pricing: tiersFrom(a.prices, basis, old?.pricing ?? null) } : {}),
    ...(a.offered !== undefined ? { active: a.offered } : {}),
  }
  if (!old) Object.assign(body, { billing_basis: basis, taxable: a.taxable === true, steps: [], active: a.offered !== false, ...(a.prices ? {} : { pricing: { fields: [], tiers: [], allowCustom: true } }) })
  return { id: old?.id ?? null, body }
}

export const savePlanTemplate = writeTool({
  name: 'save_plan_template',
  title: 'Add or change a service plan template',
  description: 'Adds a recurring service plan template (name, service type, seasons, how it is billed, prices, what\'s included) or, with template_id, changes only the fields you give. Plans already sold keep their copy. Membership packages use save_package. Use list_plan_templates to find ids and service types.',
  inputSchema: {
    type: 'object',
    properties: {
      template_id: { type: 'string', description: 'To change an existing template (from list_plan_templates); leave out to add one' },
      name: { type: 'string', maxLength: 120 },
      trade: { type: 'string', description: 'Service type slug from list_plan_templates' },
      description: { type: 'string', maxLength: 2000 },
      whats_included: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 30 },
      billing: { type: 'string', enum: [...BILLING_BASES], description: 'Default per_visit' },
      taxable: { type: 'boolean' },
      seasons: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', properties: { from: { type: 'string', description: 'MM-DD' }, to: { type: 'string', description: 'MM-DD' }, frequency: { type: 'string', enum: [...SERVICE_FREQUENCIES] } }, required: ['from', 'to', 'frequency'], additionalProperties: false } },
      prices: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { label: { type: 'string', maxLength: 60 }, price: { type: 'number', minimum: 0, description: 'Dollars' } }, required: ['label', 'price'], additionalProperties: false }, description: 'Price tiers (replace the list; with questions about the home, only existing tiers\' prices change)' },
      offered: { type: 'boolean', description: 'False stops offering it on new quotes' },
    },
    additionalProperties: false,
  },
  schema: templateSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const b = await templateBody(ctx, a)
      return (await templatePreview(ctx, 'template', b.id, b.body)).preview
    },
    async apply(ctx, a) {
      const b = await templateBody(ctx, a)
      const t = await saveFromPreview(ctx, 'template', b.id, b.body)
      return { summary: `Plan template "${t.name}" ${b.id ? 'changed' : 'added'}. Plans already sold keep their copy.`, links: [link('Open plan templates', '/admin/s/jobs')], recordIds: [t.id] }
    },
  },
})

const serviceSchema = z.object({ name: plain(80), item_id: z.string().regex(ID).optional(), per_year: z.number().int().min(1).max(MAX_PER_YEAR), months: z.array(z.number().int().min(1).max(12)).min(1).max(12) }).strict()
const packageSchema = z
  .object({
    package_id: z.string().regex(ID).optional(),
    name: plain(120).optional(),
    trade: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(),
    description: optPlain(2000),
    monthly_price: dollars.optional(),
    term_months: z.number().int().min(1).max(MAX_TERM_MONTHS).optional(),
    taxable: z.boolean().optional(),
    offered: z.boolean().optional(),
    included_services: z.array(serviceSchema).min(1).max(MAX_INCLUDED_SERVICES).optional(),
  })
  .strict()
  .refine((a) => (a.package_id ? Object.keys(a).length > 1 : !!(a.name && a.monthly_price !== undefined && a.included_services)), { message: 'A new package needs name, monthly_price and included_services; a change needs package_id and something to change' })

const PRICE_KEY = 'monthly'

async function packageBody(ctx: ToolContext, a: z.infer<typeof packageSchema>) {
  await templatesGate(ctx)
  const old = a.package_id ? await loadOwnTemplate(ctx, a.package_id, 'package') : null
  let services: IncludedService[] | undefined
  if (a.included_services) {
    // Picked price-book items must be this company's live items (the editor offers only those); any other id = not found.
    const ids = Array.from(new Set(a.included_services.map((s) => s.item_id).filter((x): x is string => !!x)))
    if (ids.length) {
      const { data } = await orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('id, active').in('id', ids)
      const live = new Set(((data ?? []) as Array<{ id: string; active: boolean | null }>).filter((r) => r.active !== false).map((r) => r.id))
      if (ids.some((id) => !live.has(id))) throw new ToolError('not_found')
    }
    // A service with the same name as one already on the package keeps its key (visits stay linked to it).
    const oldKeys = new Map((old?.included_services ?? []).map((s) => [s.name.trim().toLowerCase(), s.key]))
    services = a.included_services.map((s) => ({ key: oldKeys.get(s.name.trim().toLowerCase()) ?? '', name: s.name, item_id: s.item_id ?? null, per_year: s.per_year, months: s.months }))
  }
  let trade = a.trade
  if (!old && !trade) trade = activeTrades(await loadOrgTrades(ctx.admin, ctx.orgId))[0]?.slug
  const oldTier = old?.pricing.tiers.length === 1 ? old.pricing.tiers[0] : null
  const body: Record<string, unknown> = {
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(trade !== undefined ? { trade } : {}),
    ...(a.description !== undefined ? { description: a.description } : {}),
    ...(a.taxable !== undefined ? { taxable: a.taxable } : {}),
    ...(a.offered !== undefined ? { active: a.offered } : {}),
    ...(a.term_months !== undefined ? { term_months: a.term_months } : {}),
    ...(services ? { included_services: services } : {}),
    // ONE flat monthly price, exactly as the package editor saves it.
    ...(a.monthly_price !== undefined ? { pricing: { fields: [], tiers: [{ key: oldTier?.key ?? PRICE_KEY, label: oldTier?.label ?? 'Monthly', price: a.monthly_price, billingBasis: 'per_month', conditions: [] }], allowCustom: true } } : {}),
  }
  if (!old) Object.assign(body, { billing_basis: 'per_month', taxable: a.taxable === true, active: a.offered !== false, term_months: a.term_months ?? DEFAULT_TERM_MONTHS, description: a.description ?? '' })
  return { id: old?.id ?? null, body }
}

export const savePackage = writeTool({
  name: 'save_package',
  title: 'Add or change a membership package',
  description: 'Adds a membership package (a flat monthly price, a term in months, and the included services: what, how many a year, which months) or, with package_id, changes only the fields you give. Members already signed up keep their package and price. Use list_plan_templates to find ids; item_id is optional (a price book item id from list_price_book, used as a label only).',
  inputSchema: {
    type: 'object',
    properties: {
      package_id: { type: 'string', description: 'To change an existing package (from list_plan_templates); leave out to add one' },
      name: { type: 'string', maxLength: 120 },
      trade: { type: 'string', description: 'Service type slug (default: the company\'s first)' },
      description: { type: 'string', maxLength: 2000, description: 'Shown to the customer on the quote' },
      monthly_price: { type: 'number', minimum: 0, description: 'Dollars per month' },
      term_months: { type: 'integer', minimum: 1, maximum: MAX_TERM_MONTHS, description: `Default ${DEFAULT_TERM_MONTHS}` },
      taxable: { type: 'boolean' },
      offered: { type: 'boolean', description: 'False stops offering it on new quotes' },
      included_services: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_INCLUDED_SERVICES,
        description: 'Replaces the list',
        items: { type: 'object', properties: { name: { type: 'string', maxLength: 80 }, item_id: { type: 'string' }, per_year: { type: 'integer', minimum: 1, maximum: MAX_PER_YEAR }, months: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 12 }, minItems: 1, maxItems: 12 } }, required: ['name', 'per_year', 'months'], additionalProperties: false },
      },
    },
    additionalProperties: false,
  },
  schema: packageSchema,
  destructive: true,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      const b = await packageBody(ctx, a)
      return (await templatePreview(ctx, 'package', b.id, b.body)).preview
    },
    async apply(ctx, a) {
      const b = await packageBody(ctx, a)
      const t = await saveFromPreview(ctx, 'package', b.id, b.body)
      return { summary: `Package "${t.name}" ${b.id ? 'changed' : 'added'}. Members already signed up keep their package and price.`, links: [link('Open the package', `/admin/packages/${t.id}`)], recordIds: [t.id] }
    },
  },
})

export const listPlanTemplates: McpTool = {
  name: 'list_plan_templates',
  title: 'List service plan templates and packages',
  description: 'The company\'s service plan templates and membership packages (ids, names, prices when you may see them, schedules, included services) and its service types. Retired (not offered) ones only for admins and owners.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  schema: z.object({}).strict(),
  readOnly: true,
  async run(ctx) {
    await denyFieldRole(ctx)
    const access = await resolveServicePlanAccess(ctx.admin, ctx.userId, ctx.profile)
    const owner = isSuperAdmin(ctx.profile)
    // The template screen's reading door (GET /api/admin/service-plan-templates): view or owner; prices as that screen shows them.
    if (!access.feature || !(access.view || owner)) throw new ToolError('denied')
    const manage = canManageTemplates(access.feature, ctx.profile.role, owner)
    const { templates } = await loadTemplates(ctx.admin, ctx.orgId, { activeOnly: !manage })
    const prices = access.prices || manage
    const trades = activeTrades(await loadOrgTrades(ctx.admin, ctx.orgId))
    return {
      data: {
        can_change: manage,
        service_types: trades.map((t) => ({ slug: t.slug, label: t.label })),
        templates: templates.slice(0, 100).map((t) => ({
          id: t.id,
          kind: isPackage(t) ? 'package' : 'plan',
          name: wrapUntrusted(t.name, 120),
          trade: t.trade,
          billed: t.billing_basis,
          taxable: t.taxable,
          offered: t.active !== false,
          ...(prices ? { prices: t.pricing.tiers.map((x) => ({ label: wrapUntrusted(x.label, 60), price: x.price, billed: x.billingBasis })) } : {}),
          ...(isPackage(t) ? { term_months: t.term_months ?? DEFAULT_TERM_MONTHS, included_services: t.included_services.map((s) => ({ name: wrapUntrusted(s.name, 80), per_year: s.per_year, months: s.months, item_id: s.item_id })) } : { seasons: t.seasons }),
          ...(t.service_lines.length ? { whats_included: t.service_lines.map((l) => wrapUntrusted(l, 120)) } : {}),
          ...(t.description ? { description: wrapUntrusted(t.description, 400) } : {}),
        })),
      },
      recordIds: templates.slice(0, 100).map((t) => t.id),
    }
  },
}

export const PRICING_READ_TOOLS: readonly McpTool[] = [listPriceBook, listPlanTemplates]
export const PRICING_WRITE_TOOLS: readonly McpTool[] = [addPriceBookItem, changePriceBookItem, retirePriceBookItem, savePlanTemplate, savePackage] as unknown as readonly McpTool[]
