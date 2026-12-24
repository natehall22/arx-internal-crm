/**
 * draft_quote (owner decision, Nathan 2026-12-18): the AI PREPARES a draft quote; the person taps Approve in the CRM and it is saved
 * as a DRAFT through THE proposal writer (`createProposal`, the builder's own save). It is never sent, approved or signed here: the
 * person sends it from the CRM.
 *
 * Nothing about the money is worked out here. The preview reads `planProposal` (createProposal's own steps without the write), so
 * totals, sales tax, the small-order charge, the price lock, recurring-line checks and the stored numbers are the save's own.
 * The lines are built exactly as the builder screen builds them (price-book price via `resolveLinePrice`, the customer's price list
 * via `resolveQuotePriceList`, item visibility via `builderItemVisible`, recurring lines via `packageQuoteLine`).
 *
 * Doors (the builder's own, plus the deal door): field roles never; `builderRefused` (mayQuote: Sales tab, not pricing / sales-doc
 * barred, not setter-like); the deal loaded org-scoped + `canOpenDeal` + `dealHiddenFrom`. With a customer and no deal, the deal is
 * made at approval by Fast start (`fastStartQuote`, the app's own "start a quote for a customer" path, behind its own switch).
 */
import { z } from 'zod'

import { dealHiddenFrom, recordScopeOf, customerInScope } from '@/lib/category-scope'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { fastStartQuote, fastStartRefusal } from '@/lib/fast-start'
import { lineTotalCents } from '@/lib/invoice-lines'
import { roundMoney } from '@/lib/money'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadOrgProfile, roofingOr } from '@/lib/org-profile'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { itemsForList, lineNameWithOption, readPriceOptions, readQuantityBreaks, resolveLinePrice, unitAllowsFraction } from '@/lib/price-list'
import { PriceBookReadError, resolveQuotePriceList } from '@/lib/price-list-server'
import { isPercentageLineItem } from '@/lib/proposal-pricing-visibility'
import { builderItemVisible, builderRefused } from '@/lib/proposals/builder-access'
import { createProposal, planProposal } from '@/lib/proposals/create-proposal'
import { quoteCustomerFromOpportunity } from '@/lib/proposals/customer-from-opportunity'
import { readQuoteMarginSettings } from '@/lib/quote-margin'
import { packageQuoteLine } from '@/lib/quotes/package-quote'
import { isRecurringLine } from '@/lib/quotes/recurring'
import { builderPlanTemplates, planStartDefaults } from '@/lib/quotes/recurring-lines'
import { defaultTaxRates } from '@/lib/sales-tax'
import { legacyProposalMoneyFields, loadOrgSalesTax } from '@/lib/sales-tax-server'
import { isYmd, ymdInZone } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { canOpenDeal } from '@/lib/threads/api'
import { loadDeal } from '@/lib/threads/get-thread'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { writeTool } from '@/lib/ai-connector/changes'
import { ID, ToolError, type ChangePreview, type ToolContext } from '@/lib/ai-connector/tools/types'
import { notFieldRole, plain } from '@/lib/ai-connector/tools/writes'

