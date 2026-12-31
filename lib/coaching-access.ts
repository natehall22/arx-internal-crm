/** Which people someone may see and set goals for in Team Coaching: the ONE answer for the trend and goals routes. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import type { OrgPerson } from '@/lib/dashboard-member-scope'
import { laneForPerson } from '@/lib/people-lane'
import { peopleInScope, type ScopedPerson } from '@/lib/people-scope'
import { loadCustomRoleNames } from '@/lib/reporting/rankings'
import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { isSuperAdmin } from '@/lib/super-admin'

const MANAGER_ROLES: readonly string[] = ['admin', 'sales_manager', 'setter_manager', 'regional_manager']
export const isCoachingManager = (role: string | null | undefined): boolean => MANAGER_ROLES.includes(role ?? '')

const isOwner = (profile: Viewer) => isSuperAdmin(profile as Parameters<typeof isSuperAdmin>[0])

type Viewer = ScopedPerson & { role: string; is_super_admin?: boolean | null }

/**
 * Whose rows the page lists. null = everyone in the company (an admin; an owner in a manager role with no team). Managers: their team, or
 * their region's teams, and themselves. Everyone else: themselves.
 */
export async function coachingPeople(admin: SupabaseClient, profile: Viewer): Promise<string[] | null> {
  if (!isCoachingManager(profile.role)) return [profile.id]
  if (profile.role === 'admin') return null
  const people = await peopleInScope(admin, profile, profile.role === 'regional_manager' ? 'region' : 'team')
  return people.length === 1 && isOwner(profile) ? null : people
}

/** May this person open or change that person's coaching? Their own always; no read is made for that. */
export async function mayCoach(admin: SupabaseClient, profile: Viewer, userId: string): Promise<boolean> {
  if (userId === profile.id) return true
  if (isCoachingManager(profile.role) && isOwner(profile)) return true
  const people = await coachingPeople(admin, profile)
  return people === null || people.includes(userId)
}

export type CoachedMember = { id: string; full_name: string | null; role: string; team_id: string | null; custom_role_id?: string | null; created_at?: string | null }
export const MEMBER_COLUMNS = 'id, full_name, role, team_id, custom_role_id, created_at'
/** Each person with their lane, by the boards' own rule: phone setters (a custom role's name) and setter managers are setters. */
export async function withLanes<P extends { role: string; custom_role_id?: string | null }>(admin: SupabaseClient, orgId: string, people: P[]): Promise<(P & { setter: boolean; /** On one of the boards at all: selling or setting is their job. */ sells: boolean })[]> {
  const names = await loadCustomRoleNames(admin, orgId, people as unknown as OrgPerson[])
  return people.map((p) => {
    const custom = p.custom_role_id ? names.get(p.custom_role_id) : undefined
    const lane = laneForPerson({ role: p.role, customRoleName: custom?.name, customRoleDisplayName: custom?.display_name })
    return { ...p, setter: lane === 'setters', sells: lane !== null }
  })
}
/**
 * The people on a manager's page, and the only ones a "team" number may be made of: of those they coach (`people`, null = the company), the
 * active ones shown in reports. A regional manager is one of them only when they are on one of the region's teams.
 */
export async function shownMembers(admin: SupabaseClient, profile: Viewer, people: string[] | null): Promise<CoachedMember[]> {
  const db = orgDb(admin, profile.org_id)
  const read = (ids: string[] | null) => fetchSupabaseAllPages<CoachedMember>((from, to) => {
    const q = db.from('users').select(MEMBER_COLUMNS).eq('active', true).neq('show_in_reports', false)
    return (ids ? q.in('id', ids) : q).order('id').range(from, to)
  })
  const members = people ? (await Promise.all(chunks(people).map(read))).flat() : await read(null)
  const self = members.find((m) => m.id === profile.id)
  if (profile.role !== 'regional_manager' || !self) return members
  const { data: team, error } = self.team_id ? await db.from('teams').select('region_id').eq('id', self.team_id).maybeSingle() : { data: null, error: null }
  if (error) throw new Error(error.message)
  return team && (team as { region_id: string | null }).region_id === profile.region_id ? members : members.filter((m) => m !== self)
}

/**
 * The page of whoever coaches this person: their team's manager, else their region's, else the company. For working out the same answer for
 * someone who sees only themselves; the answer must then go through `withoutTeam` before it is sent. `whole` = that page is the company's.
 */
export async function coachPageOf(admin: SupabaseClient, person: Viewer): Promise<{ members: CoachedMember[]; whole: boolean }> {
  const db = orgDb(admin, person.org_id)
  const read = (roles: string[]) => fetchSupabaseAllPages<Viewer>((from, to) => db.from('users').select('id, org_id, role, team_id, region_id').eq('active', true).in('role', roles).order('id').range(from, to))
  let coach: Viewer | undefined
  if (person.team_id) {
    const [managers, { data: team, error }] = await Promise.all([read(['sales_manager', 'setter_manager', 'regional_manager']), db.from('teams').select('region_id').eq('id', person.team_id).maybeSingle()])
    if (error) throw new Error(error.message)
    const region = (team as { region_id: string | null } | null)?.region_id
    coach = managers.find((m) => m.id !== person.id && m.role !== 'regional_manager' && m.team_id === person.team_id) ?? managers.find((m) => m.id !== person.id && m.role === 'regional_manager' && !!region && m.region_id === region)
  }
  const viewer: Viewer = coach ?? { ...person, role: 'admin' }
  const people = await coachingPeople(admin, viewer)
  return { members: await shownMembers(admin, viewer, people), whole: people === null }
}
