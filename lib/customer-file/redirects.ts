import { redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveCustomerAccess } from '@/lib/customer-file/customer-access'
import { DEFAULT_INDUSTRY_PROFILE } from '@/lib/industry-profiles'
import { fixTargetQuery, parseFixTarget, type FixTarget } from '@/lib/fix-target'
import { loadOrgProfile } from '@/lib/org-profile'
import { canOpenDeal } from '@/lib/threads/api'
import { dealRefsFor, loadDeal } from '@/lib/threads/get-thread'
import { resolveThreadViewer } from '@/lib/threads/viewer'

/**
 * Old record URLs → the Customer File. Server-side lookups (next.config redirects can't hit the DB).
 * Rollout switch: env CUSTOMER_FILE_REDIRECTS = "all" | a comma list of role slugs ("operations,admin") | unset/"off".
 * Off by default, so the old pages keep working until it is turned on; turning it off again is instant.
 * Every redirect is logged (route + role) so we know when an old page is safe to delete.
 * Keep the stubs ≥12 months: calendar invites and texts outlive the page.
 */
export function fileRedirectsEnabledFor(role: string, env = process.env.CUSTOMER_FILE_REDIRECTS): boolean {
  const v = (env ?? '').trim().toLowerCase()
  if (!v || v === 'off' || v === 'false' || v === '0') return false
  if (v === 'all' || v === 'true' || v === '1') return true
  return v.split(',').map((s) => s.trim()).includes(role.toLowerCase())
}

/**
 * Is the Customer File this viewer's customer page? Yes when the rollout switch above is on for their role, or when the
 * company is not on the default (roofing) profile — a company that starts on another profile (lawn, cleaning, builder) has
 * no old habits to keep and most of its customers have no deal, which the old account page cannot show. Roofing with the
 * switch unset is false, so its customer list, search and links behave exactly as before.
 */
export function customerFileDefaultFor(role: string, profileId: string, env = process.env.CUSTOMER_FILE_REDIRECTS): boolean {
  return fileRedirectsEnabledFor(role, env) || profileId !== DEFAULT_INDUSTRY_PROFILE
}

type Target = { customerId: string; dealId: string; tab: 'sales' | 'job' | 'overview'; /** A part of the Job section (…/job/materials). */ jobTab?: string | null; /** The section + field a fix link points at (lib/fix-target.ts); a server redirect cannot see a #hash, so it rides as a query. */ fix?: FixTarget | null }

/** Only redirect into a file the person can actually open; otherwise the old page stays (no 404 for the closer assigned by appointment). */
async function canOpen(admin: ReturnType<typeof createServiceClient>, profile: Parameters<typeof resolveThreadViewer>[1], dealId: string): Promise<boolean> {
  const viewer = await resolveThreadViewer(admin, profile)
  const refs = await dealRefsFor(admin, profile.org_id, [dealId])
  const ref = refs.get(dealId)
  if (!ref || !canOpenDeal(viewer, ref)) return false
  // Outside the person's work categories the old page stays (and answers its own not-found).
  return viewer.categoryScope?.limited ? !!(await loadDeal(admin, profile.org_id, dealId, viewer.categoryScope)) : true
}

/** The Customer File URL for a redirect target (exported for tests). */
export function fileTargetUrl(t: Target): string {
  return `/c/${t.customerId}/d/${t.dealId}/${t.tab}${t.tab === 'job' && t.jobTab ? `/${t.jobTab}` : ''}${fixTargetQuery(t.fix)}`
}

function go(route: string, role: string, t: Target): never {
  console.info('[customer-file] redirect', JSON.stringify({ route, role }))
  redirect(fileTargetUrl(t))
}

/** A company not on the roofing profile has no old page to keep (Nathan, 2026-11-23). Roofing / nothing stored = false. */
async function isNonRoofing(admin: ReturnType<typeof createServiceClient>, orgId: string): Promise<boolean> {
  return (await loadOrgProfile(admin, orgId)).id !== DEFAULT_INDUSTRY_PROFILE
}

/** /opportunities/[id] → Sales tab. Roofing: only with the rollout switch, and inside-sales queue mode (?queue=1 / ?view=) keeps the old page (the conveyor lives there). Every other profile: always. */
export async function redirectOpportunityToFile(id: string, searchParams?: Record<string, string | string[] | undefined>) {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  // A company not on the roofing profile has no old page to keep: the Customer File is its deal page, queue or not
  // (Nathan, 2026-11-23). Roofing keeps the rollout switch and its inside-sales conveyor exactly as before.
  if (!(await isNonRoofing(admin, profile.org_id))) {
    if (searchParams && (searchParams.queue || searchParams.view)) return
    if (!fileRedirectsEnabledFor(profile.role)) return
  }
  const { data } = await admin.from('opportunities').select('id, customer_id').eq('id', id).eq('org_id', profile.org_id).maybeSingle()
  if (data?.customer_id && (await canOpen(admin, profile, data.id))) go('/opportunities/[id]', profile.role, { customerId: data.customer_id, dealId: data.id, tab: 'sales', fix: parseFixTarget('sales', searchParams?.at, searchParams?.field) })
}

