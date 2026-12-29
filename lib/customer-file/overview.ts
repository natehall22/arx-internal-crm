/**
 * What the file's first screen shows beyond the file context: the money summary, the invoice rows and who is on the deal.
 * Server only. Money is read ONLY for someone who may see job billing and is not a field role; anyone else gets null, never zeros.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { jobsPaidByOthers, outsidePayers } from '@/lib/funding/invoice-payer'
import { chunks } from '@/lib/id-chunks'
import { computeInvoiceOwed, isOpenInvoiceStatus, loadAppliedCents } from '@/lib/invoice-balance'
import { loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { tabsFor } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { moneyOf, type FileMoney, type InvoiceRow, type PaymentRow } from '@/lib/customer-file/records'
import type { JobCollection } from '@/lib/job-collection'
import { orgDb } from '@/lib/supabase/org-db'
import { dealCreditIds } from '@/lib/sale-credit-words'
import { isFieldRole } from '@/lib/threads/visibility'

export function seesFileMoney(ctx: Pick<FileContext, 'canViewJobBilling' | 'viewer'>): boolean {
  return ctx.canViewJobBilling && !isFieldRole(ctx.viewer)
}

/** Jobs on the list: the Job tab's own rule, asked for the customer's jobs, not only whether THIS deal has one yet. */
export function seesFileJobs(viewer: FileContext['viewer']): boolean {
  return tabsFor(viewer, { hasJob: true }).includes('job')
}

/**
 * `money` null = not for this viewer (or nothing to bill); `failed` = it could not be read (say so, never show $0).
 * `service` = the viewer may also see the customer's invoices with no job (recurring / one-off service billing). One
 * job_invoices read covers both kinds; what a job owes is THE paid-in-full rule, what a no-job invoice owes is THE invoice
 * balance rule (lib/invoice-balance.ts), counted as Billing → All invoices counts it.
 */