const MAX_LINES = 40
const qty = z.number().finite().gt(0).max(100_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Quantity can have at most 2 decimals')
const cents = (max: number) => z.number().finite().min(0).max(max).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Prices are in dollars and cents')

const itemLine = z.object({ item_id: z.string().regex(ID).optional(), item_name: plain(200).optional(), option: plain(80).optional(), qty }).strict()
const customLine = z.object({ name: plain(200), qty, unit: plain(20).optional(), unit_price: cents(1_000_000), taxable: z.boolean().optional() }).strict()
const planLine = z.object({ template_id: z.string().regex(ID).optional(), template_name: plain(200).optional(), price: cents(1_000_000).optional(), start_date: z.string().refine(isYmd, 'Use YYYY-MM-DD').optional(), visit_weekday: z.number().int().min(0).max(6).optional() }).strict()

export const draftQuoteSchema = z
  .object({
    deal_id: z.string().regex(ID).optional(),
    customer_id: z.string().regex(ID).optional(),
    lines: z.array(itemLine).max(MAX_LINES).optional(),
    custom_lines: z.array(customLine).max(20).optional(),
    plans: z.array(planLine).max(5).optional(),
    title: plain(120).optional(),
    scope_of_work: plain(4000).optional(),
  })
  .strict()
type Args = z.infer<typeof draftQuoteSchema>

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const money = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const toCents = (v: unknown) => Math.round((Number(v) || 0) * 100)
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
const bad = (msg: string, reason: string) => new ToolError('bad_input', msg, reason)

type Item = { id: string; name: string; category?: string | null; description?: string | null; unit?: string | null; unit_price?: number | null; price_options?: unknown; quantity_breaks?: unknown; price_type?: string | null; is_adder?: boolean | null; show_to_customer?: boolean | null; is_taxable?: boolean | null; visibility?: string | null }

/** The deal (existing) or the customer a Fast start deal will be made for, and who the quote is for. Same doors at prepare and at approval. */
async function whoFor(ctx: ToolContext, a: Args) {
  if (!!a.deal_id === !!a.customer_id) throw bad('Give either deal_id (an existing deal) or customer_id (a new deal is started for that customer), not both.', 'deal_or_customer')
  const viewer = await resolveThreadViewer(ctx.admin, ctx.profile)
  const db = orgDb(ctx.admin, ctx.orgId)
  if (a.deal_id) {
    const deal = await loadDeal(ctx.admin, ctx.orgId, a.deal_id, viewer.categoryScope)
    if (!deal || !canOpenDeal(viewer, deal) || (await dealHiddenFrom(ctx.admin, ctx.profile as never, a.deal_id))) throw new ToolError('not_found')
    // Who the quote is for: THE builder rule (lead homeowner, deal contact, customer), each row read in this company only.
    const { data: opp } = await db.from('opportunities').select('*').eq('id', a.deal_id).maybeSingle()
    if (!opp) throw new ToolError('not_found')
    const o = opp as Record<string, unknown>
    const lead = deal.lead_id ? (await db.from('leads').select('*').eq('id', deal.lead_id).maybeSingle()).data : null
    const customer = deal.customer_id ? (await db.from('customers').select('*').eq('id', deal.customer_id).maybeSingle()).data : null
    return { viewer, dealId: a.deal_id, customerId: deal.customer_id, propertyId: typeof o.property_id === 'string' ? o.property_id : null, who: quoteCustomerFromOpportunity({ ...o, leads: lead, customers: customer }) }
  }
  // No deal: the app's path is Fast start (its own gate + switch); its existing-customer checks are repeated here for the preview.
  const refused = await fastStartRefusal(ctx.admin, { ...ctx.profile, id: ctx.userId } as never, viewer)
  if (refused) {
    if (refused.status === 404) throw bad('This company starts quotes on a deal. Pick the customer\'s deal (deal_id) instead.', 'fast_start_off')
    throw new ToolError('denied', 'You cannot start a quote here in the app, so the AI cannot either.', 'fast_start_refused')
  }
  const perms = await resolveEffectivePermissionNames(ctx.admin, ctx.userId, ctx.profile as never)
  if (!canEditCustomerRecordsFromPermissionNames(perms)) throw new ToolError('denied', 'You cannot start a deal for this customer in the app, so the AI cannot either.', 'no_permission')
  const customerId = a.customer_id as string
  if (!(await customerInScope(ctx.admin, ctx.orgId, recordScopeOf(ctx.profile as never), customerId))) throw new ToolError('not_found')
  const { data: c } = await db.from('customers').select('*').eq('id', customerId).maybeSingle()
  if (!c) throw new ToolError('not_found')
  return { viewer, dealId: null as string | null, customerId, propertyId: null as string | null, who: quoteCustomerFromOpportunity({ customers: c }) }
}

function pickItem(items: readonly Item[], l: z.infer<typeof itemLine>): Item {
  if (!!l.item_id === !!l.item_name) throw bad('Each line needs item_id or item_name (one of them).', 'item_ref')
  if (l.item_id) {
    const hit = items.find((i) => i.id === l.item_id)
    if (!hit) throw bad('That item is not on this customer\'s price list. Use an item from their price list.', 'item_not_on_list')
    return hit
  }
  const want = norm(l.item_name as string)
  const hits = items.filter((i) => norm(String(i.name ?? '')) === want)
  if (hits.length === 1) return hits[0]
  if (hits.length === 0) throw bad(`No item named "${l.item_name}" on this customer's price list.`, 'item_not_found')
  throw bad(`More than one item is named "${l.item_name}". Use item_id.`, 'item_ambiguous')
}

/** Everything both halves need: the doors, then the builder's own save input, then the writer's own plan (no write). */
async function quoteGate(ctx: ToolContext, a: Args, opts: { plan: boolean } = { plan: true }) {
  await notFieldRole(ctx)
  if (await builderRefused(ctx.admin, ctx.userId, ctx.profile as never)) throw new ToolError('denied', 'You cannot make quotes in the app, so the AI cannot either.', 'no_permission')
  if (!(a.lines?.length || a.custom_lines?.length || a.plans?.length)) throw bad('Add at least one line (lines, custom_lines or plans).', 'no_lines')
  if ((a.lines?.length ?? 0) + (a.custom_lines?.length ?? 0) + (a.plans?.length ?? 0) > MAX_LINES) throw bad(`At most ${MAX_LINES} lines in all.`, 'too_many_lines')
  const { dealId, customerId, propertyId, who } = await whoFor(ctx, a)
  if (!who.customer_name.trim() || !who.customer_address.trim()) throw bad('This customer needs a name and address before a quote can be made. Fix it in the app first.', 'no_name_or_address')

  const [salesTax, features, orgProfile, orgRow] = await Promise.all([
    loadOrgSalesTax(ctx.admin, ctx.orgId),
    loadOrgFeatures(ctx.admin, ctx.orgId),
    loadOrgProfile(ctx.admin, ctx.orgId),
    ctx.admin.from('orgs').select('settings').eq('id', ctx.orgId).maybeSingle().then((r) => r.data as { settings?: unknown } | null),
  ])
  const lines: Record<string, unknown>[] = []
  let listName: string | null = null
  let listCount = 0
  let listId: string | null = null

  if (a.lines?.length) {
    // The customer's price list (the builder's own rule; the deal's lot's development list wins) and only the items the builder offers this person on it.
    let list: Awaited<ReturnType<typeof resolveQuotePriceList>>
    let all: Item[]
    try {
      list = await resolveQuotePriceList(ctx.admin, ctx.orgId, { customerId, propertyId })
      const { data, error } = await orgDb(ctx.admin, ctx.orgId).from('pricebook_items').select('*').eq('active', true).order('category').order('name')
      if (error) throw new PriceBookReadError(error.message)
      all = (data ?? []) as Item[]
    } catch (e) {
      console.error('[ai-connector] draft_quote: price list unreadable', e instanceof Error ? e.message : e)
      throw new ToolError('unavailable', 'Could not read the price book. Nothing was prepared; try again.', 'price_book_unreadable')
    }
    listCount = list.lists.length
    listId = list.id
    listName = list.lists.find((x) => x.id === list.id)?.name ?? null
    const offered = itemsForList(all as Array<Item & { pricebook_id?: string | null }>, list.listCount, list.id).filter((i) => builderItemVisible(i, String(ctx.profile.role ?? '')))
    for (const l of a.lines) {
      const item = pickItem(offered, l)
      if (isPercentageLineItem({ price_type: item.price_type ?? null, unit: item.unit ?? null })) throw bad(`${item.name} is a percentage item. Add it in the quote builder.`, 'percent_item')
      const unit = String(item.unit ?? 'each')
      if (!(unit.toLowerCase() === 'per_sqft' || unitAllowsFraction(unit)) && !Number.isInteger(l.qty)) throw bad(`${item.name} is counted in whole ${unit}: use a whole number.`, 'whole_qty')
      const options = readPriceOptions(item.price_options)
      let optionKey: string | null = null
      if (options.length > 0) {
        if (!l.option) throw bad(`${item.name} comes in sizes: say which (option: ${options.map((o) => o.label).join(', ')}).`, 'choose_option')
        const o = options.find((x) => norm(x.label) === norm(l.option as string) || x.key === l.option)
        if (!o) throw bad(`${item.name} has no size "${l.option}" (${options.map((x) => x.label).join(', ')}).`, 'unknown_option')
        optionKey = o.key
      }
      // THE one price rule (size option, quantity break, the item's price). The AI never types a price-book price.
      const priced = resolveLinePrice({ item: { unit_price: item.unit_price ?? 0, price_options: item.price_options, quantity_breaks: item.quantity_breaks }, optionKey, qty: l.qty })
      if (!priced.ok) throw bad(`${item.name}: pick a size.`, 'choose_option')
      const unitPrice = priced.line.unitPrice
      lines.push({
        pricebook_item_id: item.id,
        category: item.category ?? 'General',
        name: lineNameWithOption(item.name, priced.line.optionName),
        description: item.description ?? '',
        unit,
        quantity: l.qty,
        unit_price: unitPrice,
        line_total: lineTotalCents(l.qty, Math.round(unitPrice * 100)) / 100,
        is_adder: item.is_adder === true,
        show_to_customer: item.show_to_customer ?? false,
        price_type: item.price_type ?? null,
        ...(salesTax ? { taxable: typeof item.is_taxable === 'boolean' ? item.is_taxable : null } : {}),
        ...(optionKey ? { price_option_key: optionKey } : {}),
        // At the list price: the server follows the quantity breaks, as the builder's own lines do.
        ...(options.length === 0 && readQuantityBreaks(item.quantity_breaks).length > 0 ? { price_list_follow: true } : {}),
      })
    }
  }

  if (a.custom_lines?.length) {
    // Typed lines exist only on the simple builder (companies not priced by the roof): the same "Type a line" box.
    if (roofingOr(orgProfile, features.squaresPricing, false)) throw bad('This company\'s quote builder has no typed lines. Use price-book items (lines).', 'typed_lines_off')
    for (const l of a.custom_lines) {
      lines.push({ pricebook_item_id: null, category: 'General', name: l.name, description: '', unit: (l.unit ?? '').trim() || 'each', quantity: l.qty, unit_price: l.unit_price, line_total: lineTotalCents(l.qty, Math.round(l.unit_price * 100)) / 100, is_adder: false, show_to_customer: true, price_type: 'fixed', ...(salesTax ? { taxable: l.taxable ?? true } : {}) })
    }
  }

  if (a.plans?.length) {
    const offered = await builderPlanTemplates(ctx.admin, ctx.orgId)
    if (offered.length === 0) throw bad('Recurring service lines need Service plans and Online quote approval turned on, and a plan offered on quotes.', 'plans_off')
    const starts = await planStartDefaults(ctx.admin, ctx.orgId)
    const today = ymdInZone(new Date(ctx.now ?? Date.now()), await loadOrgTimeZone(ctx.admin, ctx.orgId))
    let packages = 0
    for (const p of a.plans) {
      if (!!p.template_id === !!p.template_name) throw bad('Each plan needs template_id or template_name (one of them).', 'plan_ref')
      const hits = p.template_id ? offered.filter((t) => t.id === p.template_id) : offered.filter((t) => norm(t.name) === norm(p.template_name as string))
      if (hits.length !== 1) throw bad(hits.length ? `More than one plan is named "${p.template_name}". Use template_id.` : 'That plan or package is not offered on quotes.', 'plan_not_found')
      const t = hits[0]
      if (t.package && ++packages > 1) throw bad('One package per quote.', 'one_package')
      const price = p.price ?? t.defaultPrice
      if (price == null || !(price > 0)) throw bad(`Give a price for ${t.name}.`, 'plan_price')
      const start = p.start_date ?? (t.package ? starts.packageStartDefault : starts.planStartDefault)
      if (!start) throw bad(`Give a start date for ${t.name}.`, 'plan_start')
      if (start < today) throw bad(`The start date for ${t.name} is in the past.`, 'plan_start_past')
      lines.push({ ...packageQuoteLine(t, roundMoney(price), start, ''), plan_weekday: p.visit_weekday ?? null })
    }
  }

  // The builder's new-quote input. Sales tax: a company with saved rates starts on its default rates (the writer computes them). With
  // no rates set up the AI does NOT guess one (the builder screen's 8.25% starting rate is wrong for most companies): 0% + a warning.
  const proposal: Record<string, unknown> = {
    ...who,
    opportunity_id: dealId,
    // No deal yet (Fast start path): the tax step reads this customer's exemption. createProposal never stores it.
    ...(!dealId && customerId ? { customer_id: customerId } : {}),
    ...(a.title ? { title: a.title } : {}),
    scope_of_work: a.scope_of_work ?? null,
    discount_amount: 0,
    discount_percent: 0,
    financing_available: false,
    ...(listCount > 1 && listId ? { pricebook_id: listId } : {}),
  }
  if (salesTax) proposal.tax_lines = defaultTaxRates(salesTax).map((r) => ({ id: r.id }))
  else {
    proposal.tax_rate = 0
    Object.assign(proposal, legacyProposalMoneyFields(proposal, lines.filter((l) => !isRecurringLine(l))))
  }
  const caller = { userId: ctx.userId, orgId: ctx.orgId, actor: { ...(ctx.profile as never as { role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }), id: ctx.userId } }
  const input = { proposal, lineItems: lines }
  const trip = readQuoteMarginSettings(orgRow?.settings)
  const base = { dealId, customerId, who, listName, listCount, caller, input, taxSetUp: !!salesTax, tripItemId: trip.tripItemId, tripMinMiles: trip.tripMinMiles }
  // Apply skips this: createProposal runs the same plan itself (no second pass).
  if (!opts.plan) return { ...base, plan: null }
  const planned = await planProposal(ctx.admin, caller, input)
  if (!planned.ok) throw planned.status >= 500 ? new ToolError('unavailable', planned.error, 'plan_failed') : bad(planned.error, planned.code ?? 'plan_refused')
  return { ...base, plan: planned.plan }
}

function previewOf(gate: Awaited<ReturnType<typeof quoteGate>>, a: Args): ChangePreview {
  const g = { ...gate, plan: gate.plan as NonNullable<typeof gate.plan> }
  const p = g.plan.cleanProposal
  const out: ChangePreview['lines'] = [
    { label: 'Customer', value: `${g.who.customer_name} — ${g.who.customer_address}` },
    { label: 'Deal', value: g.dealId ? 'Existing deal' : 'A new deal for this customer (started the same way as Fast start)' },
  ]
  if (g.listCount > 1 && g.listName) out.push({ label: 'Price list', value: g.listName })
  if (a.title) out.push({ label: 'Title', value: a.title })
  g.plan.savedLines.forEach((l, i) => {
    const name = String(l.name ?? 'Line')
    if (isRecurringLine(l as { service_plan_template_id?: string | null })) {
      out.push({ label: `Line ${i + 1} (recurring)`, value: `${name} — ${money(toCents(l.unit_price))} per ${String(l.unit ?? 'visit')}, starts ${String(l.plan_start_date)}${l.plan_weekday == null ? '' : `, visits on ${WEEKDAYS[Number(l.plan_weekday)]}`}` })
    } else {
      out.push({ label: `Line ${i + 1}${l.auto_kind === 'small_order' ? ' (automatic)' : ''}`, value: `${name} — ${Number(l.quantity)} ${String(l.unit ?? 'each')} × ${money(toCents(l.unit_price))} = ${money(toCents(l.line_total))}${l.pricebook_item_id ? '' : ' (typed)'}${g.taxSetUp && l.taxable === false ? ' (no sales tax)' : ''}` })
    }
  })
  out.push({ label: 'Subtotal', value: money(toCents(p.subtotal)) })
  if (toCents(p.discount_amount) > 0) out.push({ label: 'Discount', value: money(toCents(p.discount_amount)) })
  out.push({ label: 'Sales tax', value: `${money(toCents(p.tax_amount))}${Number(p.tax_rate) > 0 ? ` (${Number(p.tax_rate)}%)` : ''}${p.tax_exempt === true ? ' (customer is tax exempt)' : ''}` })
  out.push({ label: g.plan.savedLines.some((l) => isRecurringLine(l as never)) ? 'Total (one-time work)' : 'Total', value: money(toCents(p.total)) })
  if (a.scope_of_work) out.push({ label: 'Scope of work', value: a.scope_of_work })
  const warnings = ['A DRAFT quote only. It is not sent, approved or signed; the person checks it and sends it from the CRM.']
  if (!g.taxSetUp) warnings.push('Sales tax isn\'t set up for this company — add it in the quote builder before sending.')
  if (g.plan.lock.on && !g.plan.lock.free && g.plan.savedLines.some((l) => !l.pricebook_item_id && !isRecurringLine(l as never) && l.auto_kind !== 'small_order')) warnings.push('Typed lines may need an owner\'s price approval before the quote can be sent.')
  if (g.tripItemId && g.tripMinMiles != null && !g.plan.savedLines.some((l) => l.pricebook_item_id === g.tripItemId)) warnings.push(`No travel fee is on this quote. Jobs ${g.tripMinMiles}+ driving miles from the office get one: the builder shows the distance.`)
  return { title: 'Start a draft quote', lines: out, links: g.dealId && g.customerId ? [{ label: 'Open the deal', path: `/c/${g.customerId}/d/${g.dealId}/sales` }] : g.customerId ? [{ label: 'Open the customer', path: `/c/${g.customerId}` }] : [], recordIds: [g.dealId ?? g.customerId].filter((x): x is string => !!x), warnings }
}

export const draftQuote = writeTool({
  name: 'draft_quote',
  title: 'Start a draft quote',
  description:
    'Prepares a DRAFT quote for an existing deal (deal_id), or for a customer (customer_id: a new deal is started for them). Lines come from the customer\'s price list by item_id or exact item_name + qty (the app sets every price; items with sizes need option). custom_lines (typed name + price) only where the app\'s quote builder allows typed lines. plans adds recurring service plan / package lines (one package per quote; price defaults to the plan\'s, start date to the app\'s default). The app works out totals and sales tax. The quote is never sent, approved or signed: the person reviews it and sends it from the CRM.',
  inputSchema: {
    type: 'object',
    properties: {
      deal_id: { type: 'string', description: 'Deal (opportunity) id. Give this OR customer_id.' },
      customer_id: { type: 'string', description: 'Customer id from find_customer: a new deal is started for them (only where the app allows starting quotes this way).' },
      lines: {
        type: 'array',
        maxItems: MAX_LINES,
        items: {
          type: 'object',
          properties: { item_id: { type: 'string' }, item_name: { type: 'string', maxLength: 200, description: 'Exact price-book item name' }, option: { type: 'string', maxLength: 80, description: 'Size option name, for items that come in sizes' }, qty: { type: 'number', exclusiveMinimum: 0 } },
          required: ['qty'],
          additionalProperties: false,
        },
      },
      custom_lines: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: { name: { type: 'string', maxLength: 200 }, qty: { type: 'number', exclusiveMinimum: 0 }, unit: { type: 'string', maxLength: 20 }, unit_price: { type: 'number', minimum: 0, description: 'Dollars per unit' }, taxable: { type: 'boolean', description: 'Default true' } },
          required: ['name', 'qty', 'unit_price'],
          additionalProperties: false,
        },
      },
      plans: {
        type: 'array',
        maxItems: 5,
        items: {
          type: 'object',
          properties: { template_id: { type: 'string' }, template_name: { type: 'string', maxLength: 200 }, price: { type: 'number', exclusiveMinimum: 0, description: 'Dollars per visit / month / year (default: the plan\'s price)' }, start_date: { type: 'string', description: 'YYYY-MM-DD, not in the past' }, visit_weekday: { type: 'integer', minimum: 0, maximum: 6, description: '0 = Sunday' } },
          additionalProperties: false,
        },
      },
      title: { type: 'string', maxLength: 120 },
      scope_of_work: { type: 'string', maxLength: 4000, description: 'Notes / scope of work, plain text' },
    },
    additionalProperties: false,
  },
  schema: draftQuoteSchema,
  write: {
    async prepare(ctx, a): Promise<ChangePreview> {
      return previewOf(await quoteGate(ctx, a), a)
    },
    async apply(ctx, a) {
      let dealId = a.deal_id
      if (!dealId) {
        // Every check (and the whole plan) runs BEFORE a deal is made, so a refusal never leaves an empty deal behind.
        await quoteGate(ctx, a)
        // Fast start's own writer (customer checks, one deal; a retry within 10 minutes reuses its empty deal, so a later failure is not a stray).
        const viewer = await resolveThreadViewer(ctx.admin, ctx.profile)
        const r = await fastStartQuote(ctx.admin, { profile: { ...ctx.profile, id: ctx.userId } as never, viewer }, { kind: 'existing', customerId: a.customer_id as string, propertyId: null })
        if (!r.ok) throw new ToolError(r.status >= 500 ? 'unavailable' : 'bad_input', r.error, 'fast_start_failed')
        dealId = r.opportunityId
      }
      // The deal's own doors and the builder input again, then THE writer. Saved as a draft; nothing is sent.
      const g = await quoteGate(ctx, { ...a, deal_id: dealId, customer_id: undefined }, { plan: false })
      const made = await createProposal(ctx.admin, g.caller, g.input)
      if (!made.ok) throw made.status >= 500 ? new ToolError('unavailable', made.error, 'create_failed') : bad(made.error, made.code ?? 'create_refused')
      const q = made.proposal as { id: string; proposal_number?: string | null; total?: number | null; status?: string | null }
      const links = [{ label: 'Open the quote', path: `/proposals/builder?proposal_id=${q.id}&opportunity_id=${dealId}` }]
      return { summary: `Draft quote ${q.proposal_number ?? ''} for ${money(toCents(q.total))} saved (not sent).`.replace('  ', ' '), links, recordIds: [q.id, dealId as string] }
    },
  },
})
