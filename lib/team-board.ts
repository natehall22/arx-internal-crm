/**
 * What the Team page shows live on each staff card: status (and hours) exactly as lib/team-presence.ts allows this viewer, and
 * what is next today by the profile panel's own rule (lib/team-access.ts: job names and addresses only with `places`, or your own).
 * ONE loader for the page and its once-a-minute refresh (GET /api/team/status). Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf } from '@/lib/category-scope'
import { hasStaffCard, seesDirectory } from '@/lib/directory-db'
import { orgDb } from '@/lib/supabase/org-db'
import { teamAccessOf } from '@/lib/team-access'
import { cardStatuses, loadTeamPresence } from '@/lib/team-presence'
import { loadTodayRows, nextItem, nextUp, scheduleOf } from '@/lib/team-schedule'
import type { TeamStatus } from '@/lib/team-status'
import { resolveThreadViewer, type ViewerProfile } from '@/lib/threads/viewer'
import { isFieldRole, type ThreadViewer } from '@/lib/threads/visibility'
import { orgTimeZone } from '@/lib/timezone'

/** Keyed by staff card id (`staff:<user id>`). `failed` = something could not be read: a refresh must not replace the screen with it. */
export type TeamBoard = { statuses: Record<string, { status: TeamStatus; hours: string | null }>; next: Record<string, string>; /** Cards whose next line is their crew's, and which kind of work. */ crewNext?: Record<string, 'job' | 'visit'>; /** Cards with nothing at all on today. */ idle?: string[]; failed?: boolean }

type Profile = ViewerProfile & { org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null }

/** null = this sign-in gets no Team page (a subcontractor's own login). A part that cannot be read is left out and marks `failed`. */
export async function loadTeamBoard(admin: SupabaseClient, profile: Profile, authUserId: string, opts: { viewer?: ThreadViewer; now?: Date } = {}): Promise<TeamBoard | null> {
  if (!seesDirectory(profile)) return null
  const now = opts.now ?? new Date()
  const viewer = opts.viewer ?? (await resolveThreadViewer(admin, profile))
  const access = teamAccessOf({ viewer, role: profile.role, field: viewer.fieldRoleLike === true || isFieldRole(viewer), limited: categoryScopeOf(profile).limited })
  let failed = false
  const presence = await loadTeamPresence(admin, profile, authUserId, { places: access.places, clockAlerts: access.clockAlerts, now }).catch((e) => {
    console.error('team: status failed', e)
    failed = true
    return null
  })
  if (presence?.incomplete) failed = true
  const rowsOf = <T>(r: { data: unknown; error: { message: string } | null }): T[] => {
    if (r.error) throw new Error(r.error.message)
    return (r.data ?? []) as T[]
  }
  let cards = new Set<string>()
  const next: Record<string, string> = {}
  const crewNext: Record<string, 'job' | 'visit'> = {}
  const idle: string[] = []
  try {
    const db = orgDb(admin, profile.org_id)
    const [org, users, members] = await Promise.all([
      admin.from('orgs').select('timezone').eq('id', profile.org_id).maybeSingle(),
      db.from('users').select('id, role, is_test_account').eq('active', true).limit(1000),
      db.from('crew_members').select('sub_id, user_id').limit(2000),
    ])
    if (org.error) throw new Error(org.error.message)
    const zone = orgTimeZone((org.data as { timezone?: string | null } | null)?.timezone)
    const userIds = rowsOf<{ id: string; role: string | null; is_test_account: boolean | null }>(users).filter(hasStaffCard).map((u) => u.id)
    cards = new Set(userIds.map((id) => `staff:${id}`))
    const crewsOf = new Map<string, string[]>()
    for (const m of rowsOf<{ sub_id: string; user_id: string | null }>(members)) if (m.user_id) crewsOf.set(m.user_id, [...(crewsOf.get(m.user_id) ?? []), String(m.sub_id)])
    const rows = await loadTodayRows(admin, profile.org_id, zone, now, { userIds, crewIds: Array.from(new Set(Array.from(crewsOf.values()).flat())) })
    for (const id of userIds) {
      const items = scheduleOf(rows, { userId: id, crewIds: crewsOf.get(id) ?? [] }, { showPlace: id === profile.id || access.places, linkJobs: false })
      const tier = presence?.byUser.get(id)?.tier
      const busy = tier === 'on_job' || tier === 'on_break'
      const line = nextUp(items, now, zone, busy)
      if (line) next[`staff:${id}`] = line
      const crew = nextItem(items, now, zone, busy)?.crew
      if (line && crew) crewNext[`staff:${id}`] = crew
      if (!items.length) idle.push(`staff:${id}`)
    }
  } catch (e) {
    console.error('team: what is next failed', e)
    failed = true
  }
  // Only people who have a card: no testers, no sub logins.
  const statuses = Object.fromEntries(Object.entries(cardStatuses(presence)).filter(([key]) => cards.has(key)))
  return { statuses, next, crewNext, idle, ...(failed ? { failed } : {}) }
}