/** /leads/[id] → the deal's Sales tab, else the Prospect File. Roofing: only with the rollout switch. Every other profile: always (same rule as deals). */
export async function redirectLeadToFile(id: string) {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  if (!(await isNonRoofing(admin, profile.org_id)) && !fileRedirectsEnabledFor(profile.role)) return
  const { data } = await admin
    .from('opportunities')
    .select('id, customer_id')
    .eq('lead_id', id)
    .eq('org_id', profile.org_id)
    .not('customer_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (data?.customer_id && (await canOpen(admin, profile, data.id))) go('/leads/[id]', profile.role, { customerId: data.customer_id, dealId: data.id, tab: 'sales' })
  // A lead whose deal exists but is not theirs, or that has no deal yet: the Prospect File only for the latter.
  const { count } = await admin.from('opportunities').select('id', { count: 'exact', head: true }).eq('lead_id', id).eq('org_id', profile.org_id)
  if ((count ?? 0) > 0) return
  console.info('[customer-file] redirect', JSON.stringify({ route: '/leads/[id] (prospect)', role: profile.role }))
  redirect(`/c/lead/${id}`)
}

/** /projects/[id] → Job tab when a job exists, else Sales. */
export async function redirectProjectToFile(id: string) {
  const { profile } = await requireAuth()
  if (!fileRedirectsEnabledFor(profile.role)) return
  const admin = createServiceClient()
  const { data: project } = await admin.from('projects').select('id, opportunity_id').eq('id', id).eq('org_id', profile.org_id).maybeSingle()
  if (!project?.opportunity_id) return
  const { data: opp } = await admin.from('opportunities').select('id, customer_id').eq('id', project.opportunity_id).eq('org_id', profile.org_id).maybeSingle()
  if (!opp?.customer_id || !(await canOpen(admin, profile, opp.id))) return
  const { count } = await admin.from('production_jobs').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('org_id', profile.org_id)
  go('/projects/[id]', profile.role, { customerId: opp.customer_id, dealId: opp.id, tab: (count ?? 0) > 0 ? 'job' : 'sales' })
}

/**
 * /ops/jobs/[id] (the page itself; orders, sheets, measure and run-sheet stay) → Job tab. `opts.fix` is the section a fix link
 * points at (`?at=`), `opts.jobTab` the part of the job (`/ops/jobs/[id]/materials`): both are carried to the new URL.
 */
export async function redirectJobToFile(id: string, opts: { fix?: FixTarget | null; jobTab?: string | null } = {}) {
  const { profile } = await requireAuth()
  if (!fileRedirectsEnabledFor(profile.role)) return
  const admin = createServiceClient()
  const { data: job } = await admin.from('production_jobs').select('project_id').eq('id', id).eq('org_id', profile.org_id).maybeSingle()
  if (!job?.project_id) return
  const { data: project } = await admin.from('projects').select('opportunity_id').eq('id', job.project_id).eq('org_id', profile.org_id).maybeSingle()
  if (!project?.opportunity_id) return
  const { data: opp } = await admin.from('opportunities').select('id, customer_id').eq('id', project.opportunity_id).eq('org_id', profile.org_id).maybeSingle()
  if (!opp?.customer_id || !(await canOpen(admin, profile, opp.id))) return
  go('/ops/jobs/[id]', profile.role, { customerId: opp.customer_id, dealId: opp.id, tab: 'job', jobTab: opts.jobTab ?? null, fix: opts.fix ?? null })
}

/** /customers/[id] → the Customer File, where it is the default and the viewer can open it (else the old page stays). */
export async function redirectCustomerToFile(id: string, tab?: string) {
  const { profile } = await requireAuth()
  const admin = createServiceClient()
  const orgProfile = await loadOrgProfile(admin, profile.org_id)
  if (!customerFileDefaultFor(profile.role, orgProfile.id)) return
  const viewer = await resolveThreadViewer(admin, profile)
  const access = await resolveCustomerAccess(admin, viewer, id)
  if (!access?.read) return
  console.info('[customer-file] redirect', JSON.stringify({ route: '/customers/[id]', role: profile.role }))
  // ?tab=referrals (older links) lands on the Referrals card of the file's Overview.
  if (tab === 'referrals') {
    const { pickDefaultDeal } = await import('@/lib/customer-file/load')
    const dealId = await pickDefaultDeal(id)
    redirect(dealId ? `/c/${id}/d/${dealId}/overview#referrals` : `/c/${id}#referrals`)
  }
  redirect(`/c/${id}`)
}
