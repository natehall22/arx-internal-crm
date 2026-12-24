import { loadOrgProfile, t } from '@/lib/org-profile'
import { insertCustomerDealWithLead } from '@/lib/new-deal'
import { categoryScopeOf, customerInScope } from '@/lib/category-scope'
import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { requireAuthApi } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { dealOwnPin, findDealPin, SALE_PIN_TIMEOUT_MS } from '@/lib/deal-own-pin'
import { canEditCustomerRecordsFromPermissionNames, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { loadProperty } from '@/lib/properties-db'

export const dynamic = 'force-dynamic'

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const { profile } = await requireAuthApi()
    const supabase = createServiceClient()
    if (!(await customerInScope(supabase, profile.org_id, categoryScopeOf(profile), params.id))) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    const customerPermissions = await resolveEffectivePermissionNames(supabase, profile.id, profile)
    if (!canEditCustomerRecordsFromPermissionNames(customerPermissions)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { data: customer, error: customerError } = await supabase
      .from('customers')
      .select('id, name, email, phone, address_text, category')
      .eq('id', params.id)
      .eq('org_id', profile.org_id)
      .maybeSingle()

    if (customerError) {
      console.error('Add-on opportunity customer lookup failed:', customerError)
      return NextResponse.json({ error: 'Failed to load customer' }, { status: 500 })
    }

    if (!customer) {
      return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    }

    if (isRepLikeCustomerRecordRole(profile.role)) {
      const [{ data: ownedProjects }, { data: ownedOpportunities }] = await Promise.all([
        supabase
          .from('projects')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('customer_id', customer.id)
          .eq('owner_user_id', profile.id)
          .limit(1),
        supabase
          .from('opportunities')
          .select('id')
          .eq('org_id', profile.org_id)
          .eq('customer_id', customer.id)
          .eq('owner_user_id', profile.id)
          .limit(1),
      ])

      if ((ownedProjects || []).length === 0 && (ownedOpportunities || []).length === 0) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    // Optional property picked in the Customer File (lib/properties.ts). It must be one of THIS customer's active
    // properties; the deal then uses its address. Without one, the address comes from the customer's latest deal as before
    // (and the database fills property_id from that address — migration 202611110010).
    const body = (await request.json().catch(() => null)) as { propertyId?: unknown } | null
    let pickedProperty: Awaited<ReturnType<typeof loadProperty>> = null
    if (body?.propertyId != null) {
      pickedProperty = typeof body.propertyId === 'string' ? await loadProperty(supabase, profile.org_id, body.propertyId, false) : null
      if (!pickedProperty || pickedProperty.customer_id !== customer.id || !pickedProperty.active) {
        return NextResponse.json({ error: 'Pick one of this customer’s properties' }, { status: 400 })
      }
    }

    const [{ data: priorOpportunities }, { data: priorProjects }] = await Promise.all([
      supabase
        .from('opportunities')
        .select('lead_id, address_text, lat, lng, updated_at')
        .eq('org_id', profile.org_id)
        .eq('customer_id', customer.id)
        .order('updated_at', { ascending: false })
        .limit(5),
      supabase
        .from('projects')
        .select('lead_id, address_text, lat, lng, updated_at')
        .eq('org_id', profile.org_id)
        .eq('customer_id', customer.id)
        .order('updated_at', { ascending: false })
        .limit(5),
    ])

    const candidateLocations = [...(priorOpportunities || []), ...(priorProjects || [])].sort((a, b) => {
      const aTime = a.updated_at ? new Date(a.updated_at).getTime() : 0
      const bTime = b.updated_at ? new Date(b.updated_at).getTime() : 0
      return bTime - aTime
    })
    // dealOwnPin with no lead = "has a usable pin" (null, '' and 0,0 are none).
    const hasCoords = (row: { lat?: number | string | null; lng?: number | string | null }) => dealOwnPin(row, null) !== null

    const sourceLocation = pickedProperty
      ? { address_text: pickedProperty.address_text, lat: pickedProperty.lat, lng: pickedProperty.lng }
      : candidateLocations.find(hasCoords) ||
        candidateLocations.find((row) => row.address_text) ||
        null
    const opportunityAddress = sourceLocation?.address_text || customer.address_text || null
    // A pin that is really one of this customer's leads' for another house is not copied: the address is looked up instead.
    const leadIds = candidateLocations.map((row) => row.lead_id).filter(Boolean)
    const leadColumns = 'address_text, lat, lng'
    const [{ data: rowLeads }, { data: ownLeads }] = await Promise.all([
      supabase.from('leads').select(leadColumns).eq('org_id', profile.org_id).in('id', leadIds),
      supabase.from('leads').select(leadColumns).eq('org_id', profile.org_id).eq('customer_id', customer.id),
    ])
    const lender = [...(rowLeads || []), ...(ownLeads || [])].find((lead) => !dealOwnPin(sourceLocation || {}, lead))
    const pin =
      (sourceLocation ? dealOwnPin(sourceLocation, lender) : null) ??
      (await findDealPin(opportunityAddress, null, SALE_PIN_TIMEOUT_MS).catch(() => null))

    const now = new Date().toISOString()
    const { data: opportunity, error: insertError } = await insertCustomerDealWithLead(supabase, profile.org_id, profile.id, customer, {
        org_id: profile.org_id,
        customer_id: customer.id,
        owner_user_id: profile.id,
        status: 'open',
        address_text: opportunityAddress,
        lat: pin?.lat ?? null,
        lng: pin?.lng ?? null,
        ...(pickedProperty ? { property_id: pickedProperty.id } : {}),
        notes: `Add-on opportunity created from customer file on ${new Date(now).toLocaleDateString()}. Use this for new post-completion scope with a separate proposal and ${t(await loadOrgProfile(supabase, profile.org_id), 'agreement')}.`,
      }, 'id')

    if (insertError || !opportunity?.id) {
      console.error('Add-on opportunity insert failed:', insertError)
      return NextResponse.json(
        { error: insertError?.message || 'Could not create the deal.' },
        { status: 500 }
      )
    }

    await supabase.from('activities').insert({
      org_id: profile.org_id,
      customer_id: customer.id,
      opportunity_id: opportunity.id,
      user_id: profile.id,
      type: 'status_change',
      body: 'Add-on opportunity created for new post-completion scope.',
    })

    revalidatePath(`/customers/${customer.id}`)
    revalidatePath(`/customers/${customer.id}?tab=opportunities`)
    revalidatePath('/opportunities')

    return NextResponse.json({
      success: true,
      opportunity_id: opportunity.id,
      // The deal's address, so "Quote a package" can open the quote builder for it (quoteBuilderHref).
      address_text: opportunityAddress,
    })
  } catch (error) {
    console.error('POST /api/customers/[id]/add-on-opportunity', error)
    const message = error instanceof Error ? error.message : 'Internal server error'
    const status = message === 'Unauthorized' || message === 'Account disabled' ? 401 : 500
    return NextResponse.json({ error: message }, { status })
  }
}
