/** Where each supplier bill stands with QuickBooks, read from the sender's own records (`qb_links`, `integration_outbox`). Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { BillInBooks } from '@/lib/trade-bills'
import { selectIn } from '@/lib/supabase-fetch-all-pages'
import { orgDb } from '@/lib/supabase/org-db'

type Row = { entity_id: string; event_type: string; status: string; error_kind: string | null }

/**
 * sent = it is there · needs_you = it stopped and an owner has to look · waiting = it is in line, or the next run picks it up · not_sent = it
 * was left out (dated before the start date, or an owner skipped it).
 */
export async function loadBillsInBooks(admin: SupabaseClient, orgId: string, bills: ReadonlyArray<{ id: string; billDate: string | null }>, startDate: string | null): Promise<Map<string, BillInBooks>> {
  const db = orgDb(admin, orgId)
  const ids = bills.map((b) => b.id)
  const [links, rows] = await Promise.all([
    selectIn<{ crm_id: string }>(ids, (chunk, from, to) => db.from('qb_links').select('id, crm_id').eq('crm_table', 'purchase_order_bills').in('crm_id', chunk).order('id').range(from, to)),
    selectIn<Row>(ids, (chunk, from, to) => db.from('integration_outbox').select('id, entity_id, event_type, status, error_kind').eq('provider', 'quickbooks').eq('entity_table', 'purchase_order_bills').eq('event_type', 'bill.recorded').in('entity_id', chunk).order('id').range(from, to)),
  ])
  const there = new Set(links.map((l) => l.crm_id))
  const line = new Map(rows.map((r) => [r.entity_id, r]))
  return new Map(bills.map((b) => {
    const r = line.get(b.id)
    if (r?.error_kind === 'needs_you') return [b.id, 'needs_you']
    if (there.has(b.id)) return [b.id, 'sent']
    if (r ? r.status === 'skipped' : !b.billDate) return [b.id, 'not_sent']
    return [b.id, startDate && b.billDate && b.billDate < startDate ? 'not_sent' : 'waiting']
  }))
}
