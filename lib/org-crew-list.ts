import type { SupabaseClient } from '@supabase/supabase-js'

import { profileHasRoofMaterials } from '@/lib/org-profile'
import { orgDb } from '@/lib/supabase/org-db'

export type OrgCrewRow = { id: string; name: string; color: string; crew_type: string }

/** Roofing (the original company) keeps the legacy `crews` table; every other profile's crews are its sub_contractors (KR-37). Pure. */
export function crewsLiveInSubs(profile: { id: string } | null | undefined): boolean {
  return !profileHasRoofMaterials(profile)
}

export const SUB_CREW_COLOR = '#374151'

/** Shape active sub_contractors rows as crews: "Our own crew" (time-tracked) first, then by name. Pure. */
export function subsToCrews(rows: Array<{ id: string; company_name: string | null; tracks_time?: boolean | null }>): OrgCrewRow[] {
  return [...rows]
    .sort((a, b) => Number(!!b.tracks_time) - Number(!!a.tracks_time))
    .map((r) => ({ id: r.id, name: r.company_name ?? 'Crew', color: SUB_CREW_COLOR, crew_type: r.tracks_time ? 'our own crew' : 'sub' }))
}

/** The ONE loader for a non-roofing company's crew list (Settings → Subcontractors). Org-scoped; tolerates a missing tracks_time column. */
export async function loadSubCrews(admin: SupabaseClient, orgId: string): Promise<OrgCrewRow[]> {
  const db = orgDb(admin, orgId)
  let res = await db.from('sub_contractors').select('id, company_name, tracks_time').eq('active', true).order('company_name')
  if (res.error) res = await db.from('sub_contractors').select('id, company_name').eq('active', true).order('company_name')
  return subsToCrews((res.data ?? []) as Array<{ id: string; company_name: string | null; tracks_time?: boolean | null }>)
}
