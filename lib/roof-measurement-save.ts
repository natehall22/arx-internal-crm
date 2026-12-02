import type { SupabaseClient } from '@supabase/supabase-js'
import { isConfirmedPitchSource } from '@/lib/roof-measure-solar-pitch'

/**
 * THE roof_measurements writer (moved out of POST /api/measurements unchanged, 2026-12-02): the roof measure Save button
 * and "Generate estimate" (which saves the drawing before it makes the draft quote) both call it. The caller does the
 * auth, the roofMeasure switch, the sales-doc bar and the deal check (company + category) first.
 */
export type SaveRoofMeasurementResult =
  | { ok: true; measurement: Record<string, any> }
  | { ok: false; status: number; error: string }

export async function saveRoofMeasurement(
  adminClient: SupabaseClient,
  caller: { userId: string; orgId: string },
  input: { measurements: any; opportunityId: string | null }
): Promise<SaveRoofMeasurementResult> {
  const { userId, orgId } = caller
  const { measurements, opportunityId } = input
  const facetRows = measurements?.facets
  if (Array.isArray(facetRows) && facetRows.length > 0) {
    const hasUnresolvedPitch = facetRows.some(
      (f: { pitch?: string }) =>
        !f?.pitch || String(f.pitch).trim() === '' || f.pitch === 'Unset'
    )
    if (hasUnresolvedPitch) {
      return { ok: false, status: 400, error: 'All roof sections must have a confirmed pitch before saving.' } // roofing-ok: every caller is behind the roofMeasure switch
    }

    const hasUnconfirmedPitch = facetRows.some(
      (f: { pitch_source?: string }) => !isConfirmedPitchSource(f.pitch_source as 'manual' | 'unknown' | 'solar_auto' | undefined)
    )
    if (hasUnconfirmedPitch) {
      return { ok: false, status: 400, error: 'Every roof section must have a confirmed slope before saving (choose pitch or accept Solar suggestion).' } // roofing-ok: every caller is behind the roofMeasure switch
    }

    const hasUnreviewedGeometry = facetRows.some((f: { geometry_reviewed?: boolean }) => f.geometry_reviewed !== true)
    if (hasUnreviewedGeometry) {
      return { ok: false, status: 400, error: 'Every roof outline must be reviewed before saving.' } // roofing-ok: every caller is behind the roofMeasure switch
    }

    const hasUnsupportedGeometry = facetRows.some((f: { geometry_source?: string }) =>
      f.geometry_source === 'solar_bbox' || f.geometry_source === 'solar_mask_whole'
    )
    if (hasUnsupportedGeometry) {
      return { ok: false, status: 400, error: 'Solar box or whole-mask geometry is not quote-ready. Correct or redraw roof faces before saving.' } // roofing-ok: every caller is behind the roofMeasure switch
    }
  }

  const quoteReady = measurements?.quote_ready === true && !measurements?.overlap_override

  // Save main measurement
  const { data: measurement, error: measurementError } = await adminClient
    .from('roof_measurements')
    .insert({
      org_id: orgId,
      opportunity_id: opportunityId || null,
      created_by: userId,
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
    return { ok: false, status: 400, error: `Failed to save measurement: ${measurementError.message}` }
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

  return { ok: true, measurement }
}
