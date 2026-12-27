/**
 * Whose records a manager sees by `users.team_id` / `region_id` — ONE rule for Reports (lib/reporting/run.ts) and Team Coaching
 * (lib/coaching-access.ts). Always inside the person's own company, always with the person themselves. Someone with no team (or no
 * region) sees only themselves, never the company. A failed read throws: the caller decides how to fail closed. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'

export type ScopedPerson = { id: string; org_id: string; team_id?: string | null; region_id?: string | null }

export async function peopleInScope(admin: SupabaseClient, profile: ScopedPerson, scope: 'own' | 'team' | 'region'): Promise<string[]> {
  const db = orgDb(admin, profile.org_id)
  let teamIds: string[] = []
  if (scope === 'team' && profile.team_id) teamIds = [profile.team_id]
  if (scope === 'region' && profile.region_id) {
    const teams = await fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('teams').select('id').eq('region_id', profile.region_id as string).order('id').range(from, to))
    teamIds = teams.map((t) => t.id)
  }
  if (teamIds.length === 0) return [profile.id]
  const people = await fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('users').select('id').in('team_id', teamIds).order('id').range(from, to))
  return Array.from(new Set([...people.map((p) => p.id), profile.id]))
}
