export const dynamic = 'force-dynamic'

import { categoryScopeOf } from '@/lib/category-scope'
import { redirect, notFound } from 'next/navigation'

import DevelopmentBoard from '@/components/ops/DevelopmentBoard'
import Nav from '@/components/Nav'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { canRecordMoney, canSeeFinancials } from '@/lib/financials-access'
import { maySendForms } from '@/lib/signing/access'
import { canSetDevelopmentPriceList } from '@/lib/price-list-access'
import { ownScopeOfProfile } from '@/lib/closer-scope'
import { loadDevelopmentBoard } from '@/lib/development-board-db'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { lotMoneyAccess } from '@/lib/lot-work-access'
import { requireOrgFeaturePage } from '@/lib/org-features-server'
import { resolveOpsAccess } from '@/lib/ops-access'
import { createServiceClient } from '@/lib/supabase/service'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Jobs → Developments: every lot of every development, one cell per crew. Property tools must be on (a company without them never sees it). */
export default async function DevelopmentsPage({ searchParams }: { searchParams: { customer?: string; development?: string; show?: string } }) {
  const { authUser, profile } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  await requireOrgFeaturePage(profile.org_id, 'projectTools')
  const admin = createServiceClient()
  const { canJobBoard, canEditJobs, canViewJobFinancials, canMakeLotJobs } = await resolveOpsAccess(admin, authUser.id, profile)
  if (!canJobBoard) redirect('/today')
  const customerParam = searchParams.customer || undefined
  const lotMoney = lotMoneyAccess(await resolveEffectivePermissionNames(admin, authUser.id, profile), canViewJobFinancials).withMoney
  const badBuilder = !!customerParam && !UUID_RE.test(customerParam)
  const board = badBuilder ? null : await loadDevelopmentBoard(admin, profile.org_id, { customerId: customerParam, development: searchParams.development || undefined, own: ownScopeOfProfile(profile) }, {
    canSendAgreement: await maySendForms(admin, profile.org_id, { id: authUser.id, role: profile.role, custom_role_id: profile.custom_role_id }),
    canEditPo: canEditJobs,
    // Make jobs AND schedule / assign a crew from the board = the lot-job gate (owners, admins, operations; owner decision 2026-12-16).
    // The assign route refuses everyone else for the board path (staffAssignRefusal 'development_board'); the job page keeps jobs:edit.
    canMakeJobs: canMakeLotJobs,
    canSchedule: canMakeLotJobs && canEditJobs,
    // Dollars (to bill, invoiced) follow the existing money-access rule; everyone else sees stage words only.
    withMoney: canViewJobFinancials || (await canRecordMoney(admin, profile)) || (await canSeeFinancials(admin, profile)),
    // Budget dollars follow the lot money rule (lotMoneyAccess), the same one as the lot job card and the budget route.
    budgetMoney: lotMoney,
    // Owners and admins: the development's price-list picker (owner decision 2026-12-19).
    canSetPriceList: canSetDevelopmentPriceList(profile as never),
    // Builder PO budgets: set by the same people the budget route lets through (jobs:edit + the lot money rule).
    canEditBudget: canEditJobs && lotMoney,
  }).catch((e) => {
    console.error('[developments] load failed', e)
    return null
  })
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <main className="mx-auto max-w-6xl px-4 py-4 sm:px-6">
        <PageHeader title="Developments" subtitle="Every lot, and where each crew stands on it." />
        {board ? (
          <DevelopmentBoard board={board} customerId={searchParams.customer ?? ''} development={searchParams.development ?? ''} show={searchParams.show ?? ''} />
        ) : badBuilder ? (
          <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">Builder not found. <a href="/ops/developments" className="font-semibold text-brand-800 underline">All developments</a></p>
        ) : (
          <p className="rounded-ui border border-surface-line bg-surface p-4 text-ui-base text-ink">The board could not be loaded. Try again in a moment.</p>
        )}
      </main>
    </div>
  )
}
