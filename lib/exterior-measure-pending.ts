import type { createServiceClient } from '@/lib/supabase/service'
import { ExteriorMeasureConflictError, type MeasureContext } from '@/lib/exterior-measure-api'
import { SCAN_VALUE_KEYS } from '@/lib/lidar-measure-ingest'

/**
 * "New scan available" decision for one wall: a person accepts the held scan (its numbers replace the wall) or dismisses it.
 * The scan the person saw is named by `receivedAt`; if a newer scan replaced it meanwhile nothing is applied.
 */
export async function resolvePendingScan(args: {
  supabase: ReturnType<typeof createServiceClient>
  context: MeasureContext
  userId: string
  elevationId: string
  action: 'accept' | 'dismiss'
  receivedAt: string | null
}) {
  const { supabase, context, userId, elevationId, action, receivedAt } = args
  const now = new Date().toISOString()

  const { data: report, error: reportLookupError } = await supabase
    .from('job_measure_reports')
    .select('id')
    .eq('org_id', context.orgId)
    .eq('opportunity_id', context.opportunityId)
    .maybeSingle()
  if (reportLookupError) throw reportLookupError
  if (!report) throw new Error('Wall not found')

  const { data: row, error } = await supabase
    .from('job_measure_elevations')
    .select('id, report_id, pending_scan')
    .eq('id', elevationId)
    .eq('org_id', context.orgId)
    .eq('report_id', report.id)
    .maybeSingle()
  if (error) throw error
  if (!row) throw new Error('Wall not found')

  const pending = row.pending_scan as {
    received_at?: string
    values?: Record<string, number>
    openings?: Array<Record<string, unknown>>
  } | null
  if (!pending || (receivedAt && pending.received_at !== receivedAt)) throw new ExteriorMeasureConflictError('That scan is no longer waiting. Reload to see the latest.')

  const patch: Record<string, unknown> = { pending_scan: null, updated_at: now }
  if (action === 'accept') {
    for (const key of SCAN_VALUE_KEYS) {
      const v = pending.values?.[key]
      if (typeof v === 'number' && Number.isFinite(v)) patch[key] = v
    }
    patch.lidar_ingested_at = now
  }

  // Compare-and-set on the pending scan the person decided about (a second tap or a newer scan matches nothing).
  const { data: changed, error: updateError } = await supabase
    .from('job_measure_elevations')
    .update(patch)
    .eq('id', elevationId)
    .eq('org_id', context.orgId)
    .eq('report_id', row.report_id)
    .not('pending_scan', 'is', null)
    .select('id')
  if (updateError) throw updateError
  if (!changed || changed.length === 0) throw new ExteriorMeasureConflictError('That scan is no longer waiting. Reload to see the latest.')

  if (action === 'accept' && Array.isArray(pending.openings) && pending.openings.length > 0) {
    const { data: old, error: oldError } = await supabase
      .from('job_measure_openings')
      .select('id')
      .eq('org_id', context.orgId)
      .eq('elevation_id', elevationId)
    if (oldError) throw oldError
    const { error: insertError } = await supabase.from('job_measure_openings').insert(
      pending.openings.map((o) => ({
        id: crypto.randomUUID(),
        org_id: context.orgId,
        report_id: row.report_id,
        elevation_id: elevationId,
        opportunity_id: context.opportunityId,
        job_id: context.jobId,
        ...o,
      }))
    )
    if (insertError) throw insertError
    const oldIds = (old || []).map((o: { id: string }) => o.id)
    if (oldIds.length > 0) {
      const { error: deleteError } = await supabase.from('job_measure_openings').delete().eq('org_id', context.orgId).in('id', oldIds)
      if (deleteError) throw deleteError
    }
  }

  const { error: reportError } = await supabase
    .from('job_measure_reports')
    .update({ updated_by: userId, updated_at: now })
    .eq('id', row.report_id)
    .eq('org_id', context.orgId)
  if (reportError) throw reportError
  return { elevationId, action }
}
