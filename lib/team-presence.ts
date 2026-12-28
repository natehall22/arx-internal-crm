/**
 * Online / last seen / on a job, as ONE person may see it on the Team page (lib/team-status-server.ts does the reading). The company
 * setting "team status" off = nobody sees it. Without `places` the job or lot is left out; without `clockAlerts` a long-running clock
 * reads "Clocked in" (no hours). Hours follow the Time screen's rule (`canSeeTeamHours`). Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { isOrgFeatureOn } from '@/lib/org-features-server'
import type { TeamStatus } from '@/lib/team-status'
import { canSeeTeamHours, loadTeamStatus, type TeamPerson } from '@/lib/team-status-server'
import { readTodaySettings } from '@/lib/today-cards'

export type TeamPresence = { people: TeamPerson[]; byUser: Map<string, TeamStatus>; /** A signal could not be read. */ incomplete?: boolean }

export async function loadTeamPresence(
  admin: SupabaseClient,
  profile: { id: string; org_id: string; role: string },
  authUserId: string,
  opts: { places: boolean; clockAlerts: boolean; now?: Date }
): Promise<TeamPresence | null> {
  const { data, error } = await admin.from('orgs').select('settings').eq('id', profile.org_id).maybeSingle()
  // A failed read is an error, never "status is off".
  if (error) throw new Error(`team status: settings not read: ${error.message}`)
  if (!readTodaySettings((data as { settings?: unknown } | null)?.settings).teamStatus) return null
  const timeOn = await isOrgFeatureOn(profile.org_id, 'timeTracking').catch(() => false)
  const withHours = await canSeeTeamHours(admin, { ...profile, id: authUserId }, timeOn)
  const team = await loadTeamStatus(admin, profile.org_id, opts.now ?? new Date(), { hideWhere: !opts.places, withHours, timeClock: timeOn })
  const people = opts.clockAlerts
    ? team.people
    : team.people.map((p) => (p.status.alert ? { ...p, status: { ...p.status, text: 'Clocked in', tone: 'green' as const, alert: false } } : p))
  return { people, byUser: new Map(people.map((p) => [p.userId, p.status])), ...(team.incomplete ? { incomplete: true } : {}) }
}

/**
 * The list's status and hours per staff card id, from the same load the profile panel and its crew list read (`byUser` /
 * `people`), so one person reads the same in all three places.
 */
export function cardStatuses(presence: TeamPresence | null): Record<string, { status: TeamStatus; hours: string | null }> {
  return Object.fromEntries((presence?.people ?? []).map((p) => [`staff:${p.userId}`, { status: p.status, hours: p.hours }]))
}