export async function loadFileMoney(admin: SupabaseClient, ctx: Pick<FileContext, 'canViewJobBilling' | 'viewer' | 'records' | 'customer'>, opts: { service?: boolean } = {}): Promise<{ money: FileMoney | null; invoices: InvoiceRow[]; failed: boolean }> {
  const none = { money: null, invoices: [], failed: false }
  const jobs = ctx.records?.jobs ?? []
  if (!seesFileMoney(ctx) || (jobs.length === 0 && !opts.service)) return none
  const ids = jobs.map((j) => j.id)
  try {
    // Job ids go in groups of 200 (a builder has many lot jobs); the invoices with no job are read with the first group.
    const groups = chunks(ids, 200)
    const invoiceQuery = (group: string[], first: boolean) => {
      const q = orgDb(admin, ctx.viewer.orgId).from('job_invoices').select('*')
      if (!opts.service || !first) return q.in('job_id', group)
      return group.length ? q.or(`and(customer_id.eq.${ctx.customer.id},job_id.is.null),job_id.in.(${group.join(',')})`) : q.eq('customer_id', ctx.customer.id).is('job_id', null)
    }
    const [pays, invs] = await Promise.all([
      // org-scope-ok: the job ids were loaded company-scoped by loadFile (job_payments has no org_id)
      Promise.all(groups.map((g) => admin.from('job_payments').select('job_id, amount_cents, funding_status').in('job_id', g))),
      Promise.all((groups.length ? groups : [[]]).map((g, i) => invoiceQuery(g, i === 0).order('created_at', { ascending: false }).limit(INVOICE_ROWS))),
    ])
    const failure = [...pays, ...invs].find((r) => r.error)?.error
    if (failure) throw new Error(failure.message)
    type Row = InvoiceRow & { paid_outside_cents?: number | null; due_at?: string | null; created_at: string; total_cents: number; status: string }
    const rows = invs.flatMap((r) => (r.data ?? []) as Row[])
    if (invs.length > 1) rows.sort((a, b) => b.created_at.localeCompare(a.created_at))
    const service = rows.filter((r) => !r.job_id && r.status !== 'draft' && r.status !== 'void')
    const open = rows.filter((r) => r.job_id && isOpenInvoiceStatus(r.status))
    const [facts, applied] = await Promise.all([
      // A full page may not be all of them: the facts then read their own.
      loadJobInvoiceFacts(admin, ids, invs.every((r) => (r.data?.length ?? 0) < INVOICE_ROWS) ? { invoices: rows, jobs } : undefined),
      loadAppliedCents(admin, [...service, ...open].map((r) => r.id)),
    ])
    const collections = new Map<string, JobCollection>()
    const money = moneyOf(jobs, pays.flatMap((r) => (r.data ?? []) as PaymentRow[]), facts, collections)
    // What each open invoice owes, by the one rule Billing uses: $0 after payments on its job is never "late".
    const owed = computeInvoiceOwed([...service, ...open], applied, collections)
    for (const r of open) r.owed_cents = owed.get(r.id)?.balanceCents
    // A house a bank or an investor pays part of: this customer owes only their own open invoices, never the bank's draws.
    const byOthers = await jobsPaidByOthers(admin, ctx.viewer.orgId, ids)
    if (byOthers.size > 0) {
      const banks = await outsidePayers(admin, ctx.viewer.orgId, open.map((r) => r.id))
      for (const r of open) if (banks.has(r.id)) r.billed_to = banks.get(r.id)!.name
      for (const j of jobs) {
        const c = collections.get(j.id)
        if (!byOthers.has(j.id) || !money.owingJobIds.includes(j.id) || !c) continue
        const theirs = open.filter((r) => r.job_id === j.id && !r.billed_to).reduce((t, r) => t + (r.owed_cents ?? 0), 0)
        money.owedCents += theirs - c.remainingCents
        if (theirs <= 0) money.owingJobIds = money.owingJobIds.filter((id) => id !== j.id)
      }
    }
    for (const r of service) {
      const balance = isOpenInvoiceStatus(r.status) ? owed.get(r.id)?.balanceCents ?? 0 : 0
      if (isOpenInvoiceStatus(r.status)) r.owed_cents = balance
      money.invoices += 1
      money.totalCents += r.total_cents
      money.owedCents += balance
      money.paidCents += Math.max(0, r.total_cents - balance)
    }
    return { money: jobs.length === 0 && money.invoices === 0 ? null : money, invoices: rows, failed: false }
  } catch (e) {
    console.error('[customer-file] money read failed', e)
    return { money: null, invoices: [], failed: true }
  }
}

const INVOICE_ROWS = 1000

/**
 * Names for the deal's closer and setter, by the Sales tab's rule for this company type (lib/sale-credit-words.ts `dealCreditIds`). Field roles are
 * not told who is on a deal: no read.
 */
export async function loadDealPeople(admin: SupabaseClient, viewer: FileContext['viewer'], companyType: string, deal: { lead_id: string | null; owner_user_id: string | null; setter_user_id: string | null }): Promise<{ closer: string | null; setter: string | null }> {
  const none = { closer: null, setter: null }
  if (isFieldRole(viewer)) return none
  const db = orgDb(admin, viewer.orgId)
  // Only the roofing rule reads the lead.
  const lead = companyType === 'roofing' && deal.lead_id ? ((await db.from('leads').select('closer_user_id, owner_user_id').eq('id', deal.lead_id).maybeSingle()).data as { closer_user_id: string | null; owner_user_id: string | null } | null) : null
  const { closerId, setterId } = dealCreditIds(companyType, deal, lead)
  const ids = [closerId, setterId].filter((x): x is string => !!x)
  if (!ids.length) return none
  const { data } = await db.from('users').select('id, full_name').in('id', ids)
  const name = (id: string | null) => ((data ?? []) as Array<{ id: string; full_name: string | null }>).find((u) => u.id === id)?.full_name ?? null
  return { closer: name(closerId), setter: name(setterId) }
}
