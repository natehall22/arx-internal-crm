/** Server read for visitDone (lib/customer-file/stage.ts): has an appointment on this deal been completed? Company-scoped. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

export async function loadInspectionCompleted(admin: SupabaseClient, orgId: string, dealId: string): Promise<boolean> {
  const { count, error } = await orgDb(admin, orgId)
    .from('scheduled_appointments')
    .select('id', { count: 'exact', head: true })
    .eq('opportunity_id', dealId)
    .eq('status', 'completed')
  if (error) return false // a failed read only means the stepper falls back to the outcome / quote facts
  return (count ?? 0) > 0
}
