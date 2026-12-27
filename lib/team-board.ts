/**
 * What the Team page shows live on each staff card: status (and hours) exactly as lib/team-presence.ts allows this viewer, and
 * what is next today by the profile panel's own rule (lib/team-access.ts: job names and addresses only with `places`, or your own).
 * ONE loader for the page and its once-a-minute refresh (GET /api/team/status). Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { seesDirectory } from '@/lib/directory-db'
import { orgDb } from '@/lib/supabase/org-db'
import { teamAccessOf } from '@/lib/team-access'
import { cardStatuses, loadTeamPresence } from '@/lib/team-presence'
import { loadTodayRows, nextUp, scheduleOf } from '@/lib/team-schedule'
import type { TeamStatus } from '@/lib/team-status'
import { resolveThreadViewer, type ViewerProfile } from '@/lib/threads/viewer'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'
import { orgTimeZone } from '@/lib/timezone'

/** Keyed by staff card id (`staff:<user id>`). */
export type TeamBoard = { statuses: Record<string, { status: TeamStatus; hours: string | null }>; next: Record<string, string> }

type Profile = ViewerProfile & { org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }

/** null = this sign-in gets no Team page (a subcontractor's own login). A part that cannot be read is left out. */
export async function loadTeamBoard(admin: SupabaseClient, profile: Profile, authUserId: string, opts: { viewer?: ThreadViewer; now?: Date } = {}): Promise<TeamBoard | null> {
  if (!seesDirectory(profile)) return null
  const now = opts.now ?? new Date()
  const viewer = opts.viewer ?? (await resolveThreadViewer(admin, profile))
  const access = teamAccessOf({ viewer, role: profile.role, field: viewer.fieldRoleLike === true || isFieldRole(viewer), limited: categoryScopeOf(profile).limited })
  const presence = await loadTeamPresence(admin, profile, authUserId, { places: access.places, clockAlerts: access.clockAlerts, now }).catch((e) => {
    console.error('team: status failed', e)
    return null
  })
  const next: Record<string, string> = {}
  try {
    const db = orgDb(admin, profile.org_id)
    const [org, users, members] = await Promise.all([
      admin.from('orgs').select('timezone').eq('id', profile.org_id).maybeSingle(),
      db.from('users').select('id').eq('active', true).limit(1000),
      db.from('crew_members').select('sub_id, user_id').limit(2000),
    ])
    const zone = orgTimeZone((org.data as { timezone?: string | null } | null)?.timezone)
    const userIds = ((users.data ?? []) as Array<{ id: string }>).map((u) => u.id)
    const crewsOf = new Map<string, string[]>()
    for (const m of (members.data ?? []) as Array<{ sub_id: string; user_id: string | null }>) if (m.user_id) crewsOf.set(m.user_id, [...(crewsOf.get(m.user_id) ?? []), String(m.sub_id)])
    const rows = await loadTodayRows(admin, profile.org_id, zone, now, { userIds, crewIds: Array.from(new Set(Array.from(crewsOf.values()).flat())) })
    for (const id of userIds) {
      const items = scheduleOf(rows, { userId: id, crewIds: crewsOf.get(id) ?? [] }, { showPlace: id === profile.id || access.places, linkJobs: false })
      const line = nextUp(items, now, zone, presence?.byUser.get(id)?.tier === 'on_job')
      if (line) next[`staff:${id}`] = line
    }
  } catch (e) {
    console.error('team: what is next failed', e)
  }
  return { statuses: cardStatuses(presence), next }
}
