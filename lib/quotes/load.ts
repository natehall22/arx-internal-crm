/**
 * Server side of a quote: load the proposal + lines + tax rules ONCE (`loadQuoteContext`), price it, and turn it into the
 * customer's page (`buildQuoteView`, client-safe JSON). Both the page and the approval go through here, so what the
 * customer saw and what the server checks are the same numbers.
 */
import { createHmac, randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DoorSaleCancelNotice } from '@/lib/contracts/terms'
import type { ConsentDisclosure } from '@/lib/signing/consent'

import { readCustomerButton } from '@/lib/company-look'
import { loadOrgProfile } from '@/lib/org-profile'
import { getDocumentBrand } from '@/lib/org-brand'
import { orgLogoHref } from '@/lib/files/files-object'
import { loadCustomerTaxExemption, loadOrgSalesTax } from '@/lib/sales-tax-server'
import { billsTax, keptTaxRates, readSalesTaxSettings, readStoredTaxLines, taxRatesByIds } from '@/lib/sales-tax'
import { orgDb } from '@/lib/supabase/org-db'
import { isMissingColumn } from '@/lib/supabase/errors'
import { loadPhotoUrls } from '@/lib/entity-photo'
import { loadOrgFeatures } from '@/lib/org-features'
import { isSoftWashKey, readSoftWashSettings } from '@/lib/soft-wash'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { showsLinePrices } from '@/lib/proposal-content'
import { quoteOpenState, quoteTaxRows } from '@/lib/quotes/customer-wording'
import { loadTemplates } from '@/lib/service-plans-db'
import { ymdInZone } from '@/lib/service-plans'
import { isRecurringLine, recurringFacts, recurringKey, templateOfferedOnQuote, type RecurringFacts, type RecurringTemplateFacts } from '@/lib/quotes/recurring'
import {
  isOptionalLine,
  priceQuote,
  quoteFingerprint,
  type QuoteLine,
  type QuotePrice,
  type QuoteTaxMode,
  type SmallOrderRules,
  defaultSelectedIds,
  nothingToCharge,
  hasUntickedPricedOption,
  nothingToShow,
  TICK_AN_OPTION,
} from '@/lib/quotes/pricing'
import { readFrozenSmallOrderRules } from '@/lib/price-list'
import { depositCents, effectiveDeposit, readQuoteApprovalSettings, type QuoteApprovalSettings } from '@/lib/quotes/settings'

export type QuoteProposal = {
  id: string
  org_id: string
  opportunity_id: string | null
  status: string | null
  title: string | null
  proposal_number: string | null
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  customer_address: string | null
  discount_amount: number | null
  discount_percent: number | null
  tax_rate: number | null
  tax_lines: unknown
  tax_exempt: boolean | null
  total: number | null
  scope_of_work: string | null
  terms_conditions: string | null
  expires_at: string | null
  deposit_mode: string | null
  deposit_value: number | null
  created_by: string | null
}

export type QuoteLineRow = QuoteLine & {
  name: string
  description: string | null
  category: string | null
  quantity: number | null
  show_to_customer: boolean | null
  sort_order: number | null
  plan_start_date?: string | null
  plan_weekday?: number | null
}

/** A recurring line with the template it points at and what it works out to (only when the company has service plans on). */
export type RecurringLineInfo = { template: RecurringTemplateFacts; facts: RecurringFacts }

export type QuoteContext = {
  proposal: QuoteProposal
  lines: QuoteLineRow[]
  tax: QuoteTaxMode
  settings: QuoteApprovalSettings
  /** The company shows a price on each line to customers (`showsLinePrices`). Absent = no. */
  showLinePrices?: boolean
  /** The company's settings could not be read: its terms and price display are unknown, so an approval must wait and be tried again. */
  settingsUnread?: true
  customerId: string | null
  /** Today in the company's time zone (YYYY-MM-DD): recurring estimates count visits from max(line start, today). */
  today: string
  /** Recurring lines by line id. A recurring line with no entry here (plans switched off, template gone) cannot be approved. */
  recurring: Record<string, RecurringLineInfo>
  /**
   * A door-sold soft wash quote (lib/soft-wash.ts): its `estimate_source_key` starts 'softwash:' and the `softWash` switch is on.
   * The customer then signs by DRAWING on the page, and approval assigns the one visit to `subId`. Null on every other quote.
   */
  softWash?: { subId: string | null; maxPerDay?: number } | null
  /** Small-order rules of the price-book items on the quote (empty when none, or before migration 202612030010). `lines` holds no automatic line when this is non-empty: the charge is worked out for what the customer picks. */
  smallOrderRules?: SmallOrderRules
}

