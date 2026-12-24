import type { SupabaseClient } from '@supabase/supabase-js'

import { oncePerRequest } from '@/lib/per-request'
import { orgTimeZone } from '@/lib/timezone'

/**
 * One company's time zone (`orgs.timezone`, validated). THE one reader (lib/cron-orgs.ts re-exports it).
 * Imports nothing server-only on purpose: client screens reach it through shared libs (job-cost-ledger → org-today), and
 * lib/cron-orgs pulls lib/auth (next/headers), which breaks the build there.
 */
export async function loadOrgTimeZone(admin: SupabaseClient, orgId: string): Promise<string> {
  return oncePerRequest(admin, `timezone|${orgId}`, async () => {
    const { data } = await admin.from('orgs').select('timezone').eq('id', orgId).maybeSingle()
    return orgTimeZone(data?.timezone)
  })
}
