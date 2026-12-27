/**
 * What the file's first screen shows beyond the file context: the money summary, the invoice rows and who is on the deal.
 * Server only. Money is read ONLY for someone who may see job billing and is not a field role; anyone else gets null, never zeros.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadJobInvoiceFacts } from '@/lib/job-invoice-tax'
import { tabsFor } from '@/lib/customer-file/access'
import type { FileContext } from '@/lib/customer-file/load'
import { moneyOf, type FileMoney, type InvoiceRow, type PaymentRow } from '@/lib/customer-file/records'
import { orgDb } from '@/lib/supabase/org-db'
import { isFieldRole } from '@/lib/threads/visibility'

export function seesFileMoney(ctx: Pick<FileContext, 'canViewJobBilling' | 'viewer'>): boolean {
  return ctx.canViewJobBilling && !isFieldRole(ctx.viewer)
}

/** Jobs on the list: the Job tab's own rule, asked for the customer's jobs, not only whether THIS deal has one yet. */
export function seesFileJobs(viewer: FileContext['viewer']): boolean {
  return tabsFor(viewer, { hasJob: true }).includes('job')
}

/** `money` null = not for this viewer; `failed` = it could not be read (say so, never show $0). */
export async function loadFileMoney(admin: SupabaseClient, ctx: Pick<FileContext, 'canViewJobBilling' | 'viewer' | 'records'>): Promise<{ money: FileMoney | null; invoices: InvoiceRow[]; failed: boolean }> {
  const jobs = ctx.records?.jobs ?? []
  if (!seesFileMoney(ctx) || jobs.length === 0) return { money: null, invoices: [], failed: false }
  const ids = jobs.map((j) => j.id)
  try {
    const [pay, facts, inv] = await Promise.all([
      // org-scope-ok: the job ids were loaded company-scoped by loadFile (job_payments has no org_id)
      admin.from('job_payments').select('job_id, amount_cents, funding_status').in('job_id', ids),
      loadJobInvoiceFacts(admin, ids),
      // org-scope-ok: same company-scoped job ids; job_invoices.org_id only after migration 202611100040
      admin.from('job_invoices').select('id, job_id, invoice_number, status, total_cents, created_at').in('job_id', ids).order('created_at', { ascending: false }).limit(500),
    ])
    if (pay.error || inv.error) throw new Error((pay.error ?? inv.error)!.message)
    return { money: moneyOf(jobs, (pay.data ?? []) as PaymentRow[], facts), invoices: ((inv.data ?? []) as InvoiceRow[]).filter((v) => v.status !== 'void'), failed: false }
  } catch (e) {
    console.error('[customer-file] money read failed', e)
    return { money: null, invoices: [], failed: true }
  }
}

/** Names for the deal's closer and setter (none set = no read). */
export async function loadDealPeople(admin: SupabaseClient, orgId: string, deal: { owner_user_id: string | null; setter_user_id: string | null }): Promise<{ closer: string | null; setter: string | null }> {
  const ids = [deal.owner_user_id, deal.setter_user_id].filter((x): x is string => !!x)
  if (!ids.length) return { closer: null, setter: null }
  const { data } = await orgDb(admin, orgId).from('users').select('id, full_name').in('id', ids)
  const name = (id: string | null) => ((data ?? []) as Array<{ id: string; full_name: string | null }>).find((u) => u.id === id)?.full_name ?? null
  return { closer: name(deal.owner_user_id), setter: name(deal.setter_user_id) }
}
