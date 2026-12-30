export const dynamic = 'force-dynamic'

import { categoryScopeOf } from '@/lib/category-scope'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect, notFound } from 'next/navigation'
import { resolveEffectivePermissionNames } from '@/lib/effective-permissions'
import { canAccessOpsDashboardFromPermissionNames } from '@/lib/permissions'
import type { OpsReviewRow } from '@/components/reviews/OpsReviewBackstopList'
import ReviewsView from '@/components/reviews/ReviewsView'

function firstOrSelf<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null
  return v ?? null
}

function daysSince(iso: string | null): number | null {
  if (!iso) return null
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return null
  return Math.max(0, Math.floor((Date.now() - then) / (1000 * 60 * 60 * 24)))
}

export default async function OpsReviewsPage() {
  const { authUser, profile } = await requireAuth()
  // A person limited to some work categories does not get this page (it is not split by category).
  if (categoryScopeOf(profile).limited) notFound()
  const admin = createServiceClient()

  const opsPermissions = await resolveEffectivePermissionNames(admin, authUser.id, profile)
  if (!canAccessOpsDashboardFromPermissionNames(opsPermissions)) {
    redirect('/dashboard')
  }

  const [{ data: jobs, error: jobsError }, { data: allRequests, error: requestsError }] = await Promise.all([
    admin
      .from('production_jobs')
      .select(
        `id, job_number, address_text, completed_at, status,
         customer:customers(name),
         salesperson:users!production_jobs_salesperson_id_fkey(full_name),
         review_requests(sent_at)`
      )
      .eq('org_id', profile.org_id)
      .in('status', ['complete', 'collected'])
      .order('completed_at', { ascending: true, nullsFirst: false }),
    admin
      .from('review_requests')
      .select('sent_at, clicked_at')
      .eq('org_id', profile.org_id),
  ])

  // "Needs a request" = completed job with no request, or a prepared-but-unsent request.
  const rows: OpsReviewRow[] = (jobs || [])
    .filter((j: any) => {
      const rr = firstOrSelf<{ sent_at: string | null }>(j.review_requests)
      return !rr || !rr.sent_at
    })
    .map((j: any) => {
      const customer = firstOrSelf<{ name: string | null }>(j.customer)
      const salesperson = firstOrSelf<{ full_name: string | null }>(j.salesperson)
      return {
        jobId: j.id as string,
        jobNumber: (j.job_number as string) ?? null,
        customerName: customer?.name ?? null,
        address: (j.address_text as string) ?? null,
        completedAt: (j.completed_at as string) ?? null,
        repName: salesperson?.full_name ?? null,
        ageDays: daysSince(j.completed_at as string | null),
      }
    })

  const sentCount = (allRequests || []).filter((r: any) => r.sent_at).length
  const clickedCount = (allRequests || []).filter((r: any) => r.clicked_at).length
  return <ReviewsView failed={!!(jobsError || requestsError)} rows={rows} sentCount={sentCount} clickedCount={clickedCount} />
}
