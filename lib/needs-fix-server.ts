/**
 * Is it still broken? The ONE answer for a job's "Fix it" spots (lib/needs-fix.ts), and the names Today's list shows. Each key is
 * answered by the rule that put it on Today: data health (lib/data-health.ts, shaped for the viewer), the job queue rules
 * (lib/job-queue-rules.ts + lib/job-collection), the unpaid list and the crew-not-done list. Read-only. A failed read THROWS:
 * it must never look like "fixed".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { categoryScopeOf, jobHiddenFrom } from '@/lib/category-scope'
import { healthForFeatures, loadDataHealth, needsYouAudience, shapeNeedsYou } from '@/lib/data-health'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { loadJobCostLedger, ledgerSummaryFor } from '@/lib/job-cost-ledger'
import { invoiceDaysOverdue } from '@/lib/payment-terms'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { jobCollections } from '@/lib/job-collection-db'
import { loadMaterialsNeed, loadMaterialsPolicy } from '@/lib/job-materials-need'
import { jobHasMaterialsStep } from '@/lib/job-materials-state'
import { AWAITING_PAYMENT_STATUS, isInstallPastDue, isJobAwaitingMaterials, isJobToSchedule, jobHasNothingToCollect } from '@/lib/job-queue-rules'
import { canFix, isFixKey, type FixCaps, type FixKey, type JobFixState } from '@/lib/needs-fix'
import { resolveOpsAccess } from '@/lib/ops-access'
import { loadOrgFeatures } from '@/lib/org-features'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { withEveryRow } from '@/lib/list-cap'
import { loadUnpaidInvoices } from '@/lib/service-billing-db'
import { orgDb } from '@/lib/supabase/org-db'
import { loadCrewNotDoneQueue } from '@/lib/today'

type Viewer = Parameters<typeof callerCanAccessJobBilling>[1] & { id: string; org_id: string; role: string; is_super_admin?: boolean | null; active?: boolean | null }

export async function loadFixCaps(admin: SupabaseClient, userId: string, profile: Viewer): Promise<FixCaps & { canJobBoard: boolean }> {
  const [ops, billing] = await Promise.all([resolveOpsAccess(admin, userId, profile as never), callerCanAccessJobBilling(admin, profile)])
  return { edit: ops.canEditJobs, billing, canJobBoard: ops.canJobBoard }
}

/** Data-health codes an ops viewer is never checked for are the owner's (money, sale credit); see shapeNeedsYou. */
const OPS_HEALTH: FixKey[] = ['materials_not_ordered', 'permit_pending', 'permit_reinspect', 'permit_result', 'permit_expiring', 'crews_done_job_open', 'crew_past_due', 'trade_done_no_photos', 'completed_no_costs']
const OWNER_HEALTH: FixKey[] = ['collected_but_short', 'paid_not_marked_collected', 'no_closer', 'no_setter', 'self_gen_setter_conflict', 'no_signed_contract', 'missing_commission_base', 'commission_base_mismatch', 'sale_amount_mismatch', 'no_deal_linked']
const QUEUE_KEYS: FixKey[] = ['no_install_date', 'install_past_due', 'materials_to_order', 'awaiting_payment', 'invoice_overdue', 'crew_not_done']

