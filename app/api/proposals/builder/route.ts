import { NextRequest, NextResponse } from 'next/server'
import { dealHiddenFrom, proposalHiddenFrom, limitCol } from '@/lib/category-scope'
import { createClient } from '@supabase/supabase-js'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { tabsFor } from '@/lib/customer-file/access'
import { mayQuote } from '@/lib/customer-file/quote-href'
import { resolveThreadViewer } from '@/lib/threads/viewer'
import { loadBuilderMeasurement, loadQuoteMeasurements } from '@/lib/proposal-builder-measurement'
import { createServiceClient } from '@/lib/supabase/service'
import { isMissingColumn } from '@/lib/supabase/errors'
import { stripPricebookCosts } from '@/lib/pricebook-costs'
import { itemsForList, readFrozenSmallOrderRules } from '@/lib/price-list'
import { ownListIdOrNull, PRICE_BOOK_READ_MESSAGE, PriceBookReadError, priceQuoteLines, resolveQuotePriceList } from '@/lib/price-list-server'
import { canSeeFinancials } from '@/lib/financials-access'
import { loadBuilderQuoteMargin } from '@/lib/quote-margin-server'
import { uiToneOf } from '@/lib/warm-tone'
import { roundMoney } from '@/lib/money'
import { builderPlanTemplates, cleanRecurringLines, planStartDefaults } from '@/lib/quotes/recurring-lines'
import { isRecurringLine } from '@/lib/quotes/recurring'
import { readSalesTaxSettings } from '@/lib/sales-tax'
import { assessQuote, chargeEditsOf, type QuoteAssessment } from '@/lib/quote-pricing'
import { PRICE_CHECK_UNKNOWN, QuotePricingReadError } from '@/lib/quote-pricing-db'
import { legacyProposalMoneyFields, proposalSalesTaxFields } from '@/lib/sales-tax-server'
import { loadOrgProfile, resolveOrgProfile, roofingOr, t } from '@/lib/org-profile'
import { createProposal, mergeFinancingIntoProposal, missingSoldSquareColumn, PRICE_CHECK_FAILED, PRICE_NOTE, priceLockFor, proposalLineItemRow, settleAndGate, stripSoldSquareFields, withoutLockFields, type PriceLock } from '@/lib/proposals/create-proposal'

export const dynamic = 'force-dynamic'

function getSessionFromRequest(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const projectRef = supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] || ''
  const cookieName = `sb-${projectRef}-auth-token`
  
  const singleCookie = req.cookies.get(cookieName)
  if (singleCookie?.value) {
    try {
      const decoded = decodeURIComponent(singleCookie.value)
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunk = req.cookies.get(`${cookieName}.${i}`)
    if (!chunk?.value) break
    chunks.push(chunk.value)
    i++
  }
  
  if (chunks.length > 0) {
    try {
      const decoded = decodeURIComponent(chunks.join(''))
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
  
  return null
}

function getAuthClient(req: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const sessionData = getSessionFromRequest(req)
  
  return {
    client: createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: sessionData?.access_token
        ? { headers: { Authorization: `Bearer ${sessionData.access_token}` } }
        : undefined,
    }),
    accessToken: sessionData?.access_token,
  }
}

/**
 * The builder (GET and every write) is for people who may quote: THE rule `mayQuote` (field roles refused first, by role slug or
 * custom-role name, then the Sales tab, not pricing-barred / sales-document barred, not setter-like). Same answer as the Customer
 * File's quote links, so a link a person cannot see is also a door they cannot open.
 */
async function builderRefused(admin: ReturnType<typeof createServiceClient>, userId: string, profile: { org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }): Promise<boolean> {
  const viewer = await resolveThreadViewer(admin, { id: userId, org_id: profile.org_id, role: profile.role, custom_role_id: profile.custom_role_id ?? null, is_super_admin: profile.is_super_admin ?? null })
  return !mayQuote(tabsFor(viewer, { hasJob: false }), viewer)
}

