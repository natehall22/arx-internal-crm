/** Which people someone may see and set goals for in Team Coaching: the ONE answer for the trend and goals routes. Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { peopleInScope, type ScopedPerson } from '@/lib/people-scope'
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