/** null = not this viewer's to see (no job board, another company's job, outside their categories). */
export async function loadJobFixState(admin: SupabaseClient, userId: string, profile: Viewer, jobId: string, now = new Date(), /** The key in the address. */ asked?: string | null): Promise<JobFixState | null> {
  const caps = await loadFixCaps(admin, userId, profile)
  const audience = needsYouAudience(profile, caps.canJobBoard)
  if (audience === 'none') return null
  const orgId = profile.org_id
  const { data: job, error } = await orgDb(admin, orgId).from('production_jobs').select('id, status, scheduled_date, materials_status, customer_id').eq('id', jobId).maybeSingle()
  if (error) throw error
  if (!job) return null
  const row = job as unknown as { id: string; status: string; scheduled_date: string | null; materials_status: string | null; customer_id: string | null }
  if (await jobHiddenFrom(admin, profile as never, jobId)) return null

  const checked = [...QUEUE_KEYS, ...OPS_HEALTH, ...(audience === 'owner' ? OWNER_HEALTH : [])].filter((k) => canFix(k, caps))
  // Cost approval (Job profit's "unreviewed"): payroll admins, on any job, a cancelled one too. Only when that link was followed:
  // it is not a Needs you item, so another "Fix it" link must neither ring the cost lines nor fail with their read.
  const review: FixKey[] = asked === 'unreviewed_costs' && isPayrollAdminRole(profile.role) && (await loadOrgFeatures(admin, orgId)).jobCosts ? ['unreviewed_costs'] : []
  const unreviewed: FixKey[] = review.length && ledgerSummaryFor(await loadJobCostLedger(admin, orgId, [jobId]), jobId).hasUnreviewed ? review : []
  if (row.status === 'cancelled') return { open: unreviewed, checked: [...checked, ...review] }

  const wants = (k: FixKey) => checked.includes(k)
  const today = await orgTodayYmd(admin, orgId, now)
  const [report, collection, materialsStep, unpaid, crewNotDone] = await Promise.all([
    Promise.all([loadDataHealth(admin, orgId, { jobIds: [jobId], now }), loadOrgFeatures(admin, orgId)]).then(([r, f]) => healthForFeatures(r, f)),
    row.status === AWAITING_PAYMENT_STATUS && wants('awaiting_payment') ? jobCollections(admin, orgId, [jobId]).then((m) => m.get(jobId) ?? null) : null,
    isJobAwaitingMaterials(row) ? loadMaterialsPolicy(admin, orgId).then(async (policy) => policy === 'off' ? false : policy !== 'per_job' || jobHasMaterialsStep(await loadMaterialsNeed(admin, orgId, [row as never]), jobId)) : false,
    // A job with no customer on it: its own id stands in (it matches no customer), so only the job's invoices come back.
    wants('invoice_overdue') ? loadUnpaidInvoices(admin, orgId, { customerId: row.customer_id ?? jobId, jobIds: [jobId] }) : null,
    // Every row, not the page's first few: this job's crew line may be past the cut.
    wants('crew_not_done') ? withEveryRow(() => loadCrewNotDoneQueue(admin, orgId, now)) : null,
  ])

  const open = new Set<FixKey>()
  const shaped = shapeNeedsYou(report, audience)
  for (const p of shaped?.jobs.find((j) => j.jobId === jobId)?.problems ?? []) if (isFixKey(p.code)) open.add(p.code)
  if (isJobToSchedule(row)) open.add('no_install_date')
  if (isInstallPastDue(row, today)) open.add('install_past_due')
  if (materialsStep) open.add('materials_to_order')
  if (row.status === AWAITING_PAYMENT_STATUS && wants('awaiting_payment') && !(collection && (collection.paidInFull || jobHasNothingToCollect(collection)))) open.add('awaiting_payment')
  const lateInvoices = (unpaid?.rows ?? []).filter((r) => r.jobId === jobId && invoiceDaysOverdue(r.dueAt, today, r.balanceCents) > 0).map((r) => r.id)
  if (lateInvoices.length) open.add('invoice_overdue')
  const notDone = (crewNotDone?.items ?? []).filter((i) => i.href === `/ops/jobs/${jobId}`).map((i) => i.id)
  if (notDone.length) open.add('crew_not_done')
  const items: JobFixState['items'] = {}
  if (lateInvoices.length) items.invoice_overdue = lateInvoices
  if (notDone.length) items.crew_not_done = notDone
  // The exact crew lines behind data health's two crew rules.
  for (const k of ['crew_past_due', 'trade_done_no_photos'] as const) {
    const ids = (shaped?.jobs.find((j) => j.jobId === jobId)?.problems ?? []).flatMap((p) => (p.code === k && p.itemId ? [p.itemId] : []))
    if (ids.length) items[k] = ids
  }
  return { open: [...checked.filter((k) => open.has(k)), ...unreviewed], checked: [...checked, ...review], items }
}

/** Job id → the customer's name, for Today's sentences. A failed read is no names (the job number shows). */
export async function loadJobNames(admin: SupabaseClient, orgId: string, jobIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const ids = Array.from(new Set(jobIds)).slice(0, 300)
  if (ids.length === 0) return out
  const { data, error } = await orgDb(admin, orgId).from('production_jobs').select('id, customer:customers(name)').in('id', ids)
  if (error) return out
  for (const r of (data ?? []) as unknown as Array<{ id: string; customer: { name?: string | null } | { name?: string | null }[] | null }>) {
    const name = (Array.isArray(r.customer) ? r.customer[0] : r.customer)?.name?.trim()
    if (name) out.set(r.id, name)
  }
  return out
}
