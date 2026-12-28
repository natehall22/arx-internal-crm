import { geocodeAddress } from '@/lib/lead-map-pin'
import { lockedQuoteError } from '@/lib/contracts/terms'
import { readSalesTaxSettings, readStoredTaxLines } from '@/lib/sales-tax'
import { NextRequest, NextResponse } from 'next/server'
import { getActiveSessionUser } from '@/lib/supabase/active-session'
import { companyLookupUnavailableResponse } from '@/lib/supabase/company-unavailable-response'
import { proposalHiddenFrom, limitCol } from '@/lib/category-scope'
import { quotePriceBlock } from '@/lib/quote-pricing-db'
import { loadQuoteContext, zeroQuoteProblem } from '@/lib/quotes/load'
import { quoteColor, settingsOfRow } from '@/lib/company-look'
import { ORG_BRAND_COLUMNS, resolveOrgBrand, usesOriginalCompanyAssets } from '@/lib/org-brand'
import { readOrgFeatureSettings, resolveOrgFeatures } from '@/lib/org-features'
import { approvalAuthorizesWork, resolveOrgProfile } from '@/lib/org-profile'
import { resolveProposalContent } from '@/lib/proposal-content'
import { createClient } from '@supabase/supabase-js'
import { PROPOSAL_DELETE_PRIVILEGED_ROLES } from '@/lib/proposal-delete-access'
import { SALE_AGREEMENT_TYPES } from '@/lib/sales-metrics'
import { resolveProposalSoldRoofSquares } from '@/lib/sold-roof-squares'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'
import { soldDealPin } from '@/lib/deal-own-pin'
import { orgLogoHref } from '@/lib/files/files-object'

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