const PROPOSAL_COLS =
  'id, org_id, opportunity_id, status, title, proposal_number, customer_name, customer_email, customer_phone, customer_address, discount_amount, discount_percent, tax_rate, tax_lines, tax_exempt, total, scope_of_work, terms_conditions, expires_at, deposit_mode, deposit_value, created_by'
const LINE_COLS = 'id, pricebook_item_id, name, description, category, unit, quantity, unit_price, line_total, taxable, show_to_customer, sort_order, is_optional, optional_default_on'
const RECURRING_LINE_COLS = `${LINE_COLS}, service_plan_template_id, plan_start_date, plan_weekday`

/** Was this quote made by the door soft wash sale (its key)? A database without the key column (migration 202612020120) = no. */
async function softWashKeyed(admin: SupabaseClient, orgId: string, proposalId: string): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from('proposals').select('estimate_source_key').eq('id', proposalId).maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'estimate_source_key')) return false
    throw new Error(`quote: read key: ${error.message}`)
  }
  return isSoftWashKey((data as { estimate_source_key?: unknown } | null)?.estimate_source_key)
}

/** Is quote approval on for this company? (the `quoteApproval` switch) */
export async function quoteApprovalOn(admin: SupabaseClient, orgId: string): Promise<boolean> {
  return (await loadOrgFeatures(admin, orgId)).quoteApproval
}

