/**
 * Who sees Team Coaching → Crews (server only). Every crew: whoever may open the labor report (lib/job-labor-access.ts). One's own
 * crews: a crew lead who can already open the coaching page. Never a field role. Needs the time clock on and an own crew, so a
 * company without them (the original roofing company today) has nothing here and its page is unchanged. No dollars anywhere.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { mayOpenLaborReport } from '@/lib/job-labor-access'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadOrgFeatures } from '@/lib/org-features'
import { canSeeCoaching } from '@/lib/reports-tabs'
import { orgDb } from '@/lib/supabase/org-db'

export type OwnCrew = { id: string; name: string }
export type CrewCoachingAccess = {
  /** Every own crew (the yardstick is made of all of them). */
  crews: OwnCrew[]
  /** The crews this person is shown. null = all of them. */
  only: string[] | null
  /** The crews this person leads. */
  leads: string[]
  /** reports:financials: price-book labor hours may be used (cost-side, so never for anyone else). */
  withMoney: boolean
  /** May open the labor report: gets the addresses of jobs with no size. */
  addresses: boolean
}

type Viewer = Parameters<typeof resolveOpsAccess>[2] & Parameters<typeof resolveIsFieldRole>[1] & Parameters<typeof mayOpenLaborReport>[1] & { id: string }

/** null = no Crews view for this person. A failed read throws. */
export async function crewCoachingAccess(admin: SupabaseClient, profile: Viewer): Promise<CrewCoachingAccess | null> {
  const orgId = profile.org_id
  const features = await loadOrgFeatures(admin, orgId)
  if (!features.timeTracking || !features.fullReports) return null
  const db = orgDb(admin, orgId)
  const { data, error } = await db.from('sub_contractors').select('id, company_name').eq('active', true).eq('tracks_time', true).order('company_name').limit(200)
  if (error) throw new Error(error.message)
  const crews = ((data ?? []) as Array<{ id: string; company_name: string | null }>).map((c) => ({ id: c.id, name: c.company_name?.trim() || 'Crew' }))
  if (!crews.length) return null
  if (await resolveIsFieldRole(admin, profile)) return null
  const [ops, led] = await Promise.all([
    resolveOpsAccess(admin, profile.id, profile),
    db.from('crew_members').select('sub_id').eq('user_id', profile.id).eq('is_lead', true),
  ])
  if (led.error) throw new Error(led.error.message)
  const mine = new Set(((led.data ?? []) as Array<{ sub_id: string }>).map((r) => r.sub_id))
  const leads = crews.filter((c) => mine.has(c.id)).map((c) => c.id)
  const withMoney = hasFinancials(ops.permissions)
  if (mayOpenLaborReport(ops.canJobBoard, profile)) return { crews, only: null, leads, withMoney, addresses: true }
  return canSeeCoaching(profile.role) && leads.length ? { crews, only: leads, leads, withMoney, addresses: false } : null
}