function normalizeText(value?: string | null) {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** What the rep is told when "Mark as presented or sent" finds the quote already moved on. */
const ALREADY_MOVED: Record<string, string> = { accepted: 'Already approved', declined: 'Already declined', viewed: 'Already sent, and the customer opened it', sent: 'Already marked as sent', expired: 'This quote has expired' }

const PRIVILEGED_FINANCING_ROLES = ['admin', 'operations', 'owner']

function stripFinancingSensitiveFields<T extends Record<string, unknown>>(
  proposal: T,
  role: string | undefined
): T {
  if (PRIVILEGED_FINANCING_ROLES.includes(role || '')) return proposal
  const next = { ...proposal }
  delete next.dealer_fee_percent
  delete next.dealer_fee_amount
  return next as T
}

// GET - Get a single proposal with all details
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile for org_id and role
    const { data: profile } = await adminClient
      .from('users')
      .select(`id, org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await resolveSalesDocAccessBarred(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (await proposalHiddenFrom(adminClient, profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Get proposal with creator info
    const { data: proposal, error: proposalError } = await adminClient
      .from('proposals')
      .select('*, users:created_by(full_name, email, phone)')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (proposalError || !proposal) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }

    const proposalForClient = stripFinancingSensitiveFields(
      proposal as Record<string, unknown>,
      profile.role
    )

    // Get company info
    const { data: company } = await adminClient
      .from('orgs')
      .select(`${ORG_BRAND_COLUMNS}, logo_url, settings`)
      .eq('id', profile.org_id)
      .single()

    // Get line items
    const { data: lineItems } = await adminClient
      .from('proposal_line_items')
      .select('*')
      .eq('proposal_id', params.id)
      .order('sort_order')

    // Get measurement data if opportunity exists
    let measurement = null
    if (proposal.opportunity_id) {
      const { data: measurementData } = await adminClient
        .from('roof_measurements')
        .select('*')
        .eq('opportunity_id', proposal.opportunity_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      measurement = measurementData
    }

    // This quote's own sale agreements: a signed one, else one still out for signature (voided ones are not read).
    const { data: saleAgreements } = await adminClient
      .from('order_form_contracts')
      .select('id, status, pdf_url')
      .eq('org_id', profile.org_id)
      .eq('proposal_id', params.id)
      .in('agreement_type', SALE_AGREEMENT_TYPES)
      .in('status', ['completed', 'pending_customer'])
      .order('created_at', { ascending: false })
      .limit(20)
    const agreements = (saleAgreements ?? []) as Array<{ status: string; pdf_url: string | null }>
    const signedSaleAgreement = agreements.find((a) => a.status === 'completed')
    const waitingAgreement = signedSaleAgreement ? null : agreements.find((a) => a.status === 'pending_customer')

    // The automatic satellite photo is shown only when the map finds the building itself; a near match can be anywhere.
    const address = String(proposal.customer_address ?? '')
    const satelliteExact = !!address.trim() && (await geocodeAddress(address, { timeoutMs: 2500 }))?.precise === true

    const companyBrand = company ? resolveOrgBrand(company) : null
    const orgProfile = resolveOrgProfile(company?.settings)
    // The PDF's note is saved with the copy that goes out, so an unreadable switch is never guessed (one retry, then the page asks for a
    // reload). A company with built-in contracts never reads it.
    let approvalAuthorizes = false
    if (companyBrand && approvalAuthorizesWork(orgProfile, true, usesOriginalCompanyAssets(companyBrand))) {
      const read = () => readOrgFeatureSettings(adminClient, profile.org_id)
      const switches = await read().catch(read).catch(() => null)
      if (!switches) return NextResponse.json({ error: 'Could not load this just now. Please reload the page.' }, { status: 503 })
      approvalAuthorizes = resolveOrgFeatures(switches, switches.entitlements).quoteApproval
    }

    return NextResponse.json({
      // Sales tax switched off and none on this quote: no "Sales tax (exempt)" row on the page or PDF.
      proposal: readSalesTaxSettings(company?.settings)?.enabled === false && !readStoredTaxLines(proposalForClient.tax_lines)?.length ? { ...proposalForClient, tax_exempt: false } : proposalForClient,
      lineItems: lineItems || [],
      satelliteExact,
      // Logo as a link through the public logo route (the browser PDF builder fetches it), never a `files` public URL.
      // `settings` is read only to find an older logo value; never send it to the browser.
      // orgs has no website column: the website comes from the org brand (lib/org-brand, settings.brand → default).
      company: company
        ? { ...omitSettings(company), website: companyBrand?.website, ...(readSalesTaxSettings(company.settings)?.enabled === false ? { sales_tax_off: true } : {}), short_name: companyBrand?.shortName, original: companyBrand ? usesOriginalCompanyAssets(companyBrand) : false, logo_url: orgLogoHref(profile.org_id, company), logo_dark_url: orgLogoHref(profile.org_id, company, { variant: 'dark' }) }
        : company,
      rep: proposalForClient.users,
      measurement,
      // The words on the PDF's cover / process / why-us pages, resolved once here (lib/proposal-content.ts) so the snapshot holds what was shown.
      content: resolveProposalContent(company, orgProfile, { approvalAuthorizes }),
      quoteColor: quoteColor(settingsOfRow(company)),
      has_completed_installation_contract: Boolean(signedSaleAgreement),
      agreement: signedSaleAgreement ? { state: 'signed', pdfUrl: signedSaleAgreement.pdf_url } : waitingAgreement ? { state: 'waiting', pdfUrl: null } : null,
      role: profile.role,
      current_user_id: user.id,
    })
  } catch (error) {
    console.error('Proposal detail API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch proposal' 
    }, { status: 500 })
  }
}

// PATCH - Update proposal (status, send, etc.)
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile for org_id
    const { data: profile } = await adminClient
      .from('users')
      .select(`id, org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await resolveSalesDocAccessBarred(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (await proposalHiddenFrom(adminClient, profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const rawBody = await request.json()

    // Whitelist updateable fields to prevent mass-assignment
    const ALLOWED_FIELDS = new Set([
      'status', 'accepted_at', 'declined_at', 'declined_reason',
      'inspection_notes', 'pdf_generated_at', 'cover_image_url',
      'customer_name', 'customer_email', 'customer_phone', 'customer_address',
      // Money fields (total/subtotal/tax_rate) are NOT patchable: only the builder save (POST/PUT
      // /api/proposals/builder) prices a quote, through lib/sales-tax. No caller sent them here (web, iOS checked 2026-11-10).
      'title', 'notes',
      'rep_signature_type', 'rep_signature_typed', 'rep_signature_data',
      'rep_signed_name', 'rep_signed_at',
      'customer_signature_type', 'customer_signature_typed', 'customer_signature_data',
      'customer_signed_name', 'customer_signed_at',
      'expiry_date', 'valid_until',
    ])
    const body: Record<string, unknown> = {}
    for (const key of Object.keys(rawBody)) {
      if (ALLOWED_FIELDS.has(key)) body[key] = rawBody[key]
    }
    if (Object.keys(body).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }

    // Get current proposal state before update
    const { data: currentProposal } = await adminClient
      .from('proposals')
      .select('status, sent_at, opportunity_id, customer_name, customer_email, customer_phone, customer_address, total, created_by')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (!currentProposal) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }
    /** "Mark as presented or sent" only ever moves a draft. Anything else (approved while this page was open, already sent) is left alone: the page gets the quote as it is now and says so. */
    const markingSent = body.status === 'sent'
    const alreadyMoved = async () => {
      const { data: now } = await adminClient.from('proposals').select('*').eq('id', params.id).eq('org_id', profile.org_id).maybeSingle()
      if (!now) return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
      const row = now as Record<string, unknown>
      return NextResponse.json({ proposal: stripFinancingSensitiveFields(row, profile.role), already: ALREADY_MOVED[String(row.status)] ?? 'This quote just changed. Nothing was marked.' })
    }
    if (markingSent && currentProposal.status !== 'draft') return alreadyMoved()

    const { data: signedSaleAgreement } = await adminClient
      .from('order_form_contracts')
      .select('id, quote_approval_id')
      .eq('org_id', profile.org_id)
      .eq('proposal_id', params.id)
      .in('agreement_type', SALE_AGREEMENT_TYPES)
      .eq('status', 'completed')
      .limit(1)
      .maybeSingle()

    if (signedSaleAgreement) {
      return NextResponse.json(
        { error: lockedQuoteError(signedSaleAgreement) },
        { status: 400 }
      )
    }

    const proposalSnapshot = currentProposal
    // Price lock: marking a quote sent (the stamp the follow-up queues read) is refused while it needs an owner's OK.
    if (markingSent) {
      const priceHold = await quotePriceBlock(adminClient, profile.org_id, params.id)
      if (priceHold) return NextResponse.json({ error: priceHold.error, code: priceHold.status === 503 ? 'price_check_unknown' : 'price_approval_needed' }, { status: priceHold.status })
      // A $0 quote is not marked sent, by the send gate's own check. Only a stored total of $0 asks: a recurring-only quote passes it.
      if (!(Number(currentProposal.total) > 0)) {
        const ctx = await loadQuoteContext(adminClient, profile.org_id, params.id)
        if (!ctx) return NextResponse.json({ error: 'Could not check the total just now. Try again.' }, { status: 503 })
        const zero = zeroQuoteProblem(ctx)
        if (zero) return NextResponse.json({ error: zero, code: 'zero_quote' }, { status: 409 })
      }
      // The server's own stamp, once: a quote that was ever sent keeps its first date.
      if (!currentProposal.sent_at) body.sent_at = new Date().toISOString()
    }

    // Update proposal. Marking sent is one conditional write: an approval that lands after the read above still wins.
    const update = adminClient.from('proposals').update(body).eq('id', params.id).eq('org_id', profile.org_id)
    const { data: proposal, error: updateError } = await (markingSent ? update.eq('status', 'draft') : update).select().maybeSingle()

    if (markingSent && !updateError && !proposal) return alreadyMoved()
    if (updateError || !proposal) {
      console.error('Proposal update error:', updateError)
      return NextResponse.json({ error: 'Failed to update proposal' }, { status: 500 })
    }

    // If proposal was just accepted, create a project
    let projectId: string | null = null
    if (body.status === 'accepted' && proposalSnapshot.status !== 'accepted') {
      console.log('Proposal accepted, creating project...')
      const { data: proposalLineItems } = await adminClient
        .from('proposal_line_items')
        .select('category, name, description, unit, quantity, is_adder')
        .eq('proposal_id', params.id)
      const soldRoofSquares = resolveProposalSoldRoofSquares(proposal as Record<string, unknown>, proposalLineItems || [])
      
      // Get opportunity details if available
      let opportunityData: any = null
      let leadId: string | null = null
      let customerId: string | null = null
      let leadData: any = null
      
      if (proposalSnapshot.opportunity_id) {
        const { data: opp } = await adminClient
          .from('opportunities')
          .select('*, lead_id, customer_id')
          .eq('id', proposalSnapshot.opportunity_id)
          .single()
        
        if (opp) {
          opportunityData = opp
          leadId = opp.lead_id
          customerId = opp.customer_id

          if (leadId) {
            const { data: lead } = await adminClient
              .from('leads')
              .select('id, customer_id, homeowner_name, email, phone, address_text, lat, lng')
              .eq('id', leadId)
              .eq('org_id', profile.org_id)
              .maybeSingle()

            if (lead) {
              leadData = lead
              // Prefer lead-linked customer over opportunity customer linkage.
              if (lead.customer_id) {
                customerId = lead.customer_id
              }
            }
          }
          
          // Proposal acceptance can create production prep, but dashboard sales count only
          // completed Installation Agreements from order_form_contracts.
        }
      }

      // Guard against stale customer links on lead/opportunity.
      // If the linked customer name conflicts with lead/proposal homeowner name, rebuild customer linkage.
      const expectedCustomerName = leadData?.homeowner_name || proposalSnapshot.customer_name
      if (customerId && expectedCustomerName) {
        const { data: linkedCustomer } = await adminClient
          .from('customers')
          .select('id, name')
          .eq('id', customerId)
          .eq('org_id', profile.org_id)
          .maybeSingle()

        const existingName = normalizeText(linkedCustomer?.name)
        const expectedName = normalizeText(expectedCustomerName)
        if (existingName && expectedName && existingName !== expectedName) {
          console.warn('Resetting stale customer link due to name mismatch:', {
            opportunity_id: proposalSnapshot.opportunity_id,
            customer_id: customerId,
            existing_name: linkedCustomer?.name,
            expected_name: expectedCustomerName,
          })
          customerId = null
        }
      }

      // Customer records are created when a contract is signed — not when a proposal is accepted.
      // customerId above is only from opportunity/lead if already linked (e.g. after signing).

      // Create the project
      // Valid statuses: 'open', 'in_progress', 'on_hold', 'complete', 'collected'
      const pin = opportunityData ? await soldDealPin(opportunityData, leadData) : null
      const projectPayload: any = {
        org_id: profile.org_id,
        owner_user_id: opportunityData?.owner_user_id || proposalSnapshot.created_by || user.id, // the deal's closer; the writer only when it has none
        status: 'open',
        project_type: opportunityData?.project_type || 'roofing',
        address_text: proposalSnapshot.customer_address || opportunityData?.address_text,
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        roof_squares: opportunityData?.roof_squares,
        sold_roof_squares: soldRoofSquares,
        notes: `Created from accepted proposal. Total: $${proposalSnapshot.total?.toLocaleString() || 0}`,
        lead_id: leadId,
        customer_id: customerId,
      }

      const { data: newProject, error: projectError } = await adminClient
        .from('projects')
        .insert(projectPayload)
        .select()
        .single()

      if (projectError) {
        console.error('Failed to create project:', projectError)
      } else {
        projectId = newProject.id
        console.log('Project created:', projectId)

        // Link proposal to project
        await adminClient
          .from('proposals')
          .update({ project_id: projectId })
          .eq('id', params.id)

        // Create activity log
        await adminClient
          .from('activities')
          .insert({
            org_id: profile.org_id,
            user_id: user.id,
            project_id: projectId,
            type: 'status_change',
            body: `Project created from accepted proposal "${proposal.title || proposal.proposal_number}"`,
          })
      }

    }

    return NextResponse.json({
      proposal: stripFinancingSensitiveFields(
        proposal as Record<string, unknown>,
        profile.role
      ),
      project_id: projectId,
    })
  } catch (error) {
    console.error('Proposal update API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to update proposal' 
    }, { status: 500 })
  }
}

// DELETE - Delete a proposal
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { accessToken } = getAuthClient(request)
    
    if (!accessToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    
    const activeSession = await getActiveSessionUser(accessToken)
    if (activeSession.unavailable) return companyLookupUnavailableResponse()
    const { data: { user }, error: userError } = activeSession
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const adminClient = createServiceClient()

    // Get user profile for org_id and role
    const { data: profile } = await adminClient
      .from('users')
      .select(`id, org_id, role, custom_role_id, is_super_admin${await limitCol()}` as '*')
      .eq('id', user.id)
      .single()

    if (!profile?.org_id) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 })
    }

    if (await resolveSalesDocAccessBarred(adminClient, user.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (await proposalHiddenFrom(adminClient, profile, params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // Check if proposal exists and belongs to this org
    const { data: proposal, error: fetchError } = await adminClient
      .from('proposals')
      .select('id, status, created_by')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .single()

    if (fetchError || !proposal) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }

    if (proposal.status === 'accepted' || proposal.status === 'declined') {
      return NextResponse.json(
        { error: 'Cannot delete proposals that have been accepted or declined.' },
        { status: 400 }
      )
    }

    const isPrivileged = PROPOSAL_DELETE_PRIVILEGED_ROLES.includes(profile.role)
    const isOwner = proposal.created_by === user.id

    if (!isOwner && !isPrivileged) {
      return NextResponse.json({ error: 'You can only delete your own proposals' }, { status: 403 })
    }

    // Delete line items first (should cascade, but being explicit)
    await adminClient
      .from('proposal_line_items')
      .delete()
      .eq('proposal_id', params.id)

    // Delete the proposal
    const { error: deleteError } = await adminClient
      .from('proposals')
      .delete()
      .eq('id', params.id)
      .eq('org_id', profile.org_id)

    if (deleteError) {
      console.error('Proposal delete error:', deleteError)
      return NextResponse.json({ error: 'Failed to delete proposal' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Proposal delete API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to delete proposal' 
    }, { status: 500 })
  }
}

function omitSettings<T extends { settings?: unknown }>(row: T): Omit<T, 'settings'> {
  const { settings: _settings, ...rest } = row
  return rest
}
