export const dynamic = 'force-dynamic'

import { loadOrgCategories } from '@/lib/categories-db'
import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { requireAuth } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import OpsClient from './OpsClient'
import { clientOrgProfile, loadOrgProfile } from '@/lib/org-profile'
import { createServiceClient } from '@/lib/supabase/service'
import { hasFinancials } from '@/lib/financials-access'
import { canEditCustomerRecordsFromPermissionNames } from '@/lib/permissions'
import { resolveJobMoneyGates, resolveOpsAccess } from '@/lib/ops-access'
import { BOARD_READS_AT_ONCE, loadOpsBoardJobs } from '@/lib/ops-board-load'
import { capReads } from '@/lib/read-watch'
import { loadJobOwnerCandidates } from '@/lib/job-owner'
import { getOrgBrand } from '@/lib/org-brand'
import { stateOf } from '@/lib/dispatch-week'
import { loadWorkBoardSettings } from '@/lib/work-board-settings'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { jobChecklistsReady } from '@/lib/job-checklist-db'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { categoryScopeOf } from '@/lib/category-scope'
import { loadRequestSoftColors } from '@/lib/company-look-server'
import { loadTodaysJobIds, onBoard } from '@/lib/today-crews'

export default async function OpsPage() {
  const { authUser, profile } = await requireAuth()
  const cap = capReads(BOARD_READS_AT_ONCE)
  const admin = cap(createServiceClient())
  const ops = await resolveOpsAccess(admin, authUser.id, profile)

  if (!ops.canJobBoard) {
    redirect('/dashboard')
  }

  const supabase = cap(createClient())

  // Company-level reads that do not depend on the jobs start now, alongside the jobs (one wait at the end, not one each).
  const categoriesPromise = loadOrgCategories(admin, profile.org_id)
  const projectToolsPromise = isOrgFeatureOn(profile.org_id, 'projectTools')
  const boardSettingsPromise = Promise.all([
    loadWorkBoardSettings(admin, profile.org_id),
    loadJobOwnerCandidates(admin, profile.org_id).catch(() => []),
    loadOrgTimeZone(admin, profile.org_id),
    loadCrewDaySettings(admin, profile.org_id),
  ])
  const orgProfilePromise = loadOrgProfile(admin, profile.org_id)
  // The company's saved office address: its state is left off the job addresses.
  const brandPromise = getOrgBrand(admin, profile.org_id)
  // The job panel's Checklist tab: crews see job checklists on the crew day page (service plans on) once the database update is in.
  const checklistsPromise = isOrgFeatureOn(profile.org_id, 'servicePlans').then((on) => (on ? jobChecklistsReady(admin, profile.org_id) : false)).catch(() => false)
  // Settle the early reads even if the jobs read below throws first (no unobserved rejection); they are awaited for real further down.
  for (const p of [categoriesPromise, boardSettingsPromise, orgProfilePromise] as Promise<unknown>[]) p.catch(() => undefined)

  // "Today's jobs" (the phone boxes) is drawn only with category colors on: nothing more is read otherwise. Read beside the board.
  // null = off or not readable.
  const todayRead: Promise<string[] | null> = loadRequestSoftColors().then(async (on) => (on ? loadTodaysJobIds(admin, profile.org_id, (await boardSettingsPromise)[2]) : null)).catch(() => null)

  const [board, moneyGates] = await Promise.all([
    loadOpsBoardJobs(admin, profile, ops, { db: supabase, catchUp: true, order: 'scheduled' }),
    // The job page's own billing gate, for the panel's Money tab.
    resolveJobMoneyGates(admin, profile, ops),
  ])
  // Payments unread: the page has nothing older to keep, so it opens on zero and says the payments did not load.
  const jobs = board.paymentsFailed ? board.jobs.map((j) => ({ ...j, collected_cents: 0, last_payment_at: null })) : board.jobs
  const categories = await categoriesPromise
  const [workBoard, ownerPeople, timeZone, crewDay] = await boardSettingsPromise
  // Never an id the board does not list (a closer sees only their own).
  const allToday = await todayRead
  const todayJobIds = allToday ? onBoard(allToday, jobs) : null

  // Owners who are not in the picker list (a person who left): load their names so the row says who, not a blank.
  const pickable = new Set(ownerPeople.map((p) => p.id))
  const strayIds = Array.from(new Set([...jobs.map((j) => j.owner_user_id), workBoard.defaultOwnerId].filter((v): v is string => !!v && !pickable.has(v))))
  const ownerOthers = strayIds.length
    ? ((await admin.from('users').select('id, full_name').eq('org_id', profile.org_id).in('id', strayIds)).data ?? []).map((u) => ({ id: u.id as string, name: (u.full_name as string | null) || 'Former user' }))
    : []

  return (
    <OpsClient 
      initialJobs={jobs}
      initialTodayJobIds={todayJobIds}
      orgId={profile.org_id}
      canViewProfitability={ops.canViewJobFinancials}
      canViewCompanyTotals={hasFinancials(ops.permissions)}
      canViewJobBilling={moneyGates.books}
      catchUp={board.catchUp?.enabled ? { ...board.catchUp, viewerId: profile.id } : undefined}
      orgProfile={clientOrgProfile(await orgProfilePromise)}
      categories={categories}
      viewerId={profile.id}
      jobOwners={{ people: ownerPeople, others: ownerOthers, defaultOwnerId: workBoard.defaultOwnerId }}
      canEditJobs={ops.canEditJobs}
      canOpenDevelopments={(await projectToolsPromise) && !categoryScopeOf(profile).limited}
      canEditCustomer={canEditCustomerRecordsFromPermissionNames(ops.permissions)}
      workBoardTargets={workBoard.targets}
      timeZone={timeZone}
      weekStartDay={crewDay.weekStartDay}
      loadFailed={board.loadFailed}
      paymentsFailed={board.paymentsFailed}
      checklists={await checklistsPromise}
      tradeList={board.tradeList}
      homeState={stateOf((await brandPromise).address)}
      quoteHref={ops.permissions.fullAccess || ops.permissions.permissionNames.has('proposals:create') ? '/proposals/builder' : null}
      // Board or List, as this person left it on this device (OpsClient writes the cookie).
      initialView={cookies().get(`ops_view_${profile.id}`)?.value === 'list' ? 'list' : 'board'}
    />
  )
}
