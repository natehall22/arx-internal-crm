import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dealHiddenFrom } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { runAi, type AiRefusalCode } from '@/lib/ai/door'
import { estimateMatchTask } from '@/lib/ai/tasks'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { createProposal } from '@/lib/proposals/create-proposal'
import { quoteCustomerFromOpportunity } from '@/lib/proposals/customer-from-opportunity'
import { defaultTaxRates, LEGACY_MANUAL_DEFAULT_PERCENT } from '@/lib/sales-tax'
import { legacyProposalMoneyFields, loadOrgSalesTax } from '@/lib/sales-tax-server'
import { BUNDLES_PER_SQUARE } from '@/lib/roof-shingle-constants'
import { isMissingColumn } from '@/lib/supabase/errors'
import { saveRoofMeasurement } from '@/lib/roof-measurement-save'
import { orgFeatureOffResponse } from '@/lib/org-features-server'

/** Above the estimate task timeout (90 s), so the door can always settle and audit. */
export const maxDuration = 120

type RoofSection = {
  id?: string
  type?: string
  area_sqft?: number
  length_ft?: number
}

type EstimateConfig = {
  roofType: string
  wasteFactor: number
  layers: number
  manufacturer: string
  productLine: string
  preferredColor?: string
  replaceDecking: 'always' | 'if_needed' | 'never'
}

type PricebookItem = {
  id: string
  category?: string | null
  name?: string | null
  description?: string | null
  unit?: string | null
  unit_price?: number | null
  active?: boolean | null
}

type GeneratedLineItem = {
  pricebook_item_id: string | null
  category: string
  name: string
  quantity: number
  unit: string
  unit_price: number
  total_price: number
  is_labor: boolean
  is_taxable: boolean
  sort_order: number
}

/** Refusals the rep should hear about on the estimate (switched off / no key stay silent, as before the door). */
const ESTIMATE_DRAFT_SKIPPED_NOTE: Partial<Record<AiRefusalCode, string>> = {
  monthly_cap: 'AI draft skipped: this month\'s AI allowance is used up. Lines below are from the price book only.',
  run_cap: 'AI draft skipped: too much to send to the AI. Lines below are from the price book only.',
  not_set_up: 'AI draft skipped: AI is not set up yet. Lines below are from the price book only.',
  provider_error: 'AI draft skipped: the AI did not answer. Lines below are from the price book only.',
  timeout: 'AI draft skipped: the AI took too long. Lines below are from the price book only.',
  bad_output: 'AI draft skipped: the AI answer could not be used. Lines below are from the price book only.',
}

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100

/** Spelling aliases only ('sq' = square, feet = lf); any other unit is kept as written (a quote line's unit is free text). */
const normalizeUnit = (value: string): string => {
  const v = (value || '').trim().toLowerCase()
  if (!v) return 'each'
  if (v === 'sq' || v === 'squares') return 'square'
  if (v === 'linear_feet' || v === 'foot' || v === 'feet') return 'lf'
  return v
}