export async function loadQuoteContext(admin: SupabaseClient, orgId: string, proposalId: string): Promise<QuoteContext | null> {
  const db = orgDb(admin, orgId)
  const { data: p } = await db.from('proposals').select(PROPOSAL_COLS).eq('id', proposalId).maybeSingle()
  if (!p) return null
  const proposal = p as QuoteProposal
  let { data: l, error: lineErr } = await db.from('proposal_line_items').select(RECURRING_LINE_COLS).eq('proposal_id', proposalId).order('sort_order', { ascending: true })
  // Before migration 202611300110 is applied the recurring columns do not exist: read the old column list (every quote without a recurring line is unchanged).
  if (lineErr) ({ data: l } = await db.from('proposal_line_items').select(LINE_COLS).eq('proposal_id', proposalId).order('sort_order', { ascending: true }))
  const lines = ((l ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    description: (r.description as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    pricebook_item_id: typeof r.pricebook_item_id === 'string' ? r.pricebook_item_id : null,
    unit: (r.unit as string | null) ?? null,
    quantity: r.quantity == null ? null : Number(r.quantity),
    unit_price: Number(r.unit_price) || 0,
    line_total: Number(r.line_total) || 0,
    taxable: typeof r.taxable === 'boolean' ? r.taxable : null,
    show_to_customer: typeof r.show_to_customer === 'boolean' ? r.show_to_customer : null,
    sort_order: r.sort_order == null ? null : Number(r.sort_order),
    is_optional: r.is_optional === true,
    optional_default_on: r.optional_default_on === true,
    service_plan_template_id: typeof r.service_plan_template_id === 'string' ? r.service_plan_template_id : null,
    plan_start_date: typeof r.plan_start_date === 'string' ? r.plan_start_date : null,
    plan_weekday: r.plan_weekday == null ? null : Number(r.plan_weekday),
  })) as QuoteLineRow[]

  // Small-order rules: the copy FROZEN onto the quote when the builder saved it (proposals.small_order_rules). A price-book edit after the
  // quote was saved or sent never reaches it. Before migration 202612030010 (or on a quote saved without rules) the column reads as missing
  // = no rules, and stored lines are priced as stored.
  let smallOrderRules: SmallOrderRules = {}
  {
    const { data: fr, error: frErr } = await db.from('proposals').select('small_order_rules').eq('id', proposalId).maybeSingle()
    if (frErr) {
      // Only a database without the column (migration 202612030010 not applied) means "no rules"; any other read error must not price a quote without its charge.
      if (!isMissingColumn(frErr, 'small_order_rules')) throw new Error(`quote: read small-order rules: ${frErr.message}`)
    } else smallOrderRules = readFrozenSmallOrderRules((fr as { small_order_rules?: unknown } | null)?.small_order_rules)
  }
  let quoteLines = lines
  if (Object.keys(smallOrderRules).length > 0) {
    const { data: autos, error: autoErr } = await db.from('proposal_line_items').select('id').eq('proposal_id', proposalId).eq('auto_kind', 'small_order')
    if (autoErr) throw new Error(`quote: read automatic lines: ${autoErr.message}`) // a charge counted twice would be a wrong total: fail instead
    {
      const autoIds = new Set(((autos ?? []) as Array<{ id: string }>).map((a) => a.id))
      quoteLines = lines.filter((x) => !autoIds.has(x.id))
    }
  }

  // Recurring lines: the template's seasons / frequency / billing, priced with the plan's own maths. Plans off = no entry.
  const today = ymdInZone(new Date(), await loadOrgTimeZone(admin, orgId))
  const recurring: Record<string, RecurringLineInfo> = {}
  const orgRow = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const orgSettings = (orgRow.data as { settings?: unknown } | null)?.settings
  let softWash: QuoteContext['softWash'] = null
  const features = lines.some(isRecurringLine) ? await loadOrgFeatures(admin, orgId) : null
  if (features?.servicePlans) {
    const { templates } = await loadTemplates(admin, orgId)
    const byId = new Map(templates.map((t) => [t.id, t]))
    // A door soft wash quote is known by its OWN key (`estimate_source_key` = 'softwash:<request key>', written only by
    // sellSoftWashAtPin), never by its plan template, so an ordinary quote that uses the same template is untouched. Its recurring line is
    // ONE visit on its day whether or not the switch is on now; with the switch off it is unsellable (recurringLineSellable), so an open
    // soft wash quote can never be approved as a weekly plan.
    const isSoftWashQuote = await softWashKeyed(admin, orgId, proposalId)
    const sw = readSoftWashSettings(orgSettings)
    if (isSoftWashQuote && features.softWash) softWash = { subId: sw.subId, maxPerDay: sw.maxPerDay }
    for (const ln of lines) {
      const t = ln.service_plan_template_id ? byId.get(ln.service_plan_template_id) : null
      if (!t) continue
      const oneVisit = isSoftWashQuote
      const template: RecurringTemplateFacts = { id: t.id, version: t.version, name: t.name, billing_basis: t.billing_basis, seasons: t.seasons, allowCustom: t.pricing.allowCustom, active: t.active, included_services: t.included_services ?? [], term_months: t.term_months ?? null, taxable: billsTax(readSalesTaxSettings(orgSettings), t.taxable), ...(oneVisit ? { oneVisit: true } : {}) }
      recurring[ln.id] = { template, facts: recurringFacts(template, ln as { unit_price: number; plan_start_date: string | null; plan_weekday: number | null }, today) }
      ln.recurring_key = recurringKey(template, ln as { unit_price: number; plan_start_date: string | null; plan_weekday: number | null })
    }
  }

  let customerId: string | null = null
  if (proposal.opportunity_id) {
    const { data: o } = await db.from('opportunities').select('customer_id').eq('id', proposal.opportunity_id).maybeSingle()
    customerId = (o as { customer_id?: string | null } | null)?.customer_id ?? null
  }
  const [salesTax, exemption] = await Promise.all([
    loadOrgSalesTax(admin, orgId),
    loadCustomerTaxExemption(admin, orgId, customerId),
  ])
  // Same rule as the proposal save (lib/sales-tax-server.ts proposalSalesTaxFields): a quote saved with a tax snapshot uses
  // the company's rates (by id); one without stays on its single typed rate.
  let tax: QuoteTaxMode
  if (Array.isArray(proposal.tax_lines) && salesTax) {
    const ids = (proposal.tax_lines as unknown[])
      .map((x) => (x && typeof x === 'object' ? (x as { id?: unknown }).id : null))
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    // A link only exists for a sent quote: switching the company's tax off never moves the total the customer was sent.
    const rates = keptTaxRates(salesTax, readStoredTaxLines(proposal.tax_lines)) ?? taxRatesByIds(salesTax, ids)
    tax = { kind: 'rates', rates, exempt: exemption.exempt, ...(salesTax.enabled ? {} : { off: true as const }) }
  } else {
    tax = { kind: 'legacy', percent: Number(proposal.tax_rate) || 0, ...(salesTax?.enabled === false ? { off: true as const } : {}) }
  }
  return {
    proposal,
    lines: quoteLines,
    tax,
    settings: readQuoteApprovalSettings(orgSettings),
    showLinePrices: showsLinePrices(orgSettings),
    ...(orgRow.error ? { settingsUnread: true as const } : {}),
    customerId,
    today,
    recurring,
    softWash,
    smallOrderRules,
  }
}

