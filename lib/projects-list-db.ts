/** Server reads for the project pages' trade names. The rules are in lib/projects-list.ts. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadCrewTradesByJob } from '@/lib/job-trades-db'
import { loadOrgTrades } from '@/lib/org-trades'
import { projectTradeChips, type ProjectJobRow, type ProjectTradeSource } from '@/lib/projects-list'

/** One project's trades as words ("Roofing · Gutters"), for the project page. A failed read shows a dash, never a guess. */
export async function projectTradeNames(admin: SupabaseClient, orgId: string, project: ProjectTradeSource & { id: string }): Promise<string> {
  try {
    const { data, error } = await admin.from('production_jobs').select('id, status, job_type').eq('org_id', orgId).eq('project_id', project.id)
    if (error) throw new Error(error.message)
    const jobs = (data ?? []) as ProjectJobRow[]
    const [orgTrades, crews] = await Promise.all([loadOrgTrades(admin, orgId), loadCrewTradesByJob(admin, orgId, jobs.map((j) => j.id))])
    return projectTradeChips({ ...project, production_jobs: jobs }, crews, orgTrades).map((t) => t.label).join(' · ') || '—'
  } catch (e) {
    console.error('[projects] trades failed', e)
    return '—'
  }
}
