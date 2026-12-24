import GutterSummary from '@/components/area-measure/GutterSummary'
import { loadAreaMeasurements, loadDealGutter, resolveAreaMeasureTarget } from '@/lib/area-measure-db'
import { gutterFromRow } from '@/lib/gutter-measure'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'

type Profile = Parameters<typeof resolveThreadViewer>[1]

/**
 * The gutter line and button on a deal or a lead page. Renders nothing unless the company turned Measure gutters on and the
 * person may open the record, so every other page is exactly what it was.
 */
export default async function RecordGutters({ profile, opportunityId, leadId, className }: { profile: Profile & { org_id: string }; opportunityId?: string; leadId?: string; className?: string }) {
  if (!(await isOrgFeatureOn(profile.org_id, 'gutterMeasure'))) return null
  const admin = createServiceClient()
  const viewer = await resolveThreadViewer(admin, profile)
  const t = await resolveAreaMeasureTarget(admin, viewer, { opportunityId, leadId })
  if (!t.ok) return null
  // A failed read hides the line, never the page.
  const latest = await (opportunityId
    ? loadDealGutter(admin, viewer.orgId, opportunityId, t.target.leadId)
    : loadAreaMeasurements(admin, viewer.orgId, { leadId }, 1, 'gutter').then((r) => (r.rows[0] ? gutterFromRow(r.rows[0]) : null))
  ).catch(() => null)
  const href = `/tools/gutter-measure?${opportunityId ? `opportunity_id=${opportunityId}` : `lead_id=${leadId}`}`
  return (
    <div className={className}>
      <GutterSummary latest={latest} href={href} canMeasure={t.target.canWrite} />
    </div>
  )
}