export function quoteDeposit(ctx: QuoteContext, totalCents: number): { cents: number; mode: string; percent: number } {
  const d = effectiveDeposit(ctx.proposal, ctx.settings)
  return { cents: depositCents(totalCents, d), mode: d.mode, percent: d.percent }
}

export function quoteTerms(ctx: QuoteContext): string {
  return (ctx.proposal.terms_conditions ?? '').trim() || ctx.settings.terms
}

export function priceForSelection(ctx: QuoteContext, selected: Iterable<string>): QuotePrice {
  return priceQuote({
    lines: ctx.lines,
    selectedOptionalIds: selected,
    discountPercent: ctx.proposal.discount_percent,
    discountAmount: ctx.proposal.discount_amount,
    tax: ctx.tax,
    smallOrderRules: ctx.smallOrderRules,
  })
}

/** Can this recurring line be sold right now? (plans on, template offered, a price, a start date) */
export function recurringLineSellable(ctx: Pick<QuoteContext, 'recurring'> & Partial<Pick<QuoteContext, 'today' | 'softWash'>>, l: QuoteLineRow): boolean {
  const info = ctx.recurring[l.id]
  if (!info || !templateOfferedOnQuote(info.template) || !(Number(l.unit_price) > 0) || !l.plan_start_date) return false
  // A soft wash whose wash day has passed cannot be signed (the visit could not happen): the office sells it again with a new day.
  if (info.template.oneVisit && ctx.today && l.plan_start_date < ctx.today) return false
  // ...and only while the door soft wash switch is on (ctx.softWash), never as an ordinary plan line.
  if (info.template.oneVisit && !ctx.softWash) return false
  return true
}

/** The recurring lines that are part of the sale for a selection (required + ticked optional), and any that cannot be sold (plans switched off, template gone or no longer offered). */
export function recurringForSelection(ctx: QuoteContext, selected: Iterable<string>): { chosen: Array<{ line: QuoteLineRow; info: RecurringLineInfo }>; unsupported: QuoteLineRow[] } {
  const picked = new Set(selected)
  const chosen: Array<{ line: QuoteLineRow; info: RecurringLineInfo }> = []
  const unsupported: QuoteLineRow[] = []
  for (const l of ctx.lines) {
    if (!isRecurringLine(l)) continue
    // Only the lines that are part of the sale are checked: a bad OPTIONAL line the customer did not tick never blocks the rest.
    if (isOptionalLine(l) && !picked.has(l.id)) continue
    if (!recurringLineSellable(ctx, l)) {
      unsupported.push(l)
      continue
    }
    chosen.push({ line: l, info: ctx.recurring[l.id] })
  }
  return { chosen, unsupported }
}

/** Why this quote, with its starting choices, has nothing to charge (null = it has). The send gate and "Mark as presented or sent" say the same words. */
export function zeroQuoteProblem(ctx: QuoteContext): string | null {
  const ids = defaultSelectedIds(ctx.lines)
  const { chosen } = recurringForSelection(ctx, ids)
  if (!nothingToCharge(priceForSelection(ctx, ids).totalCents, chosen.reduce((n, c) => n + c.info.facts.firstSeasonCents, 0))) return null
  if (chosen.length === 0) return hasUntickedPricedOption(ctx.lines.filter((l) => !isRecurringLine(l) || recurringLineSellable(ctx, l))) ? TICK_AN_OPTION : 'Add at least one item with a price.'
  return 'The recurring service on this quote has nothing to bill from its start date (no visits or months). Check its price and start date.'
}

