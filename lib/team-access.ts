/**
 * Who sees what on the Team page and its profile panel. Pure. The field-role deny runs before any grant: nothing below can give a
 * setter, canvasser, inside sales or field tech anyone's numbers, deals or job places. Each grant reuses an existing rule.
 */
import { isDashboardPersonalKpiOrgWide } from '@/lib/dashboard-personal-kpi-scope'
import { seesCompanyJobBoard, seesCompanyRecords, type ThreadViewer } from '@/lib/threads/visibility'

export type TeamAccess = {
  /** Another person's job / appointment addresses and names ("On job · Job 26-0040"). */
  places: boolean
  /** A rep's doors / sits / sales this week (the dashboard's company-wide roles). */
  numbers: boolean
  /** Open deals and recent activity (company-wide record viewers). */
  records: boolean
  /** A crew's jobs today and completion photos (company job board). */
  crewWork: boolean
  /** "Clocked in 11h — forgot to clock out?" (anyone who gets one of the above). */
  clockAlerts: boolean
}

const NOTHING: TeamAccess = { places: false, numbers: false, records: false, crewWork: false, clockAlerts: false }

/** `limited` = the viewer is limited to some work categories: nothing here is split by category, so no places, records or work. */
export function teamAccessOf(a: { viewer: ThreadViewer; role: string; field: boolean; limited: boolean }): TeamAccess {
  if (a.field) return NOTHING
  const company = seesCompanyRecords(a.viewer)
  const numbers = !a.limited && (company || isDashboardPersonalKpiOrgWide(a.role))
  const records = !a.limited && company
  const crewWork = !a.limited && seesCompanyJobBoard(a.viewer)
  return { places: records || crewWork, numbers, records, crewWork, clockAlerts: numbers || records || crewWork }
}
