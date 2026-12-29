/** Today, across every job: vendor bills late or due within a week and not paid (lib/needs-doing.ts), for people who see invoice money. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatPrice } from '@/lib/format'
import { listCap } from '@/lib/list-cap'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'
import { isMissingFunctionNamed } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { Queue } from '@/lib/today'
import { BILL_DUE_SOON_DAYS } from '@/lib/trade-bills'
import { loadDraws } from '@/lib/trade-bills-draws'
import { billsPageReady } from '@/lib/trade-bills-ready'

export const BILLS_DUE_TITLE = 'Supplier bills due'

type Row = { id: string; job_id: string; job_number: string | null; address_text: string | null; customer_name: string | null; vendor_name: string | null; bill_number: string | null; due_date: string; open_cents: number; ok_to_pay: boolean; waits_on_draw: boolean }

/** Of these bills, the ones whose draw is still to come: not paid, not taken off the plan (lib/trade-bills-draws.ts). */
async function stillWaiting(admin: SupabaseClient, orgId: string, rows: readonly Row[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set()
  const { data, error } = await orgDb(admin, orgId).from('purchase_order_bills').select('id, job_id, waits_on_line_id').in('id', rows.map((r) => r.id))
  if (error) throw new Error(`bills due: ${error.message}`)
  const bills = (data ?? []) as Array<{ id: string; job_id: string; waits_on_line_id: string | null }>
  const jobs = Array.from(new Set(bills.map((b) => b.job_id)))
  const plans = new Map(await Promise.all(jobs.map(async (job) => [job, await loadDraws(admin, orgId, job)] as const)))
  return new Set(bills.filter((b) => b.waits_on_line_id && plans.get(b.job_id)?.get(b.waits_on_line_id)?.over === null).map((b) => b.id))
}

export async function loadBillsDueQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Queue> {
  const none: Queue = { id: 'bills-due', title: BILLS_DUE_TITLE, count: 0, items: [], empty: 'No supplier bills due this week.' }
  const today = await orgTodayYmd(admin, orgId, now)
  const { data, error } = await admin.rpc('vendor_bills_due', { p_org: orgId, p_through: addDaysYmd(today, BILL_DUE_SOON_DAYS) })
  if (isMissingFunctionNamed(error, 'vendor_bills_due')) return none
  if (error) throw new Error(`bills due: ${error.message}`)
  const rows = (data ?? []) as Row[]
  const shown = rows.slice(0, listCap(8))
  // Each line opens its bill on the Supplier bills page; before that page's database update, on its job.
  const page = rows.length > 0 && (await billsPageReady(admin, orgId))
  const waiting = await stillWaiting(admin, orgId, shown.filter((r) => r.waits_on_draw))
  return {
    ...none,
    count: rows.length,
    items: shown.map((r) => {
      const days = daysBetweenYmd(today, r.due_date)
      const when = days < 0 ? `${-days} ${days === -1 ? 'day' : 'days'} late` : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`
      const note = [formatPrice(r.open_cents / 100), when, r.ok_to_pay ? 'OK to pay' : 'not OK to pay yet', waiting.has(r.id) ? 'waits on a draw' : null].filter(Boolean).join(' · ')
      const who = r.customer_name ?? r.address_text ?? 'Job'
      return { id: r.id, title: `${r.vendor_name ?? 'Vendor'}${r.bill_number ? ` #${r.bill_number}` : ''}, ${who}`, detail: note, href: page ? `/ops/bills?bill=${r.id}` : `/ops/jobs/${r.job_id}?tab=money#job-bills`, ref: r.job_number ? `Job ${r.job_number}` : 'Job', note, jobId: r.job_id }
    }),
  }
}
