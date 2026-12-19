/**
 * The printable task list (reminders): the current filter (whose / when) as rows with a checkbox, due day + time, the text,
 * what it is about (customer / job / address / partner) and the assignee. Reads through THE reader (`listReminders`, so
 * `canReadReminder` decides every row, private ones included). What a task is about is named ONLY when the viewer may open that
 * record (`viewerMaySee`, the rule a reminder's creator passes); otherwise the row says nothing about it, exactly like the
 * reminder itself carries only its writer's text.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { listReminders, viewerMaySee, type ReminderRow, type ReminderTarget } from '@/lib/reminders'
import { addDaysYmd, weekdayOfYmd } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import type { ThreadViewer } from '@/lib/threads/visibility'

export type PrintWhen = 'open' | 'overdue' | 'today' | 'week'
export const PRINT_WHEN_LABELS: Record<PrintWhen, string> = { open: 'All open', overdue: 'Overdue', today: 'Due today', week: 'This week' }
export type PrintFilter = { who: 'mine' | 'all' | 'person'; personId: string | null; when: PrintWhen }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PRINT_LIMIT = 500
/** Access checks run this many at a time. */
const ACCESS_CHUNK = 20

/** `?who=mine|all|<person id>&when=open|overdue|today|week`. Unknown values fall back to mine / all open. */
export function parsePrintFilter(sp: { who?: string | null; when?: string | null }): PrintFilter {
  const when = (['open', 'overdue', 'today', 'week'] as const).find((w) => w === sp.when) ?? 'open'
  if (sp.who === 'all') return { who: 'all', personId: null, when }
  if (typeof sp.who === 'string' && UUID_RE.test(sp.who)) return { who: 'person', personId: sp.who, when }
  return { who: 'mine', personId: null, when }
}

/** The day range of `when` on the company's clock (`today`). This week = Monday through Sunday. */
export function printRange(when: PrintWhen, today: string): { from?: string; to?: string } {
  if (when === 'overdue') return { to: addDaysYmd(today, -1) }
  if (when === 'today') return { from: today, to: today }
  if (when === 'week') {
    const monday = addDaysYmd(today, -((weekdayOfYmd(today) + 6) % 7))
    return { from: monday, to: addDaysYmd(monday, 6) }
  }
  return {}
}

export type PrintRow = ReminderRow & { about: string | null }

/**
 * The rows for one filter. `seesAll` = canSeeAllReminders (office sees everyone's normal tasks; never another person's private
 * ones). "Mine" = assigned to me (Today's "My reminders"); a person = assigned to them, within what I may read.
 */
export async function loadPrintableTasks(
  admin: SupabaseClient,
  orgId: string,
  viewer: { id: string; seesAll: boolean; thread: ThreadViewer },
  f: PrintFilter,
  today: string
): Promise<{ rows: PrintRow[]; capped: boolean }> {
  const range = printRange(f.when, today)
  const assigneeId = f.who === 'mine' ? viewer.id : f.who === 'person' ? (f.personId as string) : undefined
  const list = await listReminders(admin, orgId, { viewerId: viewer.id, all: viewer.seesAll, assigneeId, dueOnOrAfter: range.from, dueOnOrBefore: range.to, limit: PRINT_LIMIT + 1 })
  const capped = list.length > PRINT_LIMIT
  // By day; an unscheduled task leads its day, then by time.
  const rows = list.slice(0, PRINT_LIMIT).sort((a, b) => a.dueOn.localeCompare(b.dueOn) || Number(!!a.dueTime) - Number(!!b.dueTime) || (a.dueTime ?? '').localeCompare(b.dueTime ?? ''))
  const about = await describeTargets(admin, orgId, viewer.thread, rows)
  return { rows: rows.map((r) => ({ ...r, about: about.get(r.id) ?? null })), capped }
}

/** "Job 26-0040 · 12 Oak St", "Jane Smith · 12 Oak St", "Partner: Acme Realty" — only for records the viewer may open. */
async function describeTargets(admin: SupabaseClient, orgId: string, thread: ThreadViewer, rows: ReminderRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const db = orgDb(admin, orgId)
  const ids = (k: keyof ReminderTarget) => Array.from(new Set(rows.map((r) => r[k]).filter((x): x is string => !!x)))
  type Job = { id: string; job_number: string | null; address_text: string | null; customer_id: string | null }
  const jobRows = ids('jobId').length ? (((await db.from('production_jobs').select('id, job_number, address_text, customer_id').in('id', ids('jobId'))).data ?? []) as Job[]) : []
  const customerIds = Array.from(new Set([...ids('customerId'), ...jobRows.map((j) => j.customer_id).filter((x): x is string => !!x)]))
  const [customers, properties, partners] = await Promise.all([
    customerIds.length ? db.from('customers').select('id, name').in('id', customerIds) : Promise.resolve({ data: [] }),
    ids('propertyId').length ? db.from('properties').select('id, address_text').in('id', ids('propertyId')) : Promise.resolve({ data: [] }),
    ids('partnerId').length ? db.from('referral_partners').select('id, name').in('id', ids('partnerId')) : Promise.resolve({ data: [] }),
  ])
  const jobOf = new Map(jobRows.map((j) => [j.id, j]))
  const customerOf = new Map(((customers.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name]))
  const propertyOf = new Map(((properties.data ?? []) as Array<{ id: string; address_text: string | null }>).map((p) => [p.id, p.address_text]))
  const partnerOf = new Map(((partners.data ?? []) as Array<{ id: string; name: string | null }>).map((p) => [p.id, p.name]))
  // One access answer per DISTINCT record (the same check the reminder's creator had to pass), run in parallel in bounded chunks.
  // A failed check answers no (fails closed).
  const targets: Array<[string, ReminderTarget]> = [
    ...ids('jobId').map((x): [string, ReminderTarget] => [`job:${x}`, { jobId: x }]),
    ...ids('customerId').map((x): [string, ReminderTarget] => [`customer:${x}`, { customerId: x }]),
    ...ids('propertyId').map((x): [string, ReminderTarget] => [`property:${x}`, { propertyId: x }]),
  ]
  const allowed = new Set<string>()
  for (let i = 0; i < targets.length; i += ACCESS_CHUNK) {
    const chunk = targets.slice(i, i + ACCESS_CHUNK)
    const answers = await Promise.all(chunk.map(([, t]) => viewerMaySee(admin, thread, t).catch(() => false)))
    chunk.forEach(([key], n) => answers[n] && allowed.add(key))
  }
  for (const r of rows) {
    const parts: string[] = []
    if (r.jobId && allowed.has(`job:${r.jobId}`)) {
      const j = jobOf.get(r.jobId)
      if (j) parts.push(...[j.job_number ? `Job ${j.job_number}` : 'Job', j.customer_id ? (customerOf.get(j.customer_id) ?? '') : '', j.address_text ?? ''].filter(Boolean))
    }
    if (r.customerId && allowed.has(`customer:${r.customerId}`)) {
      const n = customerOf.get(r.customerId)
      if (n && !parts.includes(n)) parts.push(n)
    }
    if (r.propertyId && allowed.has(`property:${r.propertyId}`)) {
      const a = propertyOf.get(r.propertyId)
      if (a && !parts.includes(a)) parts.push(a)
    }
    if (r.partnerId) {
      const n = partnerOf.get(r.partnerId)
      if (n) parts.push(`Partner: ${n}`)
    }
    if (parts.length) out.set(r.id, parts.join(' · '))
  }
  return out
}
