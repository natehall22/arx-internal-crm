/**
 * Today, across every house: draws the bank has had for more than a few days, and money approved that is not billed (no invoice, or
 * one never sent). One list of Today's own kind (lib/needs-doing.ts), for people who bill, while the company uses the funding plan.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { formatPrice } from '@/lib/format'
import { listCap } from '@/lib/list-cap'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { Queue } from '@/lib/today'

/** Asked for this many days ago or longer, with no answer = worth a call. */
export const DRAW_WAIT_DAYS = 4
const TITLE = 'Bank draws to follow up'
const daysFrom = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

type Row = {
  id: string; job_id: string; label: string; amount_cents: number; held_cents: number | null; asked_on: string; approved_on: string | null
  payer: { name: string } | Array<{ name: string }> | null
  job: JobRef | JobRef[] | null
}
type JobRef = { job_number: string | null; address_text: string | null; status: string; customer: { name: string | null } | Array<{ name: string | null }> | null }

export async function loadDrawsQueue(admin: SupabaseClient, orgId: string, now = new Date()): Promise<Queue> {
  const none: Queue = { id: 'draws-waiting', title: TITLE, count: 0, items: [], empty: 'No bank draws to follow up.' }
  const db = orgDb(admin, orgId)
  // Asked on its own first: before the migration the joined read below fails with a "no relationship" error, not "no table".
  const probe = await db.from('job_funding_lines').select('id').limit(1)
  if (isMissingTable(probe.error)) return none
  const { data, error } = await db
    .from('job_funding_lines')
    .select('id, job_id, label, amount_cents, held_cents, asked_on, approved_on, payer:job_funding_payers!job_funding_lines_payer_id_fkey(name), job:production_jobs(job_number, address_text, status, customer:customers(name))')
    .is('removed_at', null)
    .not('asked_on', 'is', null)
    .order('asked_on')
    .order('id')
    .limit(1000)
  if (error) throw new Error(`draws to follow up: ${error.message}`)
  const today = await orgTodayYmd(admin, orgId, now)
  const rows = ((data ?? []) as Row[]).filter((r) => one(r.job) && one(r.job)!.status !== 'cancelled')
  const approved = rows.filter((r) => r.approved_on)
  // Approved and really billed = its live invoice has been sent. A draft nobody sent is still money not asked for.
  const sent = new Set<string>()
  for (let i = 0; i < approved.length; i += 200) {
    const { data: invs, error: invError } = await db.from('job_invoices').select('funding_line_id').in('funding_line_id', approved.slice(i, i + 200).map((r) => r.id)).not('status', 'in', '(void,draft)')
    if (invError) throw new Error(`draws to follow up: invoices: ${invError.message}`)
    for (const v of (invs ?? []) as Array<{ funding_line_id: string }>) sent.add(v.funding_line_id)
  }
  const due = rows.filter((r) => (r.approved_on ? !sent.has(r.id) : daysFrom(r.asked_on, today) >= DRAW_WAIT_DAYS))
  // Money already approved comes first: it only waits on us.
  due.sort((a, b) => Number(!!b.approved_on) - Number(!!a.approved_on) || (a.approved_on ?? a.asked_on).localeCompare(b.approved_on ?? b.asked_on))
  return {
    ...none,
    count: due.length,
    items: due.slice(0, listCap(8)).map((r) => {
      const job = one(r.job)!
      const payer = one(r.payer)?.name ?? 'The bank'
      const days = daysFrom(r.approved_on ?? r.asked_on, today)
      const ago = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
      // Asked for = the whole amount, as everywhere; approved = what is left to bill.
      const net = formatPrice((r.approved_on ? r.amount_cents - (r.held_cents ?? 0) : r.amount_cents) / 100)
      const note = `${net} · ${r.approved_on ? `approved ${ago}, not billed` : `asked ${ago}, no answer`}`
      return { id: r.id, title: `${one(job.customer)?.name ?? job.address_text ?? 'Job'}, ${r.label}`, detail: `${payer} · ${note}`, href: `/ops/jobs/${r.job_id}?tab=money#funding-section`, ref: job.job_number ? `Job ${job.job_number}` : 'Job', note, jobId: r.job_id }
    }),
  }
}
