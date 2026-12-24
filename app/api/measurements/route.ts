import { chunks } from '@/lib/id-chunks'
import { categoryScopeOf, dealHiddenFrom, filterProposalsToScope } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { dealOwnPin } from '@/lib/deal-own-pin'
import { saveRoofMeasurement } from '@/lib/roof-measurement-save'

export const dynamic = 'force-dynamic'

// GET - Get measurements list or opportunity address
export async function GET(request: NextRequest) {
  try {
    let authContext
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const roofMeasureOff = await orgFeatureOffResponse(authContext.profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff

    const adminClient = createServiceClient()
    const profile = authContext.profile

    if (await resolveSalesDocAccessBarred(adminClient, authContext.authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const searchParams = request.nextUrl.searchParams
    const opportunityId = searchParams.get('opportunity_id')
    const listAll = searchParams.get('list') === 'true'

    // If opportunity_id provided, get the address for that opportunity
    if (opportunityId) {
      if (await dealHiddenFrom(adminClient, profile, opportunityId)) return NextResponse.json({ opportunity: null })
      const { data: opportunity } = await adminClient
        .from('opportunities')
        .select('address_text, lat, lng, lead_id')
        .eq('id', opportunityId)
        .eq('org_id', profile.org_id)
        .single()
      if (!opportunity) return NextResponse.json({ opportunity: null })

      // The deal's own house only: a pin copied from a lead at another address is not sent, and the page looks the address up.
      // No pin = no lat / lng keys at all: the page reads a null as 0, which is a stored location in the ocean.
      const { lead_id: leadId, address_text } = opportunity
      const { data: lead, error: leadError } = leadId
        ? await adminClient.from('leads').select('address_text, lat, lng').eq('id', leadId).eq('org_id', profile.org_id).maybeSingle()
        : { data: null, error: null }
      if (leadError) console.error('Measurements: the deal\'s lead could not be read, sending the address only', leadError.message)
      const pin = leadError && address_text ? null : dealOwnPin(opportunity, lead)
      return NextResponse.json({ opportunity: { address_text, ...(pin ?? {}) } })
    }

    // List all measurements
    if (listAll) {
      const { data: rows, error: listError } = await adminClient
        .from('roof_measurements')
        .select('*')
        .eq('org_id', profile.org_id)
        .order('created_at', { ascending: false })
      if (listError) throw new Error(`measurements: ${listError.message}`)

      // No foreign key joins a measurement to its deal, so the deal's status is a second read.
      const dealIds = Array.from(new Set((rows || []).map((m) => m.opportunity_id as string | null).filter((id): id is string => !!id)))
      const deals = new Map<string, { id: string; status: string | null }>()
      for (const part of chunks(dealIds)) {
        const { data, error: dealError } = await adminClient.from('opportunities').select('id, status').in('id', part).eq('org_id', profile.org_id)
        if (dealError) throw new Error(`measurement deals: ${dealError.message}`)
        for (const d of data || []) deals.set(d.id, d)
      }
      const measurements = (rows || []).map((m) => ({ ...m, opportunities: deals.get(m.opportunity_id) ?? null }))

      // A person limited to some work categories sees only the measurements of deals inside them.
      const visible = await filterProposalsToScope(adminClient, profile.org_id, categoryScopeOf(profile), measurements as Array<{ opportunity_id?: string | null }>)
      return NextResponse.json({ measurements: visible })
    }

    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  } catch (error) {
    console.error('Measurements API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to fetch measurements' 
    }, { status: 500 })
  }
}

// POST - Save a new measurement
export async function POST(request: NextRequest) {
  try {
    let authContext
    try {
      authContext = await requireAuthApi()
    } catch {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const roofMeasureOff = await orgFeatureOffResponse(authContext.profile.org_id, 'roofMeasure')
    if (roofMeasureOff) return roofMeasureOff

    const adminClient = createServiceClient()
    const profile = authContext.profile

    if (await resolveSalesDocAccessBarred(adminClient, authContext.authUser.id, profile)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const { measurements, opportunityId } = body
    // A siding scan belongs to a customer's job: this table is for ROOF measurements, so an unattached siding scan
    // would sit among them looking like a roof. (Only the phone sends scan_type; the web roof tool never does.)
    if (measurements?.scan_type === 'siding' && !opportunityId) {
      return NextResponse.json(
        // roofing-ok: the measure tool is gated by the roofMeasure switch; siding scans are exterior work
        { error: 'A siding scan must be saved to a customer. Open the customer\'s opportunity and start the siding scan from there.' },
        { status: 400 }
      )
    }
    if (opportunityId && (await dealHiddenFrom(adminClient, profile, opportunityId))) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }
    if (await firstForeignRef(adminClient, profile.org_id, { opportunityId: ['opportunities', opportunityId] })) {
      return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 })
    }

    const saved = await saveRoofMeasurement(adminClient, { userId: authContext.authUser.id, orgId: profile.org_id }, { measurements, opportunityId: opportunityId || null })
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status })
    const measurement = saved.measurement

    return NextResponse.json({ measurement })
  } catch (error) {
    console.error('Measurements API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to save measurement' 
    }, { status: 500 })
  }
}
