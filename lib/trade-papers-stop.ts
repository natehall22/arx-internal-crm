/**
 * The owner's "don't schedule a crew with out-of-date papers" setting, asked of a person putting a crew on a job's trade: the staff
 * scheduling door, the office's "Not ready, roll" and the AI preview all ask this. A crew's phone roll and the nightly carry-over never do.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadTradeWithJob } from '@/lib/job-trade-calendar'
import { undoesLastScheduleChange } from '@/lib/job-changes'
import { isNewWork, lastWorkDay } from '@/lib/trade-papers'
import { papersRefusal } from '@/lib/trade-papers-db'

export async function papersStop(
  admin: SupabaseClient,
  orgId: string,
  input: { workOrderId: string; subId: string | null; scheduledDate?: string | null; installDays?: number | null },
  now: Date = new Date()
): Promise<{ status: number; error: string } | null> {
  const { subId } = input
  if (!subId) return null
  const no = await papersRefusal(admin, orgId, subId, async () => {
    const loaded = await loadTradeWithJob(admin, orgId, input.workOrderId)
    const trade = loaded?.trade
    const day = input.scheduledDate ?? trade?.scheduled_date
    if (!loaded || !trade || !day) return null
    const days = input.installDays ?? trade.install_days
    if (!isNewWork({ crew: trade.assigned_sub_id, day: trade.scheduled_date, days: trade.install_days }, { crew: subId, day, days })) return null
    // Putting back a change made moments ago is an Undo: the work was already on the schedule that way.
    if (await undoesLastScheduleChange(admin, orgId, loaded.job.id, trade, { subId, day, days }, now)) return null
    return lastWorkDay(day, days)
  })
  return no ? { status: no.status, error: no.error } : null
}
