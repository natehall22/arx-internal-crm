export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'

import PrintReportButton from '@/app/ops/jobs/[id]/measure/print/PrintReportButton'
import { PageHeader } from '@/components/ui/page-header'
import { requireAuth } from '@/lib/auth'
import { formatDateWeekday } from '@/lib/format'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { orgTodayYmd } from '@/lib/project-tools/org-today'
import { PRINT_WHEN_LABELS, loadPrintableTasks, parsePrintFilter, type PrintWhen } from '@/lib/reminder-print'
import { taskTimeLabel } from '@/lib/reminder-time'
import { canSeeAllReminders } from '@/lib/reminders'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveThreadViewer } from '@/lib/threads/viewer'

/**
 * Print tasks (reminders): the chosen filter (whose: mine / everyone I can see / one person; when: all open / overdue / due today /
 * this week) as a plain black-on-white list with a box to tick by hand. Every row goes through the reminder read rule; what a task
 * is about is named only when the viewer may open that record (lib/reminder-print.ts). The filter form and buttons do not print.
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
  const whoLabel = filter.who === 'mine' ? 'Mine' : filter.who === 'all' ? (seesAll ? 'Everyone' : 'All I can see') : personName
  const whoValue = filter.who === 'person' ? (filter.personId as string) : filter.who

  return (
    <main data-light-only className="mx-auto max-w-5xl bg-white px-4 py-6 text-[#111] print:max-w-none print:px-0 print:py-0">
      {/* The back link and the Print button stay on screen only. */}
      <PageHeader
        title={`Tasks — ${whoLabel} · ${PRINT_WHEN_LABELS[filter.when]}`}
        back={{ href: '/today', label: 'Today' }}
        actions={<span className="print:hidden"><PrintReportButton /></span>}
        className="pb-2 print:[&_a]:hidden"
      />
      <div className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-ui-sm font-semibold text-[#111]">
            Whose
            <select name="who" defaultValue={whoValue} className="min-h-tap rounded border border-[#555] bg-white px-2 text-base text-[#111]">
              <option value="mine">Mine</option>
              <option value="all">{seesAll ? 'Everyone' : 'All I can see'}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>{p.full_name ?? 'Unnamed'}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-ui-sm font-semibold text-[#111]">
            When
            <select name="when" defaultValue={filter.when} className="min-h-tap rounded border border-[#555] bg-white px-2 text-base text-[#111]">
              {(Object.keys(PRINT_WHEN_LABELS) as PrintWhen[]).map((w) => (
                <option key={w} value={w}>{PRINT_WHEN_LABELS[w]}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="min-h-tap rounded border border-[#111] bg-white px-4 text-base font-semibold text-[#111]">Show</button>
        </form>
      </div>
      <p className="mb-3 text-base text-[#111]">{formatDateWeekday(today)} · {rows.length} task{rows.length === 1 ? '' : 's'}{capped ? ' (first 500 — narrow the filter)' : ''}</p>

      {rows.length === 0 ? (
        <p className="text-base text-[#111]">No open tasks for this filter.</p>
      ) : (
        <table className="w-full border-collapse text-base text-[#111]">
          <thead>
            <tr className="border-b-2 border-[#111] text-left">
              <th scope="col" className="w-8 py-1 pr-2"><span className="sr-only">Done</span></th>
              <th scope="col" className="py-1 pr-3">Due</th>
              <th scope="col" className="py-1 pr-3">Task</th>
              <th scope="col" className="py-1 pr-3">About</th>
              <th scope="col" className="py-1">Who</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="break-inside-avoid border-b border-[#999] align-top">
                <td className="py-2 pr-2"><span aria-hidden="true" className="inline-block h-5 w-5 border-2 border-[#111]" /></td>
                <td className="whitespace-nowrap py-2 pr-3">
                  <span className="font-semibold">{formatDateWeekday(r.dueOn)}</span>
                  {r.dueOn < today ? <span className="block font-semibold">Overdue</span> : null}
                  <span className="block">{r.dueTime ? taskTimeLabel(r.dueTime, r.durationMinutes) : 'Any time'}</span>
                </td>
                <td className="break-words py-2 pr-3">{r.isPrivate ? <span className="font-semibold">Private · </span> : null}{r.body}</td>
                <td className="break-words py-2 pr-3">{r.about ?? ''}</td>
                <td className="py-2">{r.assigneeName ?? 'Someone'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  )
}