function deterministicMath(roofSections: RoofSection[], wasteFactor: number) {
  const facets = roofSections.filter((s) => (s.type || '').toLowerCase() === 'facet')
  const ridgesLf = roofSections
    .filter((s) => (s.type || '').toLowerCase() === 'ridge')
    .reduce((sum, s) => sum + (Number(s.length_ft) || 0), 0)
  const valleysLf = roofSections
    .filter((s) => (s.type || '').toLowerCase() === 'valley')
    .reduce((sum, s) => sum + (Number(s.length_ft) || 0), 0)
  const stepFlashingLf = roofSections
    .filter((s) => (s.type || '').toLowerCase() === 'step_flash')
    .reduce((sum, s) => sum + (Number(s.length_ft) || 0), 0)
  const wallFlashingLf = roofSections
    .filter((s) => (s.type || '').toLowerCase() === 'wall_flash')
    .reduce((sum, s) => sum + (Number(s.length_ft) || 0), 0)

  const totalAreaSqft = facets.reduce((sum, s) => sum + (Number(s.area_sqft) || 0), 0)
  const totalSquares = totalAreaSqft / 100
  const squaresWithWaste = totalSquares * (1 + wasteFactor / 100)
  const bundles = Math.ceil(squaresWithWaste * 3)
  const underlaymentRolls = Math.ceil((squaresWithWaste * 100) / 400)
  const starterRolls = Math.ceil((ridgesLf + valleysLf + 60) / 100)
  const ridgeCapBundles = Math.ceil((ridgesLf + valleysLf) / 33)
  const flashingLf = stepFlashingLf + wallFlashingLf

  return {
    totalAreaSqft: round2(totalAreaSqft),
    totalSquares: round2(totalSquares),
    squaresWithWaste: round2(squaresWithWaste),
    ridgesLf: round2(ridgesLf),
    valleysLf: round2(valleysLf),
    flashingLf: round2(flashingLf),
    stepFlashingLf: round2(stepFlashingLf),
    wallFlashingLf: round2(wallFlashingLf),
    bundles,
    underlaymentRolls,
    starterRolls,
    ridgeCapBundles,
  }
}

function findPricebookItemByKeyword(items: PricebookItem[], keywords: string[]): PricebookItem | null {
  const lowered = keywords.map((k) => k.toLowerCase())
  return (
    items.find((item) => {
      const haystack = `${item.name || ''} ${item.description || ''} ${item.category || ''}`.toLowerCase()
      return lowered.every((kw) => haystack.includes(kw))
    }) || null
  )
}

