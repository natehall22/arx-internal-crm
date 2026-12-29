/** Where a company's supplier bills go, by the same facts the QuickBooks worker goes by (lib/quickbooks/worker.ts). Server only. */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { BillsGoTo } from '@/lib/bill-entry'
import { loadOrgFeatures } from '@/lib/org-features'
import { loadConnection } from '@/lib/quickbooks/connection'
import { mappingReady, readQbSettings, salesTaxFrom } from '@/lib/quickbooks/mapping'

export async function loadBillsGoTo(admin: SupabaseClient, orgId: string): Promise<BillsGoTo> {
  const [features, conn, org] = await Promise.all([loadOrgFeatures(admin, orgId), loadConnection(admin, orgId), admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()])
  if (org.error) throw new Error(`bills go to: ${org.error.message}`)
  const raw = (org.data as { settings?: unknown } | null)?.settings
  const s = readQbSettings(raw)
  const none: BillsGoTo = { state: 'none', startDate: null }
  if (!features.quickbooks || !conn || conn.status === 'disconnected') return none
  const ready = mappingReady(s, salesTaxFrom(raw))
  // Off while the worker runs: its next run (about 10 minutes) closes the bill's line for good, unless an owner turns sending on first. Off while it
  // can't run: nothing has decided, so it may go later.
  if (!s.bills.enabled) return ready && conn.status === 'connected' ? { state: 'off', startDate: s.startDate } : none
  if (!ready) return { state: 'setup', startDate: s.startDate }
  return { state: conn.status === 'needs_reconnect' ? 'reconnect' : 'on', startDate: s.startDate }
}