/**
 * Why a quote still open for signing shows its customer no lines, prices or approve button, whatever its status says (null = show
 * it). The link stays alive. An approval (which the caller checks) wins over this.
 */
export function quoteHold(ctx: QuoteContext): 'unpriced' | 'saving' | null {
  if (quoteOpenState(ctx.proposal) !== 'open') return null
  return nothingToShow(ctx.lines, Number(ctx.proposal.total) || 0, priceForSelection(ctx, defaultSelectedIds(ctx.lines)).totalCents)
}

/** Is this quote held, by id, for readers that hold only a row with no total above $0 (portal, follow-ups)? One that cannot be loaded is too. */
export async function isQuoteBeingUpdated(admin: SupabaseClient, orgId: string, proposalId: string): Promise<boolean> {
  const ctx = await loadQuoteContext(admin, orgId, proposalId)
  return !ctx || quoteHold(ctx) !== null
}

/** The server's own key (never sent anywhere). Without one, a random key per process: links ask for another look, nothing leaks. */
const spareKey = randomBytes(32)
function keyedDigest(body: string): string {
  const root = process.env.SUPABASE_SERVICE_ROLE_KEY
  const key = root ? createHmac('sha256', root).update('quote-fingerprint-v1').digest() : spareKey
  return createHmac('sha256', key).update(body).digest('hex').slice(0, 32)
}

export function fingerprintOf(ctx: QuoteContext): string {
  const d = effectiveDeposit(ctx.proposal, ctx.settings)
  return quoteFingerprint({
    lines: ctx.lines,
    discountPercent: ctx.proposal.discount_percent,
    discountAmount: ctx.proposal.discount_amount,
    tax: ctx.tax,
    deposit: d,
    terms: quoteTerms(ctx),
    scope: ctx.proposal.scope_of_work ?? '',
    smallOrderRules: ctx.smallOrderRules,
  }, keyedDigest)
}

/* ------------------------------------------------------------------------------------------------------------------ *
 * The customer's page
 * ------------------------------------------------------------------------------------------------------------------ */

/** What a selection costs, with no line or unit price in it: all a customer's browser gets when line prices are off. */
export type CustomerPrice = { totalCents: number; discountCents: number; taxRows: Array<{ label: string; cents: number }>; autoLines: Array<{ id: string; name: string }> }

export function customerPrice(ctx: QuoteContext, selected: Iterable<string>): CustomerPrice {
  const p = priceForSelection(ctx, selected)
  return { totalCents: p.totalCents, discountCents: p.discountCents, taxRows: quoteTaxRows(p, ctx.tax), autoLines: p.autoLines.map((l) => ({ id: l.id, name: l.name })) }
}

export type QuoteViewState = 'open' | 'approved' | 'expired' | 'unavailable'

