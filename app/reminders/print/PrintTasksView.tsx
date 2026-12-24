import PrintReportButton from '@/app/ops/jobs/[id]/measure/print/PrintReportButton'
import BackLink from '@/components/BackLink'
import { PageHeader } from '@/components/ui/page-header'
import { formatDateWeekday } from '@/lib/format'
import { NAV_SECTIONS } from '@/lib/nav-config'
import type { PrintRow } from '@/lib/reminder-print'
import { PRINT_WHEN_LABELS, type PrintWhen } from '@/lib/reminder-print-filter'
import { taskTimeLabel } from '@/lib/reminder-time'

import PrintFilterForm from './PrintFilterForm'

/** What the back button calls the page it returns to (the menu's own names). */
const PAGE_NAMES: Record<string, string> = Object.fromEntries(NAV_SECTIONS.flatMap((s) => [s, ...s.children].map((i) => [i.href, i.label])))

/** The sheet itself (the page loads the data; the phone harness renders it with sample rows). */
export default function PrintTasksView({ whoValue, whoLabel, allLabel, when, people, today, rows, capped }: {
  whoValue: string
  whoLabel: string
  allLabel: string
  when: PrintWhen
  people: Array<{ id: string; full_name: string | null }>
  today: string
  rows: PrintRow[]
  capped: boolean
}) {
  return (
    <main data-light-only className="mx-auto max-w-5xl bg-white px-4 py-6 text-[#111] print:max-w-none print:px-0 print:py-0">
      {/* The back button and the Print button stay on screen only. */}
      <BackLink
        href="/today"
        label="Today"
        previousLabels={PAGE_NAMES}
        className="mb-3 justify-center rounded-ui border-2 border-[#111] bg-white px-4 text-base text-[#111] hover:no-underline print:hidden"
      />
      <PageHeader
        title={`Tasks — ${whoLabel} · ${PRINT_WHEN_LABELS[when]}`}
        actions={<span className="print:hidden"><PrintReportButton /></span>}
        className="pb-2"
      />
      <PrintFilterForm key={`${whoValue}:${when}`} who={whoValue} when={when} allLabel={allLabel} people={people} />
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