// GET - Load builder data (pricebook items, templates, opportunity, measurement)
export async function GET(request: NextRequest) {
  try {
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile for org_id and role
    const { data: profile } = await adminClient
      .from('users')
      .select(`org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await builderRefused(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const searchParams = request.nextUrl.searchParams
    const opportunityIdParam = searchParams.get('opportunity_id')
    const measurementId = searchParams.get('measurement_id')
    const proposalIdParam = searchParams.get('proposal_id')

    let existingProposal: { proposal: Record<string, unknown>; lineItems: Record<string, unknown>[] } | null = null
    let proposalOpportunityId: string | null = null

    if (proposalIdParam) {
      const { data: propRow, error: propErr } = await adminClient
        .from('proposals')
        .select('*')
        .eq('id', proposalIdParam)
        .eq('org_id', profile.org_id)
        .single()

      if (!propErr && propRow) {
        proposalOpportunityId = (propRow as { opportunity_id?: string | null }).opportunity_id ?? null
        const { data: lineRows } = await adminClient
          .from('proposal_line_items')
          .select('*')
          .eq('proposal_id', proposalIdParam)
          .order('sort_order')

        existingProposal = {
          proposal: propRow as Record<string, unknown>,
          lineItems: (lineRows || []) as Record<string, unknown>[],
        }
      }
    }

    const effectiveOpportunityId = opportunityIdParam || proposalOpportunityId
    // Limited to some work categories: a deal (or proposal) outside them is "not found".
    if (effectiveOpportunityId && (await dealHiddenFrom(adminClient, profile, effectiveOpportunityId))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!effectiveOpportunityId && proposalIdParam && (await proposalHiddenFrom(adminClient, profile, proposalIdParam))) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Which price list: the quote's own, else the customer's, else the default (lib/price-list.ts). A company with one
    // list (roofing) is offered every item, exactly as before.
    const listOverride = searchParams.get('items_for_list')
    const savedListId = existingProposal ? ((existingProposal.proposal as { pricebook_id?: string | null }).pricebook_id ?? null) : null
    const customerRow = await (async () => {
      if (!effectiveOpportunityId) return null
      const { data: o } = await adminClient.from('opportunities').select('customer_id').eq('id', effectiveOpportunityId).eq('org_id', profile.org_id).maybeSingle()
      return (o as { customer_id?: string | null } | null)?.customer_id ?? null
    })()
    const priceList = await resolveQuotePriceList(adminClient, profile.org_id, {
      quoteListId: listOverride || savedListId,
      customerId: customerRow,
    })

    // Load pricebook items
    const { data: itemsAll } = await adminClient
      .from('pricebook_items')
      .select('*')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('category')
      .order('name')
    const items = itemsForList((itemsAll ?? []) as Array<{ pricebook_id?: string | null }>, priceList.listCount, priceList.id)

    // Filter based on visibility
    const costsOk = await canSeeFinancials(adminClient, { id: user.id, role: profile.role, custom_role_id: profile.custom_role_id })
    const itemsForRole = stripPricebookCosts(items as Array<Record<string, unknown>> | null, costsOk)
    const visibleItems = (itemsForRole as any[]).filter((item: any) => {
      if (!item.visibility || item.visibility === 'all' || item.visibility === 'sales_reps') return true
      if (item.visibility === 'managers' && ['admin', 'regional_manager', 'sales_manager'].includes(profile.role)) return true
      if (item.visibility === 'admin_only' && profile.role === 'admin') return true
      return false
    })

    // The rep switched the quote's price list: only the items change (the rest of the page keeps what was typed).
    if (listOverride) {
      return NextResponse.json({
        pricebookItems: visibleItems.filter((i: any) => !i.is_adder),
        adders: visibleItems.filter((i: any) => i.is_adder),
        priceListId: priceList.id,
      })
    }

    // Load templates
    const { data: templates } = await adminClient
      .from('proposal_templates')
      .select('*')
      .eq('org_id', profile.org_id)
      .eq('active', true)

    // Load org pricing settings (for default pricing)
    const { data: org } = await adminClient
      .from('orgs')
      .select('settings')
      .eq('id', profile.org_id)
      .single()

    const orgPricing = org?.settings?.pricing || {}
    const orgProfile = resolveOrgProfile(org?.settings)

    // Load opportunity data if provided (URL or from proposal being edited)
    let opportunity = null
    if (effectiveOpportunityId) {
      const { data: opp } = await adminClient
        .from('opportunities')
        .select('*, leads(*), customers(*)')
        .eq('id', effectiveOpportunityId)
        .eq('org_id', profile.org_id)
        .single()
      opportunity = opp
    }

    // The service-role client bypasses RLS, so every measurement lookup must
    // explicitly remain inside the authenticated user's organization.
    // An existing quote shows its OWN drawing; a newer one on the deal is only offered (lib/proposal-builder-measurement.ts).
    let newerMeasurement: Record<string, any> | null = null
    let measurement: any
    if (existingProposal) {
      const q = await loadQuoteMeasurements(adminClient, profile.org_id, {
        proposal: existingProposal.proposal,
        measurementId,
        opportunityId: effectiveOpportunityId,
      })
      measurement = q.measurement
      newerMeasurement = q.newer
    } else {
      measurement = await loadBuilderMeasurement(adminClient, profile.org_id, measurementId, effectiveOpportunityId)
    }

    const leadFromOpp = opportunity?.leads
      ? Array.isArray(opportunity.leads)
        ? opportunity.leads[0]
        : opportunity.leads
      : null

    // If still no measurement but opportunity has roof_squares, create a virtual measurement object
    // (Not for a quote that saved its own squares: it keeps them and shows no other drawing.)
    if (!measurement && opportunity?.roof_squares && !(Number(existingProposal?.proposal.measured_squares) > 0)) {
      measurement = {
        id: 'from-opportunity',
        total_squares: opportunity.roof_squares,
        total_area_sqft: opportunity.roof_squares * 100,
        address_text: opportunity.address_text || leadFromOpp?.address_text,
        source: 'opportunity',
      }
    }

    // Load roofing types
    const { data: roofingTypesRaw } = await adminClient
      .from('roofing_types')
      .select('*')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('sort_order')
    
    // Map database fields to frontend expected fields
    // Convert pricing based on pricing_unit: sqft needs to be multiplied by 100 to get per-square price
    const roofingTypes = stripPricebookCosts((roofingTypesRaw || []).map((rt: any) => {
      let pricePerSquare = rt.unit_price || 0
      let materialCostPerSquare = rt.material_cost || null
      let laborCostPerSquare = rt.labor_cost || null
      
      // If pricing is per sq ft, multiply by 100 to convert to per square (1 square = 100 sq ft)
      if (rt.pricing_unit === 'sqft') {
        pricePerSquare = pricePerSquare * 100
        if (materialCostPerSquare) materialCostPerSquare = materialCostPerSquare * 100
        if (laborCostPerSquare) laborCostPerSquare = laborCostPerSquare * 100
      }
      
      return {
        ...rt,
        price_per_square: pricePerSquare,
        material_cost_per_square: materialCostPerSquare,
        labor_cost_per_square: laborCostPerSquare,
      }
    }), costsOk)

    // If no pricebook items exist, create default items from org pricing settings
    let pricebookItems = visibleItems.filter((i: any) => !i.is_adder)
    
    if (pricebookItems.length === 0 && orgPricing.price_per_square_installed) {
      // Create virtual pricebook items from org pricing
      const defaultItems = []
      
      if (orgPricing.price_per_square_installed) {
        defaultItems.push({
          id: 'default-roofing-install',
          name: roofingOr(orgProfile, 'Roofing Installation', `${t(orgProfile, 'install')} service`),
          category: roofingOr(orgProfile, 'Roofing', 'Service'),
          unit: 'square',
          unit_price: orgPricing.price_per_square_installed,
          is_adder: false,
          visibility: 'all',
          is_virtual: true, // Flag to indicate this is not from pricebook
        })
      }
      
      if (orgPricing.price_per_watt) {
        defaultItems.push({
          id: 'default-solar-install',
          name: 'Solar Installation',
          category: 'Solar',
          unit: 'watt',
          unit_price: orgPricing.price_per_watt,
          is_adder: false,
          visibility: 'all',
          is_virtual: true,
        })
      }
      
      pricebookItems = defaultItems
    }

    const { data: financingPrograms } = await adminClient
      .from('financing_programs')
      .select('id, org_id, lender_name, financing_rate, term_months, sort_order, active, created_at, updated_at')
      .eq('org_id', profile.org_id)
      .eq('active', true)
      .order('sort_order')
      .order('lender_name')

    const planTemplateOptions = await builderPlanTemplates(adminClient, profile.org_id)
    // Margin panel (people who may see costs only), sod waste default and trip rule (lib/quote-margin.ts). Nothing stored = all null.
    const margin = await loadBuilderQuoteMargin(adminClient, profile.org_id, org?.settings, { costsOk, opportunity })
    return NextResponse.json({
      pricebookItems,
      // Price lists: shown as a dropdown only when the company keeps more than one.
      // Recurring service (service plan templates) for the quote builder; empty unless Service plans + Online quote approval are on.
      servicePlanTemplates: planTemplateOptions,
      // Where a new recurring line starts until the rep picks a date: a plan a week out, a package the 1st of the first month at least
      // 7 days out. ONE time-zone read, and only when plans can be quoted (the step-6 picker can be opened on any such quote, which the
      // server cannot know ahead of time; ?plan_template= needs it at once). Roofing and plan-less companies make no read.
      ...(planTemplateOptions.length > 0 ? await planStartDefaults(adminClient, profile.org_id) : { planStartDefault: null, packageStartDefault: null }),
      priceLists: priceList.lists,
      priceListId: priceList.id,
      adders: visibleItems.filter((i: any) => i.is_adder),
      templates: templates || [],
      roofingTypes: roofingTypes || [],
      financingPrograms: financingPrograms || [],
      opportunity,
      measurement,
      newerMeasurement,
      existingProposal,
      opportunityIdFromProposal: proposalOpportunityId,
      role: profile.role,
      orgId: profile.org_id,
      userId: user.id,
      orgPricing, // Include pricing settings for reference
      // Sales tax (lib/sales-tax.ts): null = not set up (one typed rate per quote).
      salesTax: readSalesTaxSettings(org?.settings),
      customerTaxExempt: customerTaxExemptFromOpportunity(opportunity),
      quoteMargin: margin.quoteMargin,
      quoteExtras: margin.quoteExtras,
      // The company's look (owner switch, lib/warm-tone.ts): 'plain' unless turned on. Colors only, no data.
      uiTone: uiToneOf(org?.settings),
    })
  } catch (error) {
    console.error('Proposal builder data API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to load builder data' 
    }, { status: 500 })
  }
}

function customerTaxExemptFromOpportunity(opportunity: unknown): boolean {
  const c = (opportunity as { customers?: unknown } | null)?.customers
  const row = Array.isArray(c) ? c[0] : c
  return (row as { tax_exempt?: boolean } | null)?.tax_exempt === true
}
// POST - Create a new proposal
export async function POST(request: NextRequest) {
  try {
    const { client: authClient, accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile for org_id
    const { data: profile } = await adminClient
      .from('users')
      .select(`org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await builderRefused(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const { proposal, lineItems } = body
    const smallOrderEdits = (body as { smallOrderEdits?: Record<string, unknown> | null }).smallOrderEdits ?? null
    if (proposal?.opportunity_id && (await dealHiddenFrom(adminClient, profile, String(proposal.opportunity_id)))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const created = await createProposal(adminClient, { userId: user.id, orgId: profile.org_id, actor: { ...profile, id: user.id } }, { proposal, lineItems, smallOrderEdits })
    if (!created.ok) return NextResponse.json({ error: created.error, ...(created.code ? { code: created.code } : {}) }, { status: created.status })

    return NextResponse.json({ proposal: created.proposal, ...(created.priceNote ? { priceNote: created.priceNote } : {}), ...(created.priceApproval ? { priceApproval: created.priceApproval } : {}) })
  } catch (error) {
    console.error('Proposal builder API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to create proposal' 
    }, { status: 500 })
  }
}

// PUT — Update an existing proposal and replace line items (draft / sent / viewed)
export async function PUT(request: NextRequest) {
  try {
    const { client: authClient, accessToken } = getAuthClient(request)

    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken)
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    const { data: profile } = await adminClient
      .from('users')
      .select(`org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await builderRefused(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const { proposal_id, proposal, lineItems } = body as {
      proposal_id?: string
      proposal: Record<string, unknown>
      lineItems?: unknown[]
      smallOrderEdits?: Record<string, unknown> | null
    }
    const smallOrderEdits = (body as { smallOrderEdits?: Record<string, unknown> | null }).smallOrderEdits ?? null
    const orgProfile = await loadOrgProfile(adminClient, profile.org_id)

    if (!proposal_id || typeof proposal_id !== 'string') {
      return NextResponse.json({ error: 'proposal_id is required' }, { status: 400 })
    }

    const { data: existing, error: existingError } = await adminClient
      .from('proposals')
      .select('id, org_id, status, sent_at, opportunity_id, updated_at')
      .eq('id', proposal_id)
      .eq('org_id', profile.org_id)
      .single()

    if (existingError || !existing) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }
    // Limited to some work categories: a proposal on a deal outside them answers like it does not exist.
    if (await proposalHiddenFrom(adminClient, profile, proposal_id)) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }

    if (['accepted', 'declined'].includes(String(existing.status))) {
      return NextResponse.json(
        { error: 'Cannot edit accepted or declined proposals' },
        { status: 400 }
      )
    }

    const { data: signedSaleAgreement } = await adminClient
      .from('order_form_contracts')
      .select('id')
      .eq('org_id', profile.org_id)
      .eq('proposal_id', proposal_id)
      .in('agreement_type', SALE_AGREEMENT_TYPES)
      .eq('status', 'completed')
      .limit(1)
      .maybeSingle()

    if (signedSaleAgreement) {
      return NextResponse.json(
        { error: 'Cannot edit a proposal after a signed Installation or Repair Agreement exists' },
        { status: 400 }
      )
    }

    // A save never moves a quote to another deal, and never attaches one the person may not see (POST checks the deal the same way).
    const storedDealId = (existing as { opportunity_id?: string | null }).opportunity_id ?? null
    const bodyDealId = proposal?.opportunity_id ? String(proposal.opportunity_id) : null
    if (storedDealId && bodyDealId !== storedDealId) {
      return NextResponse.json({ error: 'This quote belongs to another deal and cannot be moved here. Reload and try again.' }, { status: 409 })
    }
    if (!storedDealId && bodyDealId && (await dealHiddenFrom(adminClient, profile, bodyDealId))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    // builder PUT is the only proposals.updated_at writer; a trigger (migration 018 update_proposals_updated_at, not in prod) would break this check.
    // The page sends the updated_at it loaded: refuse when the quote has changed since (another tab, another person).
    const loadedAt = (body as { loaded_updated_at?: unknown }).loaded_updated_at
    const storedAt = (existing as { updated_at?: string | null }).updated_at
    if (typeof loadedAt === 'string' && storedAt && new Date(loadedAt).getTime() !== new Date(storedAt).getTime()) {
      return NextResponse.json({ error: 'This quote changed since you opened it — reload.' }, { status: 409 })
    }

    if (!proposal?.customer_name || !String(proposal.customer_name).trim()) {
      return NextResponse.json({ error: 'Customer name is required' }, { status: 400 })
    }
    if (!proposal?.customer_address || !String(proposal.customer_address).trim()) {
      return NextResponse.json({ error: 'Customer address is required' }, { status: 400 })
    }

    const cleanProposal: Record<string, unknown> = {
      customer_name: String(proposal.customer_name).trim(),
      customer_email: proposal.customer_email ? String(proposal.customer_email).trim() : null,
      customer_phone: proposal.customer_phone ? String(proposal.customer_phone).trim() : null,
      customer_address: String(proposal.customer_address).trim(),
      opportunity_id: proposal.opportunity_id ? String(proposal.opportunity_id) : null,
      title: proposal.title ? String(proposal.title) : roofingOr(orgProfile, 'Roofing Proposal', t(orgProfile, 'proposal')),
      status: proposal.status ? String(proposal.status) : 'draft',
      subtotal: roundMoney(Number(proposal.subtotal) || 0),
      discount_amount: roundMoney(Number(proposal.discount_amount) || 0),
      discount_percent: Number(proposal.discount_percent) || 0,
      tax_rate: Number(proposal.tax_rate) || 0,
      tax_amount: roundMoney(Number(proposal.tax_amount) || 0),
      total: roundMoney(Number(proposal.total) || 0),
      financing_available: Boolean(proposal.financing_available),
      financing_program_id: proposal.financing_program_id ? String(proposal.financing_program_id) : null,
      financing_term_months: proposal.financing_term_months != null ? Number(proposal.financing_term_months) : null,
      financing_rate: proposal.financing_rate != null ? Number(proposal.financing_rate) : null,
      monthly_payment: proposal.monthly_payment != null ? roundMoney(Number(proposal.monthly_payment)) : null,
      scope_of_work: proposal.scope_of_work != null ? String(proposal.scope_of_work) : null,
      materials_description: proposal.materials_description != null ? String(proposal.materials_description) : null,
      warranty_info: proposal.warranty_info != null ? String(proposal.warranty_info) : null,
      measured_squares: proposal.measured_squares != null ? Number(proposal.measured_squares) : null,
      sold_waste_percent: proposal.sold_waste_percent != null ? Number(proposal.sold_waste_percent) : null,
      sold_squares: proposal.sold_squares != null ? Number(proposal.sold_squares) : null,
      recommended_order_squares:
        proposal.recommended_order_squares != null ? Number(proposal.recommended_order_squares) : null,
      accent_color: proposal.accent_color ? String(proposal.accent_color) : '#4f46e5',
      updated_at: new Date().toISOString(),
    }

    // The rep tapped "Newer measurement — use it": the quote now points at that drawing (this company's, on this deal).
    if (typeof proposal.roof_measurement_id === 'string' && proposal.roof_measurement_id) {
      const { data: m } = await adminClient
        .from('roof_measurements')
        .select('id, opportunity_id')
        .eq('id', proposal.roof_measurement_id)
        .eq('org_id', profile.org_id)
        .maybeSingle()
      const row = m as { id: string; opportunity_id?: string | null } | null
      if (!row || (row.opportunity_id && cleanProposal.opportunity_id && row.opportunity_id !== cleanProposal.opportunity_id)) {
        return NextResponse.json({ error: 'Measurement not found' }, { status: 404 })
      }
      cleanProposal.roof_measurement_id = row.id
    }

    // Price list this quote was built from (only when the browser sent one that is this company's own).
    const quoteListId = await ownListIdOrNull(adminClient, profile.org_id, proposal.pricebook_id, { allowRetired: true })
    if (quoteListId) cleanProposal.pricebook_id = quoteListId
    // The price book prices the lines (size option, quantity break, automatic small-order line): lib/price-list-server.ts priceQuoteLines.
    let lock: PriceLock
    try {
      lock = await priceLockFor(adminClient, profile.org_id, { ...profile, id: user.id })
    } catch (e) {
      if (e instanceof QuotePricingReadError) {
        console.error('[builder] price settings unreadable, save refused', e.message)
        return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
      }
      throw e
    }
    // With the price lock on, a save must carry the lines it is pricing: the stored ones are never judged blind.
    if (lock.on && !Array.isArray(lineItems)) return NextResponse.json({ error: 'lineItems required' }, { status: 400 })
    // The rules already frozen on this quote: a re-save keeps the small-order amounts it was edited to (best effort: a database without the column has none).
    let storedRules = {} as ReturnType<typeof readFrozenSmallOrderRules>
    {
      const { data: fr, error: frErr } = await adminClient.from('proposals').select('small_order_rules').eq('id', proposal_id).eq('org_id', profile.org_id).maybeSingle()
      if (!frErr) storedRules = readFrozenSmallOrderRules((fr as { small_order_rules?: unknown } | null)?.small_order_rules)
    }
    let priced: Awaited<ReturnType<typeof priceQuoteLines>> | null = null
    try {
      priced = Array.isArray(lineItems) ? await priceQuoteLines(adminClient, profile.org_id, lock.on ? (lineItems as Record<string, unknown>[]) : withoutLockFields(lineItems as Record<string, unknown>[]), { withList: lock.on, smallOrderEdits, storedRules }) : null
    } catch (e) {
      if (e instanceof PriceBookReadError) {
        console.error('[builder] price book unreadable, save refused', e.message)
        return NextResponse.json({ error: PRICE_BOOK_READ_MESSAGE }, { status: 503 })
      }
      throw e
    }
    // The small-order rules are frozen onto the quote (customer page, fingerprint and approval read only this copy).
    if (priced && Object.keys(priced.smallOrderRules).length > 0) cleanProposal.small_order_rules = priced.smallOrderRules
    const stampedLines = priced ? priced.lines : lineItems
    // Recurring (service plan) lines: checked against the template + company switches, saved with no one-time amount. With the lock on the template's price is stamped as their list price.
    let recurringChecked: Awaited<ReturnType<typeof cleanRecurringLines>> | null
    try {
      recurringChecked = Array.isArray(stampedLines) ? await cleanRecurringLines(adminClient, profile.org_id, stampedLines as Record<string, unknown>[], { withList: lock.on }) : null
    } catch (e) {
      console.error('[builder] recurring line check failed', e)
      return NextResponse.json({ error: PRICE_CHECK_UNKNOWN }, { status: 503 })
    }
    if (recurringChecked && !recurringChecked.ok) return NextResponse.json({ error: recurringChecked.error }, { status: 400 })
    const savedLines = recurringChecked ? recurringChecked.lines : stampedLines
    // Price lock: every price that differs from the price book (recurring lines: from the plan's price) needs a reason before anything is written.
    // The approval decision itself is made AFTER the save from the stored rows (settleAndGate), never from these numbers.
    const assessment: QuoteAssessment | null = lock.on && Array.isArray(savedLines) ? assessQuote({ lines: savedLines as never, discountAmount: Number(cleanProposal.discount_amount) || 0, discountPercent: Number(cleanProposal.discount_percent) || 0, settings: lock.settings, free: lock.free, chargeEdits: chargeEditsOf(priced?.smallOrderRules) }) : null
    if (assessment?.refusal) return NextResponse.json({ error: assessment.refusal, code: 'price_reason_needed' }, { status: 400 })

    // Company sales-tax rates: the server recomputes the money fields (lib/sales-tax-server.ts). Legacy quotes: unchanged.
    const taxFields = await proposalSalesTaxFields(adminClient, profile.org_id, cleanProposal.opportunity_id ? { ...proposal, opportunity_id: cleanProposal.opportunity_id } : proposal, Array.isArray(lineItems) ? ((priced?.adjusted ? priced.lines : (lineItems as Record<string, unknown>[])) as Record<string, unknown>[]).filter((li) => !isRecurringLine(li)) : [])
    if (taxFields) Object.assign(cleanProposal, taxFields)
    // The server changed a price or added a small-order line and this company has no saved tax rates: recompute the money from the lines.
    else if (priced?.adjusted) Object.assign(cleanProposal, legacyProposalMoneyFields(cleanProposal, priced.lines.filter((li) => !isRecurringLine(li))))

    const financingMerged = await mergeFinancingIntoProposal(adminClient, profile.org_id, {
      ...cleanProposal,
      financing_program_id: proposal.financing_program_id,
    })
    Object.assign(cleanProposal, financingMerged)

    // Saving a draft as sent is "sending": stamp when it started waiting (this path never wrote it, so follow-up queues
    // had no date). Only on the change to 'sent' — re-saving an already-sent proposal must not restart its clock.
    // With the price lock on the quote is NOT marked sent by this write: the gate decides from the stored rows first (settleAndGate), and only
    // then is it marked sent (nothing is written and taken back).
    const wantsSend = lock.on && cleanProposal.status === 'sent' && existing.status !== 'sent'
    if (wantsSend) {
      cleanProposal.status = existing.status ?? 'draft'
    } else if (cleanProposal.status === 'sent' && existing.status !== 'sent' && !existing.sent_at) {
      cleanProposal.sent_at = new Date().toISOString()
    }

    // A re-save with no small-order rule left clears the frozen copy (best effort: a database without the column has nothing to clear).
    if (priced && Object.keys(priced.smallOrderRules).length === 0) {
      const { data: had, error: hadErr } = await adminClient.from('proposals').select('small_order_rules').eq('id', proposal_id).eq('org_id', profile.org_id).maybeSingle()
      if (!hadErr && (had as { small_order_rules?: unknown } | null)?.small_order_rules) cleanProposal.small_order_rules = null
    }

    // Atomic stale check: the row is only written while its updated_at is still the one the page loaded (0 rows = changed meanwhile).
    const stale = <T,>(q: T): T => (typeof loadedAt === 'string' && loadedAt ? (q as unknown as { eq: (c: string, v: string) => T }).eq('updated_at', loadedAt) : q)
    let { data: updated, error: updateError } = await stale(adminClient
      .from('proposals')
      .update(cleanProposal)
      .eq('id', proposal_id)
      .eq('org_id', profile.org_id))
      .select()
      .single()

    // Before migration 202612020120 there is no roof_measurement_id column: save the rest.
    if (updateError && cleanProposal.roof_measurement_id && isMissingColumn(updateError, 'roof_measurement_id')) {
      delete cleanProposal.roof_measurement_id
      ;({ data: updated, error: updateError } = await stale(adminClient
        .from('proposals')
        .update(cleanProposal)
        .eq('id', proposal_id)
        .eq('org_id', profile.org_id))
        .select()
        .single())
    }

    if (updateError && missingSoldSquareColumn(updateError)) {
      ;({ data: updated, error: updateError } = await stale(adminClient
        .from('proposals')
        .update(stripSoldSquareFields(cleanProposal))
        .eq('id', proposal_id)
        .eq('org_id', profile.org_id))
        .select()
        .single())
    }

    if (updateError && typeof loadedAt === 'string' && loadedAt && updateError.code === 'PGRST116') {
      return NextResponse.json({ error: 'This quote changed since you opened it — reload.' }, { status: 409 })
    }
    if (updateError) {
      console.error('Proposal update error:', updateError)
      return NextResponse.json({ error: `Failed to update proposal: ${updateError.message}` }, { status: 400 })
    }

    // Price lock off: unchanged (a save without lines replaces them with none). Lock on: lines are required (400 above).
    const { error: delErr } = Array.isArray(lineItems) || !lock.on
      ? await adminClient.from('proposal_line_items').delete().eq('proposal_id', proposal_id)
      : { error: null }

    if (delErr) {
      console.error('Line items delete error:', delErr)
      return NextResponse.json({ error: `Failed to clear line items: ${delErr.message}`, proposal: updated }, { status: 400 })
    }

    if (savedLines && savedLines.length > 0) {
      const lineItemsToInsert = savedLines.map((item: any, index: number) => proposalLineItemRow(item, index, profile.org_id, proposal_id))

      const { error: lineItemsError } = await adminClient.from('proposal_line_items').insert(lineItemsToInsert)

      if (lineItemsError) {
        console.error('Line items insert error:', lineItemsError)
        return NextResponse.json(
          { error: `Failed to save proposal line items: ${lineItemsError.message}`, proposal: updated },
          { status: 400 }
        )
      }
    }

    const gate = lock.on ? await settleAndGate(adminClient, profile.org_id, proposal_id, { ...profile, id: user.id }, lock.free, lock.settings.repBandPercent, { wanted: wantsSend, sentAtBefore: (existing.sent_at as string | null) ?? null }) : null
    if (gate?.failed) {
      console.error('[builder] price check after save failed', gate.error)
      // Saved, but never sent on an unfinished check. (A save that did not ask to send still succeeded; the send gate recomputes on its own.)
      if (wantsSend) return NextResponse.json({ error: PRICE_CHECK_FAILED, code: 'price_check_failed', proposal: updated }, { status: 503 })
    }
    return NextResponse.json({ proposal: gate && !gate.failed && gate.sentNow ? { ...updated, ...gate.sentNow } : updated, ...(priced?.adjusted ? { priceNote: PRICE_NOTE } : {}), ...(gate && !gate.failed ? { priceApproval: gate.summary } : {}) })
  } catch (error) {
    console.error('Proposal builder PUT error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update proposal' },
      { status: 500 }
    )
  }
}
