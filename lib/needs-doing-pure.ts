// Pure (client-safe) half of lib/needs-doing.ts: the item shape, the ranking, and Today's queues as one ranked list.
import type { Queue, QueueItem } from '@/lib/today'

export type NeedsSeverity = 'blocks_pay' | 'late' | 'today' | 'soon'
export const NEEDS_SEVERITY_ORDER: Record<NeedsSeverity, number> = { blocks_pay: 0, late: 1, today: 2, soon: 3 }

export type NeedsItem = {
  key: string
  kind: 'proposal' | 'invoice' | 'reminder' | 'queue' | 'failed'
  title: string
  detail: string
  ref: string
  severity: NeedsSeverity
  /** ONE action that already exists as a tap: open the record, or finish a reminder (reminderId). Never a new writer. */
  action?: { label: string; href?: string; reminderId?: string }
  source: string
  /** Today: the queue this row came from (its title). Group headings appear only when the list is long. */
  group?: string
  /** Today: the row's own detail from its queue (a note, a phone) and a reminder's "Make a visit" sheet start. */
  queueItem?: QueueItem
}

/** Sort rule for every Needs doing list: most urgent first, then the older due day, then the key (stable). */
export function sortNeeds(items: NeedsItem[]): NeedsItem[] {
  return [...items].sort((a, b) => NEEDS_SEVERITY_ORDER[a.severity] - NEEDS_SEVERITY_ORDER[b.severity] || a.key.localeCompare(b.key))
}


// ---------------------------------------------------------------------------------------------------------------------
// Today: the queues above as ONE ranked list. Same loaders, same gates (loadTodayQueues); this only gives each row a severity
// and a place in one list. A queue that could not load is one "couldn't load" row (never "all clear").
// ---------------------------------------------------------------------------------------------------------------------

/** How urgent a whole queue is. Queues not listed are "today". */
const QUEUE_SEVERITY: Record<string, NeedsSeverity> = {
  'commission-changes-waiting': 'blocks_pay',
  'open-shifts': 'blocks_pay',
  'payment-reversals': 'blocks_pay',
  'customer-messages-blocked': 'blocks_pay',
  'quickbooks-reconnect': 'blocks_pay',
  'quickbooks-stuck': 'blocks_pay',
  'unpaid-invoices': 'late',
  'unsigned-proposals': 'late',
  'leads-waiting': 'late',
  'skipped-visits': 'late',
  'carried-over-visits': 'late',
  'crew-not-done': 'late',
  'insurance-claims': 'late',
  'storm-hits': 'late',
  'all-reminders': 'soon',
  'checkups-due': 'soon',
}
const queueSeverity = (id: string): NeedsSeverity => QUEUE_SEVERITY[id] ?? 'today'
const FAILED_TEXT = 'couldn’t load'

export type TodayNeeds = {
  /** Ranked: most urgent first; inside a severity, the order the queues were assembled in. */
  items: NeedsItem[]
  /** Rows a queue holds beyond the ones it shows ("+ N more"), per queue. */
  more: Array<{ group: string; count: number }>
  /** Upcoming (not due yet) rows, collapsed under the list. */
  upcoming: NeedsItem[]
}

const rowOf = (q: Queue, i: QueueItem, severity: NeedsSeverity): NeedsItem => ({
  key: `${q.id}:${i.id}`,
  kind: 'queue',
  title: i.title,
  detail: i.detail,
  ref: i.ref,
  severity,
  action: i.reminderId ? { label: 'Done', reminderId: i.reminderId, href: i.href } : { label: 'Open', href: i.href },
  source: q.id,
  group: q.title,
  queueItem: i,
})

export function queuesToNeeds(queues: Queue[]): TodayNeeds {
  const ranked: Array<{ item: NeedsItem; at: number }> = []
  const upcoming: NeedsItem[] = []
  const more: TodayNeeds['more'] = []
  let at = 0
  for (const q of queues) {
    const sev = queueSeverity(q.id)
    if (q.items.length === 0 && q.count === 0 && q.empty.includes(FAILED_TEXT)) {
      ranked.push({ at: at++, item: { key: `failed:${q.id}`, kind: 'failed', title: `${q.title}: couldn’t load`, detail: q.empty, ref: q.title, severity: 'late', source: q.id, group: q.title } })
      continue
    }
    for (const i of q.items) ranked.push({ at: at++, item: rowOf(q, i, sev) })
    for (const i of q.upcoming ?? []) upcoming.push(rowOf(q, i, 'soon'))
    if (q.count > q.items.length) more.push({ group: q.title, count: q.count - q.items.length })
  }
  ranked.sort((a, b) => NEEDS_SEVERITY_ORDER[a.item.severity] - NEEDS_SEVERITY_ORDER[b.item.severity] || a.at - b.at)
  return { items: ranked.map((r) => r.item), more, upcoming }
}

/** Past this many rows the list gets group headings (one per queue); shorter lists stay flat. */
export const NEEDS_GROUP_AFTER = 8
