import { LEADS_PERMISSIONS } from '@/lib/nav-config'

/** The two views of the Pipeline page and who gets each: the SAME rules the menu uses for Leads and Opportunities (one answer). */
export type PipelineTabs = { leads: boolean; deals: boolean }

type Effective = { fullAccess: boolean; permissionNames: string[] | Set<string> }
const hasAny = (e: Effective, names: readonly string[]) =>
  e.fullAccess || names.some((n) => (e.permissionNames instanceof Set ? e.permissionNames.has(n) : e.permissionNames.includes(n)))

export function pipelineTabs(e: Effective, role: string): PipelineTabs {
  return {
    leads: hasAny(e, LEADS_PERMISSIONS),
    deals: hasAny(e, ['opportunities:view', 'opportunities:edit']) && role !== 'setter' && role !== 'canvasser',
  }
}
