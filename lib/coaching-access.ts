/** Which people someone may see and set goals for in Team Coaching: the ONE answer for the trend and goals routes. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { chunks } from '@/lib/id-chunks'
import { peopleInScope, type ScopedPerson } from '@/lib/people-scope'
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

export type CoachedMember = { id: string; full_name: string | null; role: string; team_id: string | null }
/**
 * The people on a manager's page, and the only ones a "team" number may be made of: of those they coach (`people`, null = the company), the
 * active ones shown in reports. A regional manager is one of them only when they are on one of the region's teams.
 */
export async function shownMembers(admin: SupabaseClient, profile: Viewer, people: string[] | null): Promise<CoachedMember[]> {
  const db = orgDb(admin, profile.org_id)
  const read = (ids: string[] | null) => fetchSupabaseAllPages<CoachedMember>((from, to) => {
    const q = db.from('users').select('id, full_name, role, team_id').eq('active', true).neq('show_in_reports', false)
    return (ids ? q.in('id', ids) : q).order('id').range(from, to)
  })
  const members = people ? (await Promise.all(chunks(people).map(read))).flat() : await read(null)
  const self = members.find((m) => m.id === profile.id)
  if (profile.role !== 'regional_manager' || !self) return members
  const { data: team, error } = self.team_id ? await db.from('teams').select('region_id').eq('id', self.team_id).maybeSingle() : { data: null, error: null }
  if (error) throw new Error(error.message)
  return team && (team as { region_id: string | null }).region_id === profile.region_id ? members : members.filter((m) => m !== self)
}