export type QuoteView = {
  state: QuoteViewState
  company: { name: string; phone: string; email: string; logoHref: string | null; color?: string; /** The company's own word for the document ("Proposal", "Estimate"). */ word?: string }
  customerName: string
  address: string
  title: string
  number: string
  scope: string
  /**
   * Line prices are off (the default). This object is sent to the customer's browser, so it then holds NO line or unit price:
   * no `cents` on items (a discount line keeps its amount), `lines` is empty, no small-order rules, and `price` carries the total
   * of the starting selection (`POST /api/q/<token>/price` answers for any other).
   */
  hideLinePrices?: true
  price?: CustomerPrice
  /** Every required line, by name: a customer must see what they are approving. (`show_to_customer` is the roofing proposal PDF's own flag and is not read here; price-book add-ons default it to false.) */
  required: Array<{ id: string; name: string; description: string; cents?: number; quantity?: number | null; unit?: string; imageUrl?: string }>
  options: Array<{ id: string; name: string; description: string; cents?: number; defaultOn: boolean; quantity?: number | null; unit?: string; imageUrl?: string }>
  /** Recurring service lines (a service plan is made on approval); shown apart from the one-time lines and total. */
  recurring: Array<{ id: string; name: string; description: string; detail: string; optional: boolean; defaultOn: boolean; imageUrl?: string }>
  /** The short terms line(s) for the recurring part, one per billing basis in use. */
  recurringTerms: string[]
  /** False for a recurring-only quote: no one-time total, no deposit. */
  hasOneTime: boolean
  /** A door soft wash: the customer signs by drawing with a finger (typed name + drawing); every other quote keeps the typed name only. */
  drawnSignature?: boolean
  /**
   * A door sale (16 CFR 429): the Notice of Cancellation as if signed now (seller from the company brand, cancel-by day in the
   * company zone). Undefined on every other quote; null on a door sale whose company has no name/address yet (cannot be signed).
   */
  doorNotice?: DoorSaleCancelNotice | null
  /** A door sale, for signing on the rep's phone: the e-sign notice and whether the company requires a code (lib/signing/in-person.ts). */
  inPerson?: { disclosure: ConsentDisclosure; codeRequired: boolean }
  /** For the live total on the page: every line's own amount with its option flag. */
  lines: QuoteLine[]
  /** Small-order rules, so the page works the charge out for what the customer ticks (the same function the server approves with). */
  smallOrderRules?: SmallOrderRules
  tax: QuoteTaxMode
  discountPercent: number
  discountAmount: number
  depositMode: string
  depositPercent: number
  depositFixedCents: number
  terms: string
  fingerprint: string
  /** Only when approved. */
  approval: null | {
    typedName: string
    approvedAt: string
    totalCents: number
    depositCents: number
    taxCents: number
    chosenNames: string[]
    depositState: 'none' | 'due' | 'paid' | 'pending'
    canPayOnline: boolean
    /** Site-relative download of the approved copy (token route), when the PDF exists. */
    copyHref: string | null
  }
}

/** Percent lines get their dollar amount from the pricing function, so each shown amount is what is charged. */
export function buildQuoteView(args: {
  ctx: QuoteContext
  state: QuoteViewState
  company: QuoteView['company']
  approval: QuoteView['approval']
  /** Photo URL by line id (`loadQuotePhotos`): only lines of THIS quote can appear, and a line without an entry shows no photo. */
  photos?: Record<string, string>
  doorNotice?: DoorSaleCancelNotice | null
  inPerson?: QuoteView['inPerson']
}): QuoteView {
  const { ctx } = args
  const photoOf = (id: string) => (args.photos?.[id] ? { imageUrl: args.photos[id] } : {})
  const all = priceForSelection(ctx, ctx.lines.filter(isOptionalLine).map((l) => l.id))
  const hide = !ctx.showLinePrices
  const required: QuoteView['required'] = []
  const options: QuoteView['options'] = []
  const recurring: QuoteView['recurring'] = []
  const terms: string[] = []
  for (const l of ctx.lines) {
    if (isRecurringLine(l)) {
      const info = ctx.recurring[l.id]
      // A line that cannot be sold is hidden when optional (it can't be ticked); a required one makes the quote unavailable (below).
      if (info && recurringLineSellable(ctx, l)) {
        recurring.push({ id: l.id, name: l.name, description: l.description ?? '', detail: info.facts.detail, optional: isOptionalLine(l), defaultOn: l.optional_default_on === true, ...photoOf(l.id) })
        if (!terms.includes(info.facts.termsLine)) terms.push(info.facts.termsLine)
      }
      continue
    }
    const cents = all.lineCents[l.id] ?? 0
    // Line prices off: nothing priced leaves the server, and a percent line carries no rate either (it gives the amount away).
    const money = !hide || cents < 0 ? { cents } : {}
    const bought = hide && l.unit === 'percent' ? { quantity: null, unit: '' } : { quantity: l.quantity ?? null, unit: l.unit ?? '' }
    const item = { id: l.id, name: l.name, description: l.description ?? '', ...money, ...bought, ...photoOf(l.id) }
    if (isOptionalLine(l)) options.push({ ...item, defaultOn: l.optional_default_on === true })
    else required.push(item)
  }
  const p = ctx.proposal
  const d = effectiveDeposit(p, ctx.settings)
  // A recurring line that cannot be sold (plans switched off, template removed) makes the quote unavailable rather than approvable.
  const blocked = args.state === 'open' && recurringForSelection(ctx, []).unsupported.length > 0
  return {
    state: blocked ? 'unavailable' : args.state,
    company: args.company,
    customerName: p.customer_name ?? '',
    address: p.customer_address ?? '',
    title: p.title ?? 'Quote',
    number: p.proposal_number ?? '',
    scope: p.scope_of_work ?? '',
    ...(hide ? { hideLinePrices: true as const, price: customerPrice(ctx, ctx.lines.filter((l) => isOptionalLine(l) && l.optional_default_on === true).map((l) => l.id)) } : {}),
    required,
    options,
    recurring,
    recurringTerms: terms,
    hasOneTime: ctx.lines.some((l) => !isRecurringLine(l)),
    drawnSignature: ctx.softWash != null,
    ...(args.doorNotice !== undefined ? { doorNotice: args.doorNotice } : {}),
    ...(args.inPerson ? { inPerson: args.inPerson } : {}),
    lines: hide ? [] : ctx.lines.map((l) => ({ id: l.id, unit: l.unit, pricebook_item_id: l.pricebook_item_id ?? null, quantity: l.quantity, unit_price: l.unit_price, line_total: l.line_total, taxable: l.taxable, is_optional: l.is_optional, optional_default_on: l.optional_default_on, ...(isRecurringLine(l) ? { service_plan_template_id: l.service_plan_template_id } : {}) })),
    ...(hide ? {} : { smallOrderRules: ctx.smallOrderRules }),
    tax: ctx.tax,
    discountPercent: hide ? 0 : Number(p.discount_percent) || 0,
    discountAmount: hide ? 0 : Number(p.discount_amount) || 0,
    depositMode: d.mode,
    depositPercent: d.percent,
    depositFixedCents: d.fixedCents,
    terms: quoteTerms(ctx),
    fingerprint: fingerprintOf(ctx),
    approval: args.approval,
  }
}

