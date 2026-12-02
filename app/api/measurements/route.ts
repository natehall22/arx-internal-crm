import { categoryScopeOf, dealHiddenFrom, filterProposalsToScope } from '@/lib/category-scope'
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { firstForeignRef } from '@/lib/supabase/org-db'
import { requireAuthApi } from '@/lib/auth'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { isConfirmedPitchSource } from '@/lib/roof-measure-solar-pitch'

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
        .select('address_text, lat, lng')
        .eq('id', opportunityId)
        .eq('org_id', profile.org_id)
        .single()

      return NextResponse.json({ opportunity })
    }

    // List all measurements
    if (listAll) {
      const { data: measurements } = await adminClient
        .from('roof_measurements')
        .select('*, opportunities(id, status)')
        .eq('org_id', profile.org_id)
        .order('created_at', { ascending: false })

      // A person limited to some work categories sees only the measurements of deals inside them.
      const visible = await filterProposalsToScope(adminClient, profile.org_id, categoryScopeOf(profile), (measurements || []) as Array<{ opportunity_id?: string | null }>)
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

    const facetRows = measurements?.facets
    if (Array.isArray(facetRows) && facetRows.length > 0) {
      const hasUnresolvedPitch = facetRows.some(
        (f: { pitch?: string }) =>
          !f?.pitch || String(f.pitch).trim() === '' || f.pitch === 'Unset'
      )
      if (hasUnresolvedPitch) {
        return NextResponse.json(
          { error: 'All roof sections must have a confirmed pitch before saving.' },
          { status: 400 }
        )
      }

      const hasUnconfirmedPitch = facetRows.some(
        (f: { pitch_source?: string }) => !isConfirmedPitchSource(f.pitch_source as 'manual' | 'unknown' | 'solar_auto' | undefined)
      )
      if (hasUnconfirmedPitch) {
        return NextResponse.json(
          { error: 'Every roof section must have a confirmed slope before saving (choose pitch or accept Solar suggestion).' },
          { status: 400 }
        )
      }

      const hasUnreviewedGeometry = facetRows.some((f: { geometry_reviewed?: boolean }) => f.geometry_reviewed !== true)
      if (hasUnreviewedGeometry) {
        return NextResponse.json(
          { error: 'Every roof outline must be reviewed before saving.' },
          { status: 400 }
        )
      }

      const hasUnsupportedGeometry = facetRows.some((f: { geometry_source?: string }) =>
        f.geometry_source === 'solar_bbox' || f.geometry_source === 'solar_mask_whole'
      )
      if (hasUnsupportedGeometry) {
        return NextResponse.json(
          { error: 'Solar box or whole-mask geometry is not quote-ready. Correct or redraw roof faces before saving.' },
          { status: 400 }
        )
      }
    }

    const quoteReady = measurements?.quote_ready === true && !measurements?.overlap_override

    // Save main measurement
    const { data: measurement, error: measurementError } = await adminClient
      .from('roof_measurements')
      .insert({
        org_id: profile.org_id,
        opportunity_id: opportunityId || null,
        created_by: authContext.authUser.id,
        address_text: measurements.address,
        lat: measurements.lat,
        lng: measurements.lng,
        source: 'in_house',
        status: quoteReady ? 'completed' : 'needs_review',
        total_area_sqft: measurements.total_area_sqft,
        total_squares: measurements.total_squares,
        ridges_lf: measurements.ridges_lf,
        hips_lf: measurements.hips_lf,
        valleys_lf: measurements.valleys_lf,
        eaves_lf: measurements.eaves_lf,
        rakes_lf: measurements.rakes_lf,
        drip_edge_lf: measurements.drip_edge_lf ?? null,
        step_flashing_lf: measurements.step_flashing_lf ?? null,
        penetration_count: measurements.penetration_count ?? null,
        chimney_count: measurements.chimney_count ?? null,
        skylight_count: measurements.skylight_count ?? null,
        predominant_pitch: measurements.predominant_pitch,
        facet_count: measurements.facets?.length || 0,
        suggested_waste_percent: measurements.suggested_waste,
        raw_data: measurements,
      })
      .select()
      .single()

    if (measurementError) {
      console.error('Measurement save error:', measurementError)
      return NextResponse.json({ error: `Failed to save measurement: ${measurementError.message}` }, { status: 400 })
    }

    // Save facets
    // A main face with a dormer stores its drawn (gross) ring in polygon_coords and the NET area after the dormer cut in
    // area_sqft. Safe: nothing reads roof_facets rows (app, lib, scripts, SQL views all grepped 2026-12) and a reopened
    // measurement is rebuilt from raw_data, which carries the cut_regions holes.
    if (measurement && measurements.facets && measurements.facets.length > 0) {
      const facetInserts = measurements.facets.map((f: any, idx: number) => ({
        measurement_id: measurement.id,
        facet_number: idx + 1,
        area_sqft: f.area_sqft,
        pitch: f.pitch,
        pitch_degrees: f.pitch_degrees,
        orientation: f.orientation,
        polygon_coords: f.points,
      }))

      const { error: facetsError } = await adminClient
        .from('roof_facets')
        .insert(facetInserts)

      if (facetsError) {
        console.error('Facets save error:', facetsError)
        // Don't fail the whole request, measurement is already saved
      }
    }

    return NextResponse.json({ measurement })
  } catch (error) {
    console.error('Measurements API error:', error)
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Failed to save measurement' 
    }, { status: 500 })
  }
}