function deterministicFallbackLines(math: ReturnType<typeof deterministicMath>, items: PricebookItem[]) {
  const shingles = findPricebookItemByKeyword(items, ['shingle']) || findPricebookItemByKeyword(items, ['install'])
  const underlayment = findPricebookItemByKeyword(items, ['underlayment'])
  const starter = findPricebookItemByKeyword(items, ['starter'])
  const ridgeCap = findPricebookItemByKeyword(items, ['ridge'])
  const drip = findPricebookItemByKeyword(items, ['drip'])
  const valley = findPricebookItemByKeyword(items, ['valley'])
  const step = findPricebookItemByKeyword(items, ['step', 'flash'])
  const wall = findPricebookItemByKeyword(items, ['wall', 'flash'])

  const candidates = [
    {
      item: shingles,
      category: 'roofing',
      name: shingles?.name || 'Shingles / install',
      quantity: math.squaresWithWaste,
      unit: shingles?.unit || 'square',
      unit_price: Number(shingles?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: underlayment,
      category: 'roofing',
      name: underlayment?.name || 'Underlayment',
      quantity: math.underlaymentRolls,
      unit: underlayment?.unit || 'each',
      unit_price: Number(underlayment?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: starter,
      category: 'roofing',
      name: starter?.name || 'Starter course',
      quantity: math.starterRolls,
      unit: starter?.unit || 'each',
      unit_price: Number(starter?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: ridgeCap,
      category: 'roofing',
      name: ridgeCap?.name || 'Ridge cap',
      quantity: math.ridgeCapBundles,
      unit: ridgeCap?.unit || 'each',
      unit_price: Number(ridgeCap?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: drip,
      category: 'roofing',
      name: drip?.name || 'Drip edge',
      quantity: math.ridgesLf + math.valleysLf > 0 ? Math.ceil((math.ridgesLf + math.valleysLf) / 10) : 0,
      unit: drip?.unit || 'each',
      unit_price: Number(drip?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: valley,
      category: 'roofing',
      name: valley?.name || 'Valley metal',
      quantity: math.valleysLf,
      unit: valley?.unit || 'lf',
      unit_price: Number(valley?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: step,
      category: 'addons',
      name: step?.name || 'Step flashing',
      quantity: math.stepFlashingLf,
      unit: step?.unit || 'lf',
      unit_price: Number(step?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
    {
      item: wall,
      category: 'addons',
      name: wall?.name || 'Wall flashing',
      quantity: math.wallFlashingLf,
      unit: wall?.unit || 'lf',
      unit_price: Number(wall?.unit_price) || 0,
      is_labor: false,
      is_taxable: true,
    },
  ]

  return candidates
    .filter((line) => line.quantity > 0 && line.unit_price >= 0)
    .map((line, index) => ({
      pricebook_item_id: line.item?.id || null,
      category: line.category,
      name: line.name,
      quantity: round2(line.quantity),
      unit: line.unit,
      unit_price: round2(line.unit_price),
      total_price: round2(line.quantity * line.unit_price),
      is_labor: line.is_labor,
      is_taxable: line.is_taxable,
      sort_order: index,
    }))
}

/**
 * The price-book item an AI line names: by id when the id is one of the items offered; otherwise by name/description text
 * of at least 3 characters that matches exactly ONE item (an empty or short text, or one that fits several items, matches
 * nothing — the line stays unmatched and is flagged).
 */
function matchPricebookItem(item: Record<string, any>, items: PricebookItem[]): PricebookItem | null {
  const byId = typeof item.pricebook_item_id === 'string' ? items.find((p) => p.id === item.pricebook_item_id) : undefined
  if (byId) return byId
  const text = typeof item.description === 'string' ? item.description.trim().toLowerCase() : ''
  if (text.length < 3) return null
  const hits = items.filter((p) => `${p.name || ''} ${p.description || ''}`.toLowerCase().includes(text))
  return hits.length === 1 ? hits[0] : null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * One draft quote per drawing (owner, 2026-12-02): the same deal + sections + options give the same key, so a
 * second tap opens the quote the first one made. A changed drawing is a new key (a new draft beside the old one).
 */
function estimateSourceKey(input: {
  opportunityId: string
  roofSections: RoofSection[]
  config: EstimateConfig
}): string {
  const sections = input.roofSections.map((s) => [
    String(s.type || '').toLowerCase(),
    round2(Number(s.area_sqft) || 0),
    round2(Number(s.length_ft) || 0),
  ])
  const c = input.config
  const options = [c.roofType, Number(c.wasteFactor) || 12, c.layers, c.manufacturer, c.productLine, c.preferredColor ?? '', c.replaceDecking]
  const raw = JSON.stringify(['roof-estimate-v1', input.opportunityId, sections, options])
  return `roof:${createHash('sha256').update(raw).digest('hex')}`
}

/** The quote this drawing already made, if any. Before migration 202612020120 there is no key column: nothing is found. */
async function findQuoteForKey(client: SupabaseClient, orgId: string, key: string) {
  const { data, error } = await client
    .from('proposals')
    .select('*')
    .eq('org_id', orgId)
    .eq('estimate_source_key', key)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error, 'estimate_source_key')) return null
    throw new Error(`generate-estimate: find existing quote: ${error.message}`)
  }
  return (data as Record<string, any> | null) ?? null
}

/** The builder opens the draft; the drawing's own squares (and its saved measurement, when it has one) go along. */
function builderUrl(proposalId: string, opportunityId: string, measurementId: string | null, squares: number): string {
  const params = new URLSearchParams({ proposal_id: proposalId, opportunity_id: opportunityId })
  if (measurementId) params.set('measurement_id', measurementId)
  if (squares > 0) params.set('squares', String(squares))
  return `/proposals/builder?${params.toString()}`
}

/** Same shape the roof measure page has always read, plus `proposal` (where the draft quote is). Overhead is 0: a quote has none. */
async function quoteResponse(
  client: SupabaseClient,
  orgId: string,
  quote: Record<string, any>,
  extra: { opportunityId: string; math: ReturnType<typeof deterministicMath>; aiFlags: string[]; scopeSummary: string; existing: boolean }
) {
  const { data: lines } = await client
    .from('proposal_line_items')
    .select('id, category, name, unit, quantity, unit_price, line_total, sort_order')
    .eq('org_id', orgId)
    .eq('proposal_id', quote.id)
    .order('sort_order')
  const measurementId = typeof quote.roof_measurement_id === 'string' ? quote.roof_measurement_id : null
  const url = builderUrl(String(quote.id), extra.opportunityId, measurementId, extra.math.totalSquares)
  return NextResponse.json({
    estimate: {
      id: quote.id,
      status: quote.status || 'draft',
      subtotal: Number(quote.subtotal) || 0,
      overhead_pct: 0,
      overhead_amount: 0,
      tax_amount: Number(quote.tax_amount) || 0,
      total: Number(quote.total) || 0,
      ai_draft: true,
    },
    proposal: { id: quote.id, proposal_number: quote.proposal_number ?? null, url, existing: extra.existing },
    proposal_url: url,
    line_items: ((lines as any[]) || []).map((line) => ({
      id: line.id,
      category: line.category,
      description: line.name,
      quantity: Number(line.quantity) || 0,
      unit: line.unit,
      unit_price: Number(line.unit_price) || 0,
      total_price: Number(line.line_total) || 0,
      notes: null,
    })),
    ai_flags: extra.aiFlags,
    scope_summary: extra.scopeSummary,
    deterministic: extra.math,
  })
}

/**
 * Roof measure "Generate estimate" → a DRAFT QUOTE (proposals + proposal_line_items, status draft) through THE proposal writer
 * (`createProposal`, the builder's own), owned by the rep, on the deal, shown in Pipeline → Quotes and opened in the builder.
 * The dead `estimates` / `estimate_lines` tables are no longer written.
 */
export async function POST(request: Request) {
  try {
    const { authUser, profile } = await requireAuthApi()
    const supabase = createServiceClient()
    if (await resolveSalesDocAccessBarred(supabase, authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // Same switch as the roof measure tool and its Save (it saves a measurement now).
    const roofMeasureOff = await orgFeatureOffResponse(profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff

    const body = await request.json().catch(() => ({}))
    const { opportunityId, roofSections, config } = body as {
      opportunityId?: string
      roofSections?: RoofSection[]
      config?: EstimateConfig
    }
    // The drawing as the Save button would save it (MeasurementData). An old page without it: no measurement row is saved.
    const drawing = (body as { measurements?: unknown }).measurements
    const measurementsToSave = drawing && typeof drawing === 'object' && !Array.isArray(drawing) ? (drawing as Record<string, unknown>) : null

    if (!opportunityId) {
      return NextResponse.json({ error: 'opportunityId is required' }, { status: 400 })
    }
    if (!UUID_RE.test(opportunityId)) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    if (!Array.isArray(roofSections)) {
      return NextResponse.json({ error: 'roofSections is required' }, { status: 400 })
    }
    if (!config) {
      return NextResponse.json({ error: 'config is required' }, { status: 400 })
    }

    const facetSections = roofSections.filter((s) => (s.type || '').toLowerCase() === 'facet')
    if (
      facetSections.length > 0 &&
      facetSections.some((s) => !Number(s.area_sqft) || Number(s.area_sqft) <= 0)
    ) {
      return NextResponse.json(
        { error: 'Each roof facet must have a positive area (sq ft) before generating an estimate.' },
        { status: 400 }
      )
    }

    const wasteFactor = Number(config.wasteFactor) || 12
    const math = deterministicMath(roofSections, wasteFactor)

    const { data: opportunity } = await supabase
      .from('opportunities')
      .select('id, org_id, address_text, project_type, roof_squares, layers, notes')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)
      .single()

    if (!opportunity || (await dealHiddenFrom(supabase, profile, opportunityId))) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    // Second tap on the same drawing: open the quote it already made (no second draft, nothing sent to the AI).
    const sourceKey = estimateSourceKey({ opportunityId, roofSections, config })
    const already = await findQuoteForKey(supabase, profile.org_id, sourceKey)
    const answerWith = (quote: Record<string, any>, aiFlags: string[], scopeSummary: string, existing: boolean) =>
      quoteResponse(supabase, profile.org_id, quote, { opportunityId, math, aiFlags, scopeSummary, existing })
    if (already) {
      return answerWith(already, ['This drawing already has a draft quote. Opening it.'], '', true)
    }

    let pricebookItemsQuery = supabase
      .from('pricebook_items')
      .select('id, name, description, category, unit, unit_price, is_labor, is_taxable, active')
      .eq('org_id', profile.org_id)
      .eq('active', true)

    const manufacturerToken = (config.manufacturer || '').trim().toLowerCase()
    let { data: pricebookItems } = await pricebookItemsQuery.limit(300)
    pricebookItems = pricebookItems || []

    if (manufacturerToken) {
      const narrowed = pricebookItems.filter((item) =>
        `${item.name || ''} ${item.description || ''}`.toLowerCase().includes(manufacturerToken)
      )
      if (narrowed.length > 0) {
        pricebookItems = narrowed
      }
    }

    // Who the quote is for (the builder's own rule). Checked BEFORE the AI draft so a quote that cannot be saved spends nothing.
    const { data: oppWithPeople } = await supabase
      .from('opportunities')
      .select('*, leads(*), customers(*)')
      .eq('id', opportunityId)
      .eq('org_id', profile.org_id)
      .single()
    const customer = quoteCustomerFromOpportunity((oppWithPeople as Record<string, unknown> | null) ?? opportunity)
    if (!customer.customer_name.trim() || !customer.customer_address.trim()) {
      return NextResponse.json(
        { error: 'This deal needs a customer name and address before a quote can be made.' },
        { status: 400 }
      )
    }

    // Save the drawing first, through the roof measure Save button's own writer, so the quote points at a real measurement
    // (the builder reads its squares from it). Its checks (confirmed pitch, reviewed outlines) apply here too.
    let roofMeasurementId: string | null = null
    if (measurementsToSave) {
      const saved = await saveRoofMeasurement(supabase, { userId: authUser.id, orgId: profile.org_id }, { measurements: measurementsToSave, opportunityId })
      if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
      roofMeasurementId = String(saved.measurement.id)
    }

    // The AI draft goes through the AI door (lib/ai/door.ts, task `estimate_match`: pinned model, permission, spend
    // limits, audit). Any refusal or unusable answer = no AI draft, exactly as when no AI key was configured: the
    // deterministic lines below are used. A limit the owner should know about is said in the flags.
    let aiData: { matchedLineItems?: any[]; aiFlags?: string[]; scopeSummary?: string } = {}
    const draft = await runAi(estimateMatchTask, { userId: authUser.id, profile }, async () => ({
      input: {
        opportunity,
        config,
        deterministic: math,
        pricebook: pricebookItems.map((item) => ({
          id: item.id,
          category: item.category,
          name: item.name,
          description: item.description,
          unit: item.unit,
          unit_price: item.unit_price,
        })),
      },
      recordIds: [opportunityId],
    }))
    const skippedNote = draft.ok ? null : ESTIMATE_DRAFT_SKIPPED_NOTE[draft.code] ?? null
    if (draft.ok) aiData = draft.output as typeof aiData

    const aiMatched = Array.isArray(aiData.matchedLineItems) ? aiData.matchedLineItems : []
    const aiFlags = Array.isArray(aiData.aiFlags) ? aiData.aiFlags.filter((f) => typeof f === 'string') : []
    if (skippedNote) aiFlags.push(skippedNote)
    const scopeSummary = typeof aiData.scopeSummary === 'string' ? aiData.scopeSummary : ''

    const normalizedFromAI: GeneratedLineItem[] = aiMatched
      .map((item, idx) => {
        const quantity = round2(Number(item.quantity) || 0)
        const aiUnit = String(item.unit || '').trim()
        let matched = matchPricebookItem(item, pricebookItems)
        const name = String(item.name || item.description || matched?.name || '').trim()
        if (!name || quantity <= 0) return null
        // A price-book price is only meaningful in the price book's unit. The AI counted in another unit: keep the AI's
        // own unit and price, drop the link, and say so.
        if (matched && aiUnit && normalizeUnit(aiUnit) !== normalizeUnit(String(matched.unit || 'each'))) {
          aiFlags.push(`${name}: the AI counted in ${aiUnit} but your price book prices ${matched.unit || 'each'}. Check the quantity and price.`)
          matched = null
        }
        // A matched item is priced by the price book, in its unit; the AI's price only for an unmatched line.
        const unitPrice = round2(Number(matched ? matched.unit_price ?? 0 : item.unit_price ?? 0))
        const unit = matched ? String(matched.unit || 'each') : aiUnit || 'each'
        const category = String(item.category || matched?.category || 'roofing')

        return {
          pricebook_item_id: matched?.id || null,
          category,
          name,
          quantity,
          unit,
          unit_price: unitPrice,
          total_price: round2(quantity * unitPrice),
          is_labor: Boolean(item.is_labor ?? (matched as any)?.is_labor ?? false),
          is_taxable: Boolean(item.is_taxable ?? (matched as any)?.is_taxable ?? true),
          sort_order: idx,
        }
      })
      .filter(Boolean) as GeneratedLineItem[]

    const lineItems = normalizedFromAI.length > 0 ? normalizedFromAI : deterministicFallbackLines(math, pricebookItems)
    if (normalizedFromAI.some((l) => !l.pricebook_item_id)) {
      aiFlags.push('Some lines are not in your price book. Check their prices before sending.')
    }
    if (lineItems.some((l) => !(l.unit_price > 0))) {
      aiFlags.push('Some lines have no price ($0). Add a price before sending.')
    }

    // Sales tax: a company with saved rates starts on its default rates (the server computes them, as for the builder);
    // otherwise the original single typed rate the builder opens with. Both are computeProposalTotals.
    const salesTax = await loadOrgSalesTax(supabase, profile.org_id)
    const quoteLines = lineItems.map((line) => ({
      pricebook_item_id: line.pricebook_item_id,
      category: line.category,
      name: line.name,
      description: '',
      unit: normalizeUnit(line.unit),
      quantity: line.quantity,
      unit_price: line.unit_price,
      line_total: line.total_price,
      is_adder: false,
      show_to_customer: false,
      ...(salesTax ? { taxable: line.is_taxable } : {}),
    }))
    const recommendedOrderSquares = math.squaresWithWaste > 0 ? Math.ceil(Math.ceil(math.squaresWithWaste * BUNDLES_PER_SQUARE) / BUNDLES_PER_SQUARE) : null
    const proposalInput: Record<string, unknown> = {
      ...customer,
      opportunity_id: opportunityId,
      scope_of_work: scopeSummary || null,
      measured_squares: math.totalSquares > 0 ? math.totalSquares : null,
      sold_waste_percent: wasteFactor,
      sold_squares: math.squaresWithWaste > 0 ? math.squaresWithWaste : null,
      recommended_order_squares: recommendedOrderSquares,
      discount_amount: 0,
      discount_percent: 0,
      financing_available: false,
    }
    if (salesTax) {
      proposalInput.tax_lines = defaultTaxRates(salesTax).map((r) => ({ id: r.id }))
    } else {
      proposalInput.tax_rate = LEGACY_MANUAL_DEFAULT_PERCENT
      Object.assign(proposalInput, legacyProposalMoneyFields(proposalInput, quoteLines))
    }

    const created = await createProposal(
      supabase,
      { userId: authUser.id, orgId: profile.org_id, actor: { ...profile, id: authUser.id } },
      { proposal: proposalInput, lineItems: quoteLines, sourceKey, roofMeasurementId }
    )
    if (!created.ok) {
      // Two taps at once: the other one saved first; open that one.
      if (created.status === 409) {
        const winner = await findQuoteForKey(supabase, profile.org_id, sourceKey)
        if (winner) return answerWith(winner, ['This drawing already has a draft quote. Opening it.'], '', true)
      }
      return NextResponse.json({ error: created.error }, { status: created.status === 409 ? 500 : created.status })
    }

    return answerWith(created.proposal, aiFlags, scopeSummary, false)
  } catch (error) {
    console.error('AI estimate generation error:', error)
    return NextResponse.json({ error: 'Failed to generate estimate' }, { status: 500 })
  }
}
