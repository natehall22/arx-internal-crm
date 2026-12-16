export const dynamic = 'force-dynamic'

import { categoryScopeOf } from '@/lib/category-scope'
import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { redirect, notFound } from 'next/navigation'
import {
  canAccessJobBoardFromPermissionNames,
  canAccessOpsDashboardFromPermissionNames,
} from '@/lib/permissions'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { CANCELLED_JOB_STATUS } from '@/lib/job-status'
import { loadNeedsYouForViewer, type DataHealthReport } from '@/lib/data-health'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import OpsDashboardView from '@/components/ops/OpsDashboardView'
import { MotionMemoryProvider } from '@/components/ui/count-to'
import { motionStartFor } from '@/lib/count-motion-server'
import { isOwnerProfile } from '@/lib/super-admin'
import { loadOrgProfile, profileHasRoofMaterials } from '@/lib/org-profile'
import { orgDb } from '@/lib/supabase/org-db'

export default async function OpsDashboardPage() {
  const { authUser, profile } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  const supabase = createClient()
  const admin = createServiceClient()
  const opsPermissions = await resolveEffectivePermissionNames(admin, authUser.id, profile)

  if (!canAccessOpsDashboardFromPermissionNames(opsPermissions)) {
    redirect('/dashboard')
  }

  const canJobBoard = canAccessJobBoardFromPermissionNames(opsPermissions)

  // Get today's date for filtering
  const today = new Date()
  const todayStr = today.toISOString().split('T')[0]
  const weekFromNow = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]

  // Which jobs have a materials step: all (roofing), none (switch off), or per job (lawn: only what sold something needing an order).
  const { loadMaterialsPolicy, loadMaterialsNeed } = await import('@/lib/job-materials-need')
  const materialsPolicy = await loadMaterialsPolicy(admin, profile.org_id).catch(() => 'always' as const)

  // Fetch all ops data in parallel
  const [
    { data: allJobs },
    { data: todaysJobs },
    { data: upcomingJobs },
    { data: crews },
    { data: materialsNeeded },
    { data: recentNotes },
  ] = await Promise.all([
    // All active jobs (not collected or cancelled)
    supabase
      .from('production_jobs')
      .select('id, status, job_type, priority')
      .eq('org_id', profile.org_id)
      .not('status', 'in', `(collected,${CANCELLED_JOB_STATUS})`),
    // Today's scheduled jobs
    supabase
      .from('production_jobs')
      .select(`
        id, job_number, status, job_type, address_text, scheduled_date, 
        scheduled_time_start, priority,
        assigned_crew:crews(id, name, color),
        assigned_sub:sub_contractors(id, company_name),
        customer:customers(name, phone)
      `)
      .eq('org_id', profile.org_id)
      .eq('scheduled_date', todayStr)
      .in('status', ['scheduled', 'in_progress'])
      .order('scheduled_time_start'),
    // Upcoming jobs (next 7 days)
    supabase
      .from('production_jobs')
      .select(`
        id, job_number, status, job_type, address_text, scheduled_date,
        assigned_crew:crews(id, name, color),
        assigned_sub:sub_contractors(id, company_name)
      `)
      .eq('org_id', profile.org_id)
      .gt('scheduled_date', todayStr)
      .lte('scheduled_date', weekFromNow)
      .in('status', ['scheduled'])
      .order('scheduled_date')
      .limit(10),
    // Active crews
    supabase
      .from('crews')
      .select('id, name, color, crew_type, daily_capacity')
      .eq('org_id', profile.org_id)
      .eq('active', true),
    // Jobs needing materials attention
    supabase
      .from('production_jobs')
      .select('id, job_number, address_text, materials_status, materials_eta, project_id, linked_proposal_id, accepted_proposal_id')
      .eq('org_id', profile.org_id)
      .in('materials_status', ['not_ordered', 'ordered'])
      .in('status', ['sold', 'materials', 'scheduled'])
      .order('created_at')
      .limit(materialsPolicy === 'per_job' ? 200 : 5),
    // Recent job notes
    // Messages in the deal threads (Production/Crew); the session client keeps RLS (message_visible_to) in force.
    supabase
      .from('activities')
      .select(`
        id, body, created_at,
        production_job:production_jobs!activities_production_job_id_fkey(id, job_number, address_text),
        user:users(full_name)
      `)
      .eq('org_id', profile.org_id)
      .in('audience', ['production', 'crew'])
      .eq('origin', 'human')
      .not('production_job_id', 'is', null)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(5)
      .then((r) => ({ ...r, data: (r.data ?? []).map((n: any) => ({ ...n, note: n.body })) })),
  ])

  // "Needs you" — the daily data-health check, shaped for who is looking by the one rule in lib/data-health.ts
  // (owners: everything; ops: operational rows only, no dollars; field roles: nothing).
  let needsYou: DataHealthReport | null = null
  let needsYouAudience: 'owner' | 'ops' = 'ops'
  try {
    const loaded = await loadNeedsYouForViewer(admin, profile.org_id, profile, canJobBoard)
    needsYou = loaded.report
    needsYouAudience = loaded.audience === 'owner' ? 'owner' : 'ops'
  } catch (error) {
    console.error('[ops dashboard] data health failed', error)
  }

  // Calculate pipeline stats
  const pipelineStats: Record<string, number> = {
    sold: allJobs?.filter(j => j.status === 'sold').length || 0,
    materials: allJobs?.filter(j => j.status === 'materials').length || 0,
    scheduled: allJobs?.filter(j => j.status === 'scheduled').length || 0,
    in_progress: allJobs?.filter(j => j.status === 'in_progress').length || 0,
    complete: allJobs?.filter(j => j.status === 'complete').length || 0,
  }

  const totalActive = Object.values(pipelineStats).reduce((a, b) => a + b, 0)
  const urgentJobs = allJobs?.filter(j => j.priority === 'urgent').length || 0
  // Paused jobs have no pipeline box and aren't in totalActive — call them out so they aren't forgotten.
  const onHoldJobs = allJobs?.filter(j => j.status === 'on_hold').length || 0

  // Transform data to handle Supabase array returns
  const transformJob = (job: any) => ({
    ...job,
    assigned_crew: Array.isArray(job.assigned_crew) ? job.assigned_crew[0] : job.assigned_crew,
    assigned_sub: Array.isArray(job.assigned_sub) ? job.assigned_sub[0] : job.assigned_sub,
    customer: Array.isArray(job.customer) ? job.customer[0] : job.customer,
  })

  // "Materials needed": only jobs with a materials step (switch off: none; lawn: jobs that sold something needing an order).
  let materialsRows = (materialsNeeded ?? []) as Array<{ id: string } & Record<string, unknown>>
  if (materialsPolicy === 'off') materialsRows = []
  else if (materialsPolicy === 'per_job') {
    // Keep paging the waiting jobs (200 at a time, oldest first) until five that have a materials step are found: the needing jobs
    // are picked BEFORE the cut, never from the first 200 only.
    const kept: typeof materialsRows = []
    let page = materialsRows
    for (let from = 0, pages = 0; ; pages++) {
      const need = await loadMaterialsNeed(admin, profile.org_id, page)
      for (const j of page) if (need.jobIds.has(j.id) && kept.length < 5) kept.push(j)
      if (kept.length >= 5 || page.length < 200 || pages >= 9) break
      from += 200
      const next = await supabase
        .from('production_jobs')
        .select('id, job_number, address_text, materials_status, materials_eta, project_id, linked_proposal_id, accepted_proposal_id')
        .eq('org_id', profile.org_id)
        .in('materials_status', ['not_ordered', 'ordered'])
        .in('status', ['sold', 'materials', 'scheduled'])
        .order('created_at')
        .range(from, from + 199)
      if (next.error) break
      page = (next.data ?? []) as typeof materialsRows
    }
    materialsRows = kept
  }

  const todaysJobsList = todaysJobs?.map(transformJob) || []
  const upcomingJobsList = upcomingJobs?.map(transformJob) || []

  // The legacy `crews` table is roofing-only (Known Redundancy 29a / 36). Every other profile's crews are its subcontractors,
  // "Our own crew" (time-tracked) first.
  let crewList: any[] | null = crews
  if (!profileHasRoofMaterials(await loadOrgProfile(admin, profile.org_id))) {
    const db = orgDb(admin, profile.org_id)
    let res = await db.from('sub_contractors').select('id, company_name, tracks_time').eq('active', true).order('company_name')
    if (res.error) res = await db.from('sub_contractors').select('id, company_name').eq('active', true).order('company_name')
    const rows = ((res.data ?? []) as Array<{ id: string; company_name: string | null; tracks_time?: boolean | null }>)
    rows.sort((a, b) => Number(!!b.tracks_time) - Number(!!a.tracks_time))
    crewList = rows.map((r) => ({ id: r.id, name: r.company_name ?? 'Crew', color: '#374151', crew_type: r.tracks_time ? 'our own crew' : 'sub' }))
  }

  return (
    <MotionMemoryProvider userId={profile.id} initial={motionStartFor(profile.id)}>
    <OpsDashboardView
      scheduleBoardHref={(await isOrgFeatureOn(profile.org_id, 'servicePlans')) ? '/ops/schedule?view=board' : '/ops/schedule'}
      today={today}
      canJobBoard={canJobBoard}
      canFixPayPlans={isOwnerProfile(profile)}
      needsYou={needsYou}
      needsYouAudience={needsYouAudience}
      pipelineStats={pipelineStats}
      totalActive={totalActive}
      urgentJobs={urgentJobs}
      onHoldJobs={onHoldJobs}
      todaysJobsList={todaysJobsList}
      upcomingJobsList={upcomingJobsList}
      crews={crewList}
      crewsManageHref={crewList === crews ? '/admin/crews' : '/admin/subs'}
      materialsStep={materialsPolicy !== 'off'}
      materialsNeeded={materialsRows}
      recentNotes={recentNotes}
    />
    </MotionMemoryProvider>
  )
}