/**
 * The photos a customer's quote page may show, by LINE id: a one-time line's price-book item photo, a recurring line's plan
 * template photo. Ids come only from this quote's own lines (`ctx.lines`) and are read in this company, so no other quote's,
 * customer's or company's picture can appear. Display data: any failure = no photos. Only the page calls this (not approval).
 */
export async function loadQuotePhotos(admin: SupabaseClient, orgId: string, ctx: QuoteContext): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  try {
    const items = await loadPhotoUrls(admin, orgId, 'pricebook_items', ctx.lines.filter((l) => !isRecurringLine(l)).map((l) => l.pricebook_item_id))
    const plans = await loadPhotoUrls(admin, orgId, 'service_plan_templates', ctx.lines.filter(isRecurringLine).map((l) => l.service_plan_template_id))
    for (const l of ctx.lines) {
      const url = isRecurringLine(l) ? (l.service_plan_template_id ? plans.get(l.service_plan_template_id) : undefined) : l.pricebook_item_id ? items.get(l.pricebook_item_id) : undefined
      if (url) out[l.id] = url
    }
  } catch (e) {
    console.error('[quote] photos unavailable', e)
  }
  return out
}

/** The heading's word only: if it cannot be read the page says "quote", and never fails to open. */
async function documentWord(admin: Parameters<typeof loadOrgProfile>[0], orgId: string): Promise<string> {
  try {
    return (await loadOrgProfile(admin, orgId)).terms.proposal
  } catch {
    return ''
  }
}

export async function companyForQuote(admin: SupabaseClient, orgId: string): Promise<QuoteView['company']> {
  const brand = await getDocumentBrand(admin, orgId)
  const { data: org } = await admin.from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
  const logoHref = orgLogoHref(orgId, (org ?? {}) as Parameters<typeof orgLogoHref>[1])
  return { name: brand.casualName || brand.name, phone: brand.phone, email: brand.email, logoHref, color: readCustomerButton((org as { settings?: unknown } | null)?.settings), word: await documentWord(admin, orgId) }
}
