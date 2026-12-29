/** Today, across every house: vendor bills late or due within a week and not paid (lib/needs-doing.ts), for people who see invoice money. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatPrice } from '@/lib/format'
import { listCap } from '@/lib/list-cap'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { addDaysYmd, daysBetweenYmd } from '@/lib/service-plans'
import { isMissingFunctionNamed } from '@/lib/supabase/errors'
import type { Queue } from '@/lib/today'
import { BILL_DUE_SOON_DAYS } from '@/lib/trade-bills'

export const BILLS_DUE_TITLE = 'Vendor bills due'

type Row = { id: string; job_id: string; job_number: string | null; address_text: string | null; customer_name: string | null; vendor_name: string | null; bill_number: string | null; due_date: string; open_cents: number; ok_to_pay: boolean; waits_on_draw: boolean }

export async function loadBillsDueQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Queue> {
  const none: Queue = { id: 'bills-due', title: BILLS_DUE_TITLE, count: 0, items: [], empty: 'No vendor bills due this week.' }
  const today = await orgTodayYmd(admin, orgId, now)
  const { data, error } = await admin.rpc('vendor_bills_due', { p_org: orgId, p_through: addDaysYmd(today, BILL_DUE_SOON_DAYS) })
  if (isMissingFunctionNamed(error, 'vendor_bills_due')) return none
  if (error) throw new Error(`bills due: ${error.message}`)
  const rows = (data ?? []) as Row[]
  return {
    ...none,
    count: rows.length,
    items: rows.slice(0, listCap(8)).map((r) => {
      const days = daysBetweenYmd(today, r.due_date)
      const when = days < 0 ? `${-days} ${days === -1 ? 'day' : 'days'} late` : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`
      const note = [formatPrice(r.open_cents / 100), when, r.ok_to_pay ? 'OK to pay' : 'not OK’d yet', r.waits_on_draw ? 'waits on a draw' : null].filter(Boolean).join(' · ')
      const house = r.customer_name ?? r.address_text ?? 'Job'
      return { id: r.id, title: `${r.vendor_name ?? 'Vendor'}${r.bill_number ? ` #${r.bill_number}` : ''}, ${house}`, detail: note, href: `/ops/jobs/${r.job_id}?tab=money#job-bills`, ref: r.job_number ? `Job ${r.job_number}` : 'Job', note, jobId: r.job_id }
    }),
  }
}
