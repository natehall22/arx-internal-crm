/**
 * The Supplier bills page: every live bill of the company this person may see, on a job or on a visit's order. Server only, reads only.
 * The rows come from one database function (`vendor_bill_list`, migration 202612290520); who sees which is `mayOpenBills` and the work
 * categories, the same as the Bills card on a job.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { sendsBills, type BillRow } from '@/lib/bill-entry'
import { filterByCustomerScope, inScopeJobIds, recordScopeOf, seesEveryRecord } from '@/lib/category-scope'
import { ilikeContains } from '@/lib/postgrest-quote'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { sortBills } from '@/lib/trade-bills'
import { billsDoor, type BillsProfile } from '@/lib/trade-bills-db'
import { loadBillsGoTo } from '@/lib/bills-go-to'
import { loadBillsInBooks } from '@/lib/quickbooks/bill-state'
import { billsPageReady } from '@/lib/trade-bills-ready'
import type { User } from '@/lib/types/database'

type Row = {
  id: string; vendor_id: string; vendor_name: string | null; bill_number: string | null; bill_date: string | null; due_date: string | null; amount: number; held_amount: number; settled: number; is_credit: boolean; ok_to_pay: boolean; waits_on_draw: boolean
  job_id: string | null; job_number: string | null; job_customer_id: string | null; job_customer: string | null; job_address: string | null; visit_id: string | null; visit_number: string | null; visit_customer_id: string | null; visit_customer: string | null
}
const cents = (v: unknown): number => Math.round((Number(v) || 0) * 100)

export type BillsPage = { ready: false } | { ready: true; today: string; canEdit: boolean; bills: BillRow[]; /** Paid list only: there are older ones; search finds them. */ more: boolean }
/** Paid bills shown at once, newest first; the search looks through all of them. */
export const PAID_AT_ONCE = 100

/** Only the bills of jobs and visits in this person's work categories. No limit: the same rows, no query. */
async function inScope(admin: SupabaseClient, profile: BillsProfile, rows: Row[]): Promise<Row[]> {
  const scope = recordScopeOf(profile as User)
  if (seesEveryRecord(scope)) return rows
  const jobs = Array.from(new Map(rows.filter((r) => r.job_id).map((r) => [r.job_id as string, { id: r.job_id as string, customer_id: r.job_customer_id }])).values())
  const ok = await inScopeJobIds(admin, profile.org_id, scope, jobs)
  const visits = new Set((await filterByCustomerScope(admin, profile.org_id, scope, rows.filter((r) => !r.job_id), (r) => r.visit_customer_id)).map((r) => r.id))
  return rows.filter((r) => (r.job_id ? ok.has(r.job_id) : visits.has(r.id)))
}

export async function loadBillsPage(admin: SupabaseClient, profile: BillsProfile, want: { paid?: boolean; search?: string | null } = {}): Promise<{ ok: true; page: BillsPage } | { ok: false; status: number; error: string }> {
  const door = await billsDoor(admin, profile)
  if (!door.ok) return door
  const orgId = profile.org_id
  if (!(await billsPageReady(admin, orgId))) return { ok: true, page: { ready: false } }
  const today = await orgTodayYmd(admin, orgId)
  const list = () => admin.rpc('vendor_bill_list', { p_org: orgId, p_paid: want.paid === true })
  let rows: Row[]
  let more = false
  if (want.paid) {
    let q = list()
    for (const w of (want.search ?? '').replace(/[$#]/g, '').split(/\s+/).filter(Boolean).slice(0, 5)) {
      const like = ilikeContains(w)
      const dollars = Number(w.replace(/,/g, ''))
      q = q.or([...['vendor_name', 'bill_number', 'job_number', 'job_customer', 'job_address', 'visit_number', 'visit_customer'].map((c) => `${c}.ilike.${like}`), ...(/^[\d,]+(\.\d{1,2})?$/.test(w) ? [`amount.eq.${dollars}`] : [])].join(','))
    }
    const { data, error } = await q.order('bill_date', { ascending: false, nullsFirst: false }).order('id').limit(PAID_AT_ONCE + 1)
    if (error) throw new Error(`supplier bills: ${error.message}`)
    more = (data ?? []).length > PAID_AT_ONCE
    rows = ((data ?? []) as Row[]).slice(0, PAID_AT_ONCE)
  } else {
    rows = await fetchSupabaseAllPages<Row>((from, to) => list().order('created_at').order('id').range(from, to))
  }
  const mine = await inScope(admin, profile, rows)
  const goesTo = await loadBillsGoTo(admin, orgId)
  const books = sendsBills(goesTo) ? await loadBillsInBooks(admin, orgId, mine.map((r) => ({ id: r.id, billDate: r.bill_date })), goesTo.startDate) : null
  const bills = mine.map((r): BillRow => ({
    id: r.id, vendorId: r.vendor_id, vendorName: r.vendor_name ?? 'Supplier', billNumber: r.bill_number, billDate: r.bill_date, dueDate: r.due_date, isCredit: r.is_credit,
    amountCents: cents(r.amount), heldCents: cents(r.held_amount), settledCents: cents(r.settled), okToPay: r.ok_to_pay, quickBooks: books?.get(r.id) ?? null, waitsOnDraw: r.waits_on_draw,
    jobId: r.job_id, visitId: r.job_id ? null : r.visit_id, ref: r.job_id ? r.job_number : r.visit_number, customer: r.job_id ? r.job_customer : r.visit_customer, address: r.job_address,
  }))
  return { ok: true, page: { ready: true, today, canEdit: door.canEdit, bills: want.paid ? bills : sortBills(bills, today), more } }
}
