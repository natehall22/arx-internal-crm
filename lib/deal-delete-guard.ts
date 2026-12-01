/**
 * Deleting a deal (opportunity) removes its quotes, project, activities, appointments and measurements, and leaves any
 * contract orphaned. So it is only for a mistake: a deal that never became a sale. The rule is one pure function (client-safe)
 * and one server loader; the DELETE route is the gate (the button only mirrors it).
 * Contracts are never hard-deleted (CLAUDE.md): a deal with one is cancelled or marked lost instead.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isOrgSuperuserRoleSlug } from '@/lib/org-role-constants'
import { isSuperAdmin } from '@/lib/super-admin'

export type DealDeleteFacts = {
  status: string | null
  /** Sale agreements of any status (signed, voided, or sent and waiting). */
  contracts: number
  jobs: number
  payments: number
  invoices: number
  /** Approved online quotes (their proposal rows are protected by a database rule). */
  approvals?: number
}

/** Why a deal cannot be deleted, in plain words (null = it may be). */
export function dealDeleteBlock(f: DealDeleteFacts): string | null {
  const has: string[] = []
  if (f.status === 'won') has.push('it is won')
  if (f.contracts > 0) has.push('it has a contract')
  if (f.jobs > 0) has.push('it has a job')
  if (f.payments > 0) has.push('payments were recorded')
  if (f.invoices > 0) has.push('invoices were made')
  if ((f.approvals ?? 0) > 0) has.push('a quote was approved')
  if (has.length === 0) return null
  return `This deal cannot be deleted because ${has.join(', ')}. Its records must stay. Use Cancel job if the work will not happen, or Mark as lost to close the deal.`
}

/** Read the facts. Throws on a failed read, so the caller refuses instead of deleting on a guess. */
export async function loadDealDeleteFacts(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<DealDeleteFacts | null> {
  const db = orgDb(admin, orgId)
  const { data: opp, error: oppErr } = await db.from('opportunities').select('id, status').eq('id', opportunityId).maybeSingle()
  if (oppErr) throw new Error(`deal delete guard: ${oppErr.message}`)
  if (!opp) return null

  const [contracts, projects] = await Promise.all([
    db.from('order_form_contracts').select('id', { count: 'exact', head: true }).eq('opportunity_id', opportunityId),
    db.from('projects').select('id').eq('opportunity_id', opportunityId),
  ])
  if (contracts.error) throw new Error(`deal delete guard: contracts: ${contracts.error.message}`)
  if (projects.error) throw new Error(`deal delete guard: projects: ${projects.error.message}`)

  const projectIds = ((projects.data ?? []) as Array<{ id: string }>).map((p) => p.id)
  let jobIds: string[] = []
  if (projectIds.length) {
    const jobs = await db.from('production_jobs').select('id').in('project_id', projectIds)
    if (jobs.error) throw new Error(`deal delete guard: jobs: ${jobs.error.message}`)
    jobIds = ((jobs.data ?? []) as Array<{ id: string }>).map((j) => j.id)
  }

  let payments = 0
  let invoices = 0
  if (jobIds.length) {
    // org-scope-ok: filtered by job ids that were just loaded company-scoped above
    const [pay, inv] = await Promise.all([
      admin.from('job_payments').select('id', { count: 'exact', head: true }).in('job_id', jobIds),
      admin.from('job_invoices').select('id', { count: 'exact', head: true }).in('job_id', jobIds),
    ])
    if (pay.error) throw new Error(`deal delete guard: payments: ${pay.error.message}`)
    if (inv.error) throw new Error(`deal delete guard: invoices: ${inv.error.message}`)
    payments = pay.count ?? 0
    invoices = inv.count ?? 0
  }

  // Approved online quotes: the table only exists once quote approval is set up, so a missing table counts as none.
  let approvals = 0
  const props = await db.from('proposals').select('id').eq('opportunity_id', opportunityId)
  if (props.error) throw new Error(`deal delete guard: proposals: ${props.error.message}`)
  const proposalIds = ((props.data ?? []) as Array<{ id: string }>).map((p) => p.id)
  if (proposalIds.length) {
    const ap = await db.from('quote_approvals').select('id', { count: 'exact', head: true }).in('proposal_id', proposalIds)
    if (ap.error && ap.error.code !== '42P01' && ap.error.code !== 'PGRST205') throw new Error(`deal delete guard: approvals: ${ap.error.message}`)
    approvals = ap.error ? 0 : ap.count ?? 0
  }

  return {
    status: (opp as { status?: string | null }).status ?? null,
    contracts: contracts.count ?? 0,
    jobs: jobIds.length,
    payments,
    invoices,
    approvals,
  }
}

/** Who may delete a deal: admins and owners (role slugs) and super admins. ONE check for the button and the route. */
export function canDeleteDeal(profile: { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined): boolean {
  if (!profile) return false
  return isOrgSuperuserRoleSlug(profile.role) || isSuperAdmin(profile)
}

export type GuardedDealDelete = { outcome: 'deleted' } | { outcome: 'not_found' } | { outcome: 'blocked'; message: string } | { outcome: 'unavailable' }

/** Delete through the one-transaction SQL function. 'unavailable' = the migration is not applied yet (the caller uses the app-side path). Throws on any other failure. */
export async function deleteDealGuarded(admin: SupabaseClient, orgId: string, opportunityId: string): Promise<GuardedDealDelete> {
  const { data, error } = await admin.rpc('delete_deal_guarded', { p_org: orgId, p_opportunity: opportunityId })
  if (error) {
    if (error.code === '42883' || error.code === 'PGRST202') return { outcome: 'unavailable' }
    throw new Error(`deal delete: ${error.message}`)
  }
  const r = (data ?? {}) as { found?: boolean; deleted?: boolean; status?: string | null; contracts?: number; jobs?: number; payments?: number; invoices?: number; approvals?: number }
  if (!r.found) return { outcome: 'not_found' }
  if (r.deleted) return { outcome: 'deleted' }
  const message = dealDeleteBlock({ status: r.status ?? null, contracts: r.contracts ?? 0, jobs: r.jobs ?? 0, payments: r.payments ?? 0, invoices: r.invoices ?? 0, approvals: r.approvals ?? 0 })
  return { outcome: 'blocked', message: message ?? 'This deal cannot be deleted.' }
}
