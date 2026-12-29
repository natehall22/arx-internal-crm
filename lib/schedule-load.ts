/**
 * The Schedule's one reader, client-safe (moved out of components/schedule/schedule-kit.tsx so the weather card can use it without
 * the boards): the screens' own APIs, which apply the viewer's permission and work categories. No loader of its own.
 */
import type { DayVisitRow, QueueTradeRow, ScheduledTradeRow } from '@/lib/dispatch'
import type { CrewPapers } from '@/lib/trade-papers'

export type ScheduleCrew = { id: string; name: string; services: string[]; phone: string | null; schedulingEmail: string | null; /** Send schedule can email them (`crewSendEmail`). */ canEmail?: boolean; /** Paper dates (switch `tradePapers`). */ papers?: CrewPapers }
export type ScheduledRow = ScheduledTradeRow & { roll_count?: number; can_roll?: boolean; job_status?: string }
export type QueueRow = QueueTradeRow & { sold_at?: string | null }
export type ScheduleData = {
  start: string
  end: string
  crews: ScheduleCrew[]
  scheduled: ScheduledRow[]
  queue: QueueRow[]
  visits: DayVisitRow[]
  trades: Array<{ slug: string; label: string; active?: boolean }>
  rollEnabled: boolean
  moreVisits: boolean
  visitsFailed: boolean
  /** Company holidays in the range: day → name (lib/company-holidays.ts). */
  holidays: Record<string, string>
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error((body && body.error) || 'Couldn’t load the schedule')
  return body as T
}

/** Visits are paged (300 a page); a week or month reads up to four pages and says so when more exist. */
const VISIT_PAGES = 4

/** One read of a day range: crews, trade crews and the to-be-scheduled list (install-schedule), plus visits (service plans). */
export async function loadSchedule(start: string, end: string, visitsOn: boolean, opts: { /** Look only: neither route creates trade crews or visits. */ readOnly?: boolean } = {}): Promise<ScheduleData> {
  const ro = opts.readOnly ? '&readOnly=1' : ''
  const visitsRead = async () => {
    const out: DayVisitRow[] = []
    let more = false
    for (let page = 0; page < VISIT_PAGES; page++) {
      const r = await getJson<{ visits: DayVisitRow[]; hasMore?: boolean }>(`/api/ops/visits?from=${start}&to=${end}&offset=${out.length}${ro}`)
      out.push(...(r.visits ?? []))
      more = Boolean(r.hasMore)
      if (!more) break
    }
    return { visits: out, more, failed: false }
  }
  const [board, visits] = await Promise.all([
    getJson<{ subs: Array<{ id: string; company_name: string | null; services?: string[] | null; phone?: string | null; scheduling_email?: string | null; can_email?: boolean; papers?: CrewPapers }>; scheduled: ScheduledRow[]; unscheduled: QueueRow[]; orgTrades: ScheduleData['trades']; rollEnabled?: boolean; holidays?: Record<string, string> }>(`/api/ops/install-schedule?start=${start}&end=${end}${ro}`),
    visitsOn ? visitsRead().catch(() => ({ visits: [] as DayVisitRow[], more: false, failed: true })) : Promise.resolve({ visits: [] as DayVisitRow[], more: false, failed: false }),
  ])
  return {
    start,
    end,
    crews: (board.subs ?? []).map((s) => ({ id: s.id, name: s.company_name ?? 'Crew', services: Array.isArray(s.services) ? s.services : [], phone: s.phone ?? null, schedulingEmail: s.scheduling_email ?? null, canEmail: s.can_email, ...(s.papers ? { papers: s.papers } : {}) })),
    scheduled: board.scheduled ?? [],
    queue: board.unscheduled ?? [],
    visits: visits.visits,
    trades: board.orgTrades ?? [],
    rollEnabled: Boolean(board.rollEnabled),
    moreVisits: visits.more,
    visitsFailed: visits.failed,
    holidays: board.holidays ?? {},
  }
}
