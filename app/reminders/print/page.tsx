export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import { requireAuth } from '@/lib/auth'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { loadPrintableTasks, parsePrintFilter } from '@/lib/reminder-print'
import { canSeeAllReminders } from '@/lib/reminders'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'

import PrintTasksView from './PrintTasksView'

/**
 * Print tasks (reminders): the chosen filter (whose: mine / everyone I can see / one person; when: all open / overdue / due today /
 * this week) as a plain black-on-white list with a box to tick by hand. Every row goes through the reminder read rule; what a task
 * is about is named only when the viewer may open that record (lib/reminder-print.ts). A dropdown change applies at once and is kept in
 * the address (PrintFilterForm). The filter and buttons do not print.
 */
export default async function PrintTasksPage({ searchParams }: { searchParams?: { who?: string; when?: string } }) {
  const { profile } = await requireAuth()
  if (!(await isOrgFeatureOn(profile.org_id, 'reminders'))) redirect('/today')
  const admin = createServiceClient()
  const seesAll = canSeeAllReminders(profile)
  const filter = parsePrintFilter(searchParams ?? {})
  const [today, thread, peopleRes] = await Promise.all([
    orgTodayYmd(admin, profile.org_id),
    resolveThreadViewer(admin, profile),
    orgDb(admin, profile.org_id).from('users').select('id, full_name').eq('active', true).order('full_name'),
  ])
  const people = ((peopleRes.data ?? []) as Array<{ id: string; full_name: string | null }>).filter((p) => p.id !== profile.id)
  const { rows, capped } = await loadPrintableTasks(admin, profile.org_id, { id: profile.id, seesAll, thread }, filter, today)
  const personName = filter.personId ? (people.find((p) => p.id === filter.personId)?.full_name ?? 'Someone') : null
  const allLabel = seesAll ? 'Everyone' : 'All I can see'
  const whoLabel = filter.who === 'mine' ? 'Mine' : filter.who === 'all' ? allLabel : (personName as string)
  const whoValue = filter.who === 'person' ? (filter.personId as string) : filter.who

  return <PrintTasksView whoValue={whoValue} whoLabel={whoLabel} allLabel={allLabel} when={filter.when} people={people} today={today} rows={rows} capped={capped} />
}
