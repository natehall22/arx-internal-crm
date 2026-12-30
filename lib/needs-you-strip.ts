/**
 * Today's ONE "Needs you" list (2026-12-23; grown from the 2026-12-22 strip of counts). Pure and client-safe.
 * `buildNeedsYouList` ranks one sentence per record (with its one button) from what Today already loads: data health
 * (lib/data-health.ts, shaped for the viewer), the queues (lib/needs-doing.ts, already gated) and the counts below.
 * The server decides each count and whether this person may see it (lib/today-cards-server.ts `loadNeedsYouStrip`); a count it
 * did not load (not allowed, or the read failed) arrives as null and is not drawn. A zero is not drawn either (nothing needs you).
 *
 * Low stock and equipment service due (2026-12-22) come from Inventory / Equipment: only for a company with that switch on and a
 * person who manages them (lib/equipment.ts `canManageStock`). Not drawn because no source exists yet: jobs waiting on an inspection.
 */
import type { DataHealthReport } from '@/lib/data-health'
import { outcomeSpot } from '@/lib/appointment-outcome'
import { formatCents } from '@/lib/format'
import { aimRow, fixSpot } from '@/lib/needs-target'
import { FIX_ISSUES, canFix, isFixKey, jobFixHref, type FixCaps, type FixKey } from '@/lib/needs-fix'
import { queuesToNeeds, type NeedsItem } from '@/lib/needs-doing-pure'
import type { Queue } from '@/lib/today'

export type NeedsYouStripKey = 'overdue-invoices' | 'margin-under-target' | 'pay-approvals' | 'quote-approvals' | 'ai-drafts' | 'service-due' | 'rig-check' | 'low-stock'
export type NeedsYouStripItem = { key: NeedsYouStripKey; label: string; count: number; href?: string; tone: 'bad' | 'warn'; /** The exact records counted, when known. */ spots?: string[] }

type In = { count: number; href?: string; spots?: string[] } | null | undefined
export type NeedsYouStripInput = {
  overdueInvoices?: In
  marginUnderTarget?: In
  payApprovals?: In
  quoteApprovals?: In
  aiDrafts?: In
  /** Fleet & equipment that needs someone: out of service, a problem, or service / registration / insurance due. `down` = out of service (red). */
  serviceDue?: (NonNullable<In> & { down?: number }) | null
  /** Crews clocked in 30+ minutes without their rig check today (names). */
  rigUnchecked?: { crews: string[]; href?: string } | null
  lowStock?: In
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** In a fixed order (money owed first, then the owner's approvals). Pure. */
export function buildNeedsYouStrip(input: NeedsYouStripInput): NeedsYouStripItem[] {
  const out: NeedsYouStripItem[] = []
  const add = (key: NeedsYouStripKey, v: In, label: (n: number) => string, tone: 'bad' | 'warn') => {
    if (!v || !Number.isFinite(v.count) || v.count <= 0) return
    out.push({ key, label: label(v.count), count: v.count, ...(v.href ? { href: v.href } : {}), tone, ...(v.spots?.length ? { spots: v.spots } : {}) })
  }
  add('overdue-invoices', input.overdueInvoices, (n) => plural(n, 'Overdue invoice', 'Overdue invoices'), 'bad')
  add('margin-under-target', input.marginUnderTarget, (n) => plural(n, 'Job under margin target', 'Jobs under margin target'), 'warn')
  add('pay-approvals', input.payApprovals, (n) => plural(n, 'Pay line waiting for approval', 'Pay lines waiting for approval'), 'warn')
  add('quote-approvals', input.quoteApprovals, (n) => plural(n, 'Quote approval on hold', 'Quote approvals on hold'), 'warn')
  add('ai-drafts', input.aiDrafts, (n) => plural(n, 'AI draft to approve', 'AI drafts to approve'), 'warn')
  add('service-due', input.serviceDue, (n) => plural(n, 'Equipment needs you', 'Equipment items need you'), (input.serviceDue?.down ?? 0) > 0 ? 'bad' : 'warn')
  const late = input.rigUnchecked?.crews ?? []
  if (late.length > 0) out.push({ key: 'rig-check', label: late.length === 1 ? `${late[0]} hasn’t checked their rig` : `${late.length} crews haven’t checked their rig`, count: late.length, ...(input.rigUnchecked?.href ? { href: input.rigUnchecked.href } : {}), tone: 'warn' })
  add('low-stock', input.lowStock, (n) => plural(n, 'Item low on stock', 'Items low on stock'), 'warn')
  return out
}

export const needsYouTotal = (items: readonly NeedsYouStripItem[]): number => items.reduce((t, i) => t + i.count, 0)

/* ------------------------------------------------------------------------ *
 * The list
 * ------------------------------------------------------------------------ */

/** 0 overdue money · 1 customer-facing · 2 holds up pay · 3 today · 4 soon. */
export type NeedsYouRank = 0 | 1 | 2 | 3 | 4

export type NeedsYouTag = 'overdue' | 'date' | 'crew'
/** By issue type or queue id. Anything else carries no color. */
const TAGS: Record<string, NeedsYouTag> = {
  invoice_overdue: 'overdue', install_past_due: 'overdue', crew_past_due: 'overdue', 'overdue-installs': 'overdue',
  no_install_date: 'date', 'unassigned-visits': 'crew',
}

export type NeedsYouKind = 'money' | 'jobs' | 'people'
const MONEY = /contracts|invoice|payment|collect|commission|bonus|pay|margin|cash|quickbooks|sale_amount|^no_(closer|setter|signed)|self_gen|door/
const PEOPLE = /lead|text|quote|proposal|waiting|signature|appointment|outcome|storm|reminder|message|ai/
export const needsYouKind = (what: string): NeedsYouKind => (MONEY.test(what) ? 'money' : PEOPLE.test(what) ? 'people' : 'jobs')

export type NeedsYouRow = {
  key: string
  sentence: string
  detail?: string
  /** The same record's other problems, listed in place under the row. */
  others?: Array<{ label: string; href: string }>
  rank: NeedsYouRank
  action?: { label: string; href: string }
  /** A row with no button of its own still opens its record (a reminder's customer, job or lead). */
  href?: string
  /** A reminder is finished in place. */
  reminder?: { id: string; visit?: NonNullable<NeedsItem['queueItem']>['visit'] }
  /** The owner's one-tap pay plan fix. */
  planFix?: { role: string; compPlanId: string; label: string }
  /** Red = overdue or stuck; amber = still time, needs a date or a crew (lib/color-code.ts). */
  tag?: NeedsYouTag
  /** What the filter chips sort by. */
  kind?: NeedsYouKind
  /** A number to call or text from the row. */
  phone?: string
  /** A message waiting on this person (Done / Snooze). */
  waitingId?: string
  /** One of several alike that fold into one line (`groups`). */
  group?: NeedsYouGroupId
}

export type NeedsYouGroupId = 'overdue-invoices' | 'unsigned-quotes'
/** Several alike: `count` is every record, `row` what the folded line says, `beyond` the records past the loaded rows (`href` lists them, `more` says so). */
export type NeedsYouGroup = { id: NeedsYouGroupId; count: number; row: NeedsYouRow; beyond: number; href?: string; more: string }

/** This many or more of one kind fold into one line. */
const FOLD_AT = 3

/** The short list: each group's line sits where its first row was; everything else keeps its order. Pure. */
export function foldRows(rows: readonly NeedsYouRow[], groups: readonly NeedsYouGroup[] = []): Array<NeedsYouRow & { opens?: NeedsYouGroup }> {
  const drawn = new Set<NeedsYouGroupId>()
  return rows.flatMap((r) => {
    const g = r.group ? groups.find((x) => x.id === r.group) : undefined
    if (!g) return [r]
    if (drawn.has(g.id)) return []
    drawn.add(g.id)
    return [{ ...g.row, opens: g }]
  })
}

export type NeedsYouList = { rows: NeedsYouRow[]; /** Alike rows that the short list folds into one line. */ groups?: NeedsYouGroup[]; upcoming: NeedsYouRow[]; more: Array<{ group: string; count: number }>; total: number; hiddenOldAppointments: number; /** Something could not be read: an item that is missing is not one that was cleared. */ partial?: boolean }

export type NeedsYouListInput = {
  queues: Queue[]
  health: DataHealthReport | null
  /** Job id → who the job is for (else its number is used). */
  names?: ReadonlyMap<string, string>
  strip: NeedsYouStripItem[]
  caps: FixCaps
  canFixPayPlans?: boolean
  /** May open an invoice's own page (billing). Left out = `caps.billing`. */
  canOpenInvoices?: boolean
  /** Queues the page draws under "Today's schedule": not repeated here. */
  inSchedule?: readonly string[]
  /** Messages waiting on this person (lib/threads/waiting.ts) and forms sent but not signed (lib/signing/waiting.ts). */
  waiting?: ReadonlyArray<{ id: string; priority: string; title: string; body: string; link_url: string | null; blind?: boolean; created_at?: string }>
  /** For "waiting 2 days". Left out = now. */
  now?: Date
  /** The company's word for a quote, and whether its customers approve online. Left out = "quote waiting for a signature". */
  quote?: { word: string; byApproval: boolean }
  signatures?: { items: ReadonlyArray<{ id: string; customer: string; form: string; sentOn: string; href: string }>; total: number }
}

/** Queues whose rows are jobs: the row's id is the job (crew-not-done: in its href). */
const JOB_QUEUES: Record<string, FixKey> = {
  'jobs-to-schedule': 'no_install_date',
  'unscheduled-jobs': 'no_install_date',
  'overdue-installs': 'install_past_due',
  'orders-to-send': 'materials_to_order',
  'awaiting-payment': 'awaiting_payment',
  'crew-not-done': 'crew_not_done',
}
/** An office person who may not fix a job's money still sees it listed (as Today always did), with a plain link. */
const PLAIN_JOB_PROBLEM: Partial<Record<FixKey, string>> = { awaiting_payment: 'finished, waiting on payment' }

/** Everything else: how its sentence ends and what the button says. Unlisted queues use their title and "Open". */
const QUEUE_WORDS: Record<string, [problem: string, action: string]> = {
  'bills-due': ['supplier bill due', 'Open bills'],
  'contracts-to-finish': ['signed contract waiting for its price or credit', 'Finish sale'],
  'draws-waiting': ['bank draw needs a follow-up', 'Open plan'],
  'leads-waiting': ['waiting for a call', 'Call'],
  'no-outcome': ['no outcome logged', 'Log outcome'],
  'outcomes-to-log': ['no outcome logged', 'Log outcome'],
  'ai-changes': ['needs your approval', 'Review'],
  'unpaid-invoices': ['', 'Open invoice'],
}

/** Money first among what holds up pay: these queues are about pay, not customers. */
const PAY_QUEUES = new Set(['commission-changes-waiting', 'open-shifts', 'payment-reversals', 'customer-messages-blocked', 'quickbooks-reconnect', 'quickbooks-stuck'])
const CUSTOMER_QUEUES = new Set(['contracts-to-finish', 'jobs-to-schedule', 'unscheduled-jobs', 'overdue-installs', 'unsigned-proposals', 'leads-waiting', 'texts-waiting', 'skipped-visits', 'carried-over-visits', 'storm-hits', 'insurance-claims', 'crew-not-done', 'today-appointments'])

const STRIP_ACTION: Record<NeedsYouStripKey, string> = { 'overdue-invoices': 'Open billing', 'margin-under-target': 'Review', 'pay-approvals': 'Approve', 'quote-approvals': 'Review', 'ai-drafts': 'Review', 'service-due': 'Open', 'rig-check': 'Open', 'low-stock': 'Restock' }

const HEALTH_RANK: Partial<Record<FixKey, NeedsYouRank>> = { collected_but_short: 0, crew_past_due: 1, materials_not_ordered: 1, permit_pending: 1, permit_reinspect: 1 }

/** "$50.00 owed · 3 days overdue" → "$50.00 · 3 days late": the row's sentence already says it is owed. */
const shortMoneyLine = (s: string) => s.replace(' owed ·', ' ·').replace(/ overdue$/, ' late')

/** "Waiting 2 days" from when the message arrived; nothing under an hour or unreadable. */
function waitingFor(since: string | undefined, now = new Date()): string | null {
  const hours = since ? Math.floor((now.getTime() - Date.parse(since)) / 3_600_000) : NaN
  if (!(hours >= 1)) return null
  const days = Math.floor(hours / 24)
  return days >= 1 ? `Waiting ${days} ${days === 1 ? 'day' : 'days'}` : `Waiting ${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

/** Most of one kind in a row while something else that cannot wait is further down. */
const SAME_KIND_RUN = 2

/**
 * Urgent first, but not one kind all the way down (five invoices in a row): after two alike, the next urgent row of another kind
 * comes up. Only money, customer, pay-holding rows (rank 0 to 2) jump ahead: never a "today" note or "soon" (3, 4). Pure; keeps the order within each kind.
 */
export function mixKinds<T extends { kind?: NeedsYouKind; rank: NeedsYouRank }>(sorted: readonly T[]): T[] {
  const left = [...sorted]
  const out: T[] = []
  while (left.length > 0) {
    const run = out.slice(-SAME_KIND_RUN)
    const kind = run.length === SAME_KIND_RUN && run.every((r) => r.kind === run[0].kind) ? run[0].kind : null
    const other = kind ? left.findIndex((r) => r.kind !== kind && r.rank < 3) : -1
    out.push(...left.splice(other > 0 && left[0].kind === kind ? other : 0, 1))
  }
  return out
}

export function buildNeedsYouList(input: NeedsYouListInput): NeedsYouList {
  const { caps, names } = input
  const jobs = new Map<string, { number: string | null; issues: Array<{ key: FixKey; rank: NeedsYouRank; at: number; /** The amount or date the source already worded. */ note?: string }> }>()
  const rows: Array<NeedsYouRow & { at: number }> = []
  // What a row's link needs beyond its key (lib/needs-target.ts).
  const aims = new Map<string, { day?: string; spots?: string[] }>()
  let at = 0
  const addIssue = (jobId: string, key: FixKey, rank: NeedsYouRank, number: string | null, note?: string) => {
    if (!canFix(key, caps)) return
    const job = jobs.get(jobId) ?? { number, issues: [] }
    job.number = job.number ?? number
    const have = job.issues.find((i) => i.key === key)
    if (!have) job.issues.push({ key, rank, at: at++, ...(note ? { note } : {}) })
    else have.note = have.note ?? note
    jobs.set(jobId, job)
  }

  for (const j of input.health?.jobs ?? []) {
    for (const p of j.problems) if (isFixKey(p.code)) addIssue(j.jobId, p.code, HEALTH_RANK[p.code] ?? (p.blocksPay ? 2 : 3), j.jobNumber, p.code === 'permit_reinspect' || p.code === 'permit_result' || p.code === 'permit_expiring' ? p.message : undefined)
  }

  // A queue drawn under the schedule is not here: not as rows, not in "+ N more", not in the headline.
  const quoteWord = (input.quote?.word || 'quote').toLowerCase()
  const queueWords: typeof QUEUE_WORDS = { ...QUEUE_WORDS, 'unsigned-proposals': [`${quoteWord} ${input.quote?.byApproval ? 'awaiting approval' : 'waiting for a signature'}`, `Open ${quoteWord}`] }
  const needs = queuesToNeeds(input.queues.filter((q) => !input.inSchedule?.includes(q.id)))
  const upcoming: NeedsYouRow[] = []
  const fromQueue = (item: NeedsItem, later: boolean) => {
    const q = item.queueItem
    const id = item.source
    const rank: NeedsYouRank = later || item.severity === 'soon' ? 4 : PAY_QUEUES.has(id) ? 2 : CUSTOMER_QUEUES.has(id) || item.severity === 'late' ? 1 : 3
    // A builder-lot summary is its own row type (lib/needs-target.ts `lots`), whichever queue carried it.
    const key = q?.id.startsWith('lots-') ? `lots:${q.id.slice('lots-'.length)}` : item.key
    if (!q) return void rows.push({ key, sentence: item.title, detail: item.detail, rank: 1, at: at++ })
    // Only a row that IS a job. A builder-lot summary sits in the jobs queue but opens its development board.
    if (!later && JOB_QUEUES[id] && (id === 'crew-not-done' || q.href === `/ops/jobs/${q.id}`)) {
      if (!canFix(JOB_QUEUES[id], caps) && PLAIN_JOB_PROBLEM[JOB_QUEUES[id]]) {
        return void rows.push({ key, sentence: `${names?.get(q.id) || q.title}: ${PLAIN_JOB_PROBLEM[JOB_QUEUES[id]]}`, detail: [names?.get(q.id) ? q.ref : null, q.note].filter(Boolean).join(' · ') || undefined, rank, kind: 'money', at: at++, action: { label: 'Open', href: q.href } })
      }
      const jobId = id === 'crew-not-done' ? q.href.split('/').pop() ?? '' : q.id
      const issue = JOB_QUEUES[id]
      return addIssue(jobId, issue, rank, id === 'crew-not-done' ? null : q.ref.replace(/^Job\s*/, '') || null, id === 'crew-not-done' ? undefined : q.note || undefined)
    }
    if (id === 'unpaid-invoices') {
      // Not due yet = nothing to do today.
      if (!q.overdue) return
      // One row and one key per invoice, however many there are: a key that changed with the count would read as cleared. A job's other
      // problems keep their own row.
      if (q.jobId && caps.billing) {
        const number = q.ref.match(/^Job (\S+)/)?.[1]
        return void rows.push({ key, group: 'overdue-invoices', sentence: `${names?.get(q.jobId) || q.title}: invoice overdue`, detail: [shortMoneyLine(q.detail), number ? `Job ${number}` : null].filter(Boolean).join(' · '), rank: 0, kind: 'money', at: at++, action: { label: FIX_ISSUES.invoice_overdue.action, href: jobFixHref(q.jobId, 'invoice_overdue') } })
      }
      // The invoice page turns away anyone without billing: they get the job instead.
      const open = input.canOpenInvoices ?? caps.billing ? (q.href ? { label: 'Open invoice', href: q.href } : null) : q.jobId ? { label: 'Open job', href: `/ops/jobs/${q.jobId}` } : null
      return void rows.push({ key, group: 'overdue-invoices', sentence: `${q.title}: invoice overdue`, detail: shortMoneyLine(q.detail), rank: 0, kind: 'money', at: at++, ...(open ? { action: open } : {}) })
    }
    if (q.day || q.spots) aims.set(key, { day: q.day, spots: q.spots })
    const row = { key, rank, at: at++ }
    // A quote on hold needs its own action: it never folds.
    const tagged = { ...(TAGS[id] ? { tag: TAGS[id] } : {}), ...(!later && id === 'unsigned-proposals' && !q.id.startsWith('held-') ? { group: 'unsigned-quotes' as const } : {}) }
    const built: NeedsYouRow & { at: number } = q.reminderId
      // '/today' is the queue's stand-in for "about no record".
      ? { ...row, kind: 'people' as const, sentence: q.title, detail: q.detail, reminder: { id: q.reminderId, visit: q.visit }, ...(q.href && q.href !== '/today' ? { href: q.href } : {}) }
      : { ...row, ...tagged, kind: needsYouKind(id), ...(q.phone ? { phone: q.phone } : {}), sentence: `${q.title}: ${q.open ? 'appointment not closed out' : queueWords[id]?.[0] || (item.group ?? '').toLowerCase()}`, detail: q.detail, ...(q.href ? { action: { label: q.open ? 'Open deal' : queueWords[id]?.[1] ?? 'Open', href: q.href } } : {}) }
    if (later) upcoming.push(built)
    else rows.push(built)
  }
  for (const item of needs.items) fromQueue(item, false)
  for (const item of needs.upcoming) fromQueue(item, true)

  jobs.forEach((job, jobId) => {
    // Data health's narrower materials rule says the same thing louder.
    let issues = job.issues
    if (issues.some((i) => i.key === 'materials_not_ordered')) issues = issues.filter((i) => i.key !== 'materials_to_order')
    issues.sort((a, b) => a.rank - b.rank || a.at - b.at)
    const first = issues[0]
    const who = names?.get(jobId) || (job.number ? `Job ${job.number}` : 'Job')
    // Other problems in words the list does not already say: two checks can name one thing (queue and data health).
    const said = new Set<string>([FIX_ISSUES[first.key].problem])
    const others = issues.slice(1).filter((i) => !said.has(FIX_ISSUES[i.key].problem) && !!said.add(FIX_ISSUES[i.key].problem))
    rows.push({
      key: `job:${jobId}`,
      sentence: `${who}: ${FIX_ISSUES[first.key].problem}`,
      detail: [first.note && shortMoneyLine(first.note), names?.get(jobId) && job.number ? `Job ${job.number}` : null].filter(Boolean).join(' · ') || undefined,
      ...(others.length ? { others: others.map((i) => ({ label: [FIX_ISSUES[i.key].problem, i.note && shortMoneyLine(i.note)].filter(Boolean).join(' · '), href: jobFixHref(jobId, i.key) })) } : {}),
      rank: first.rank,
      kind: needsYouKind(first.key),
      // No tag that only repeats what the line already says.
      ...(TAGS[first.key] && !(TAGS[first.key] === 'overdue' && first.note?.includes('overdue')) ? { tag: TAGS[first.key] } : {}),
      at: first.at,
      action: { label: FIX_ISSUES[first.key].action, href: jobFixHref(jobId, first.key) },
    })
  })

  for (const a of input.health?.appointments ?? []) {
    const p = a.problems[0]
    if (!p) continue
    // Data health's link names the deal for anything that is not a visit.
    const spot = outcomeSpot({ id: a.appointmentId, appointment_type: a.appointmentType, opportunity_id: p.fixHref.match(/^\/opportunities\/([^/?#]+)/)?.[1] ?? null })
    if (!spot) continue
    const where = a.addressText || 'Appointment'
    rows.push({ key: `appointment:${a.appointmentId}`, kind: 'people', sentence: `${where}: ${spot.log ? 'no outcome logged' : 'appointment not closed out'}`, rank: 1, at: at++, action: { label: spot.log ? 'Log outcome' : 'Open deal', href: a.appointmentType === 'inspection' ? p.fixHref : spot.href } })
  }
  for (const g of input.health?.payPlans ?? []) {
    aims.set(`plan:${g.kind ?? 'no_plan'}:${g.role}`, { spots: g.people.map((p) => fixSpot(`user:${p.id}`)) })
    rows.push({
      key: `plan:${g.kind ?? 'no_plan'}:${g.role}`,
      kind: 'money',
      sentence: `${g.people.map((p) => p.name).join(', ')}: no pay plan, paid nothing`,
      detail: g.roleLabel,
      rank: 2,
      at: at++,
      ...(g.suggestion && input.canFixPayPlans
        ? { planFix: { role: g.role, compPlanId: g.suggestion.id, label: `Use ${g.suggestion.name} (${g.suggestion.ratePercent}%)` } }
        : { action: { label: 'Choose a plan', href: '/admin/comp-plans' } }),
    })
  }
  const ended = input.health?.endedPlans ?? []
  if (ended.length > 0) aims.set('ended-plans', { spots: ended.map((p) => fixSpot(`user:${p.id}`)) })
  if (ended.length > 0) rows.push({ key: 'ended-plans', kind: 'money', sentence: `${ended.map((p) => p.name).join(', ')}: pay plan ended, paid nothing`, rank: 2, at: at++, action: { label: 'Assign a plan', href: '/admin/comp-plans' } })

  // Counts with no row of their own above.
  const have = (prefix: string) => rows.some((r) => r.key.startsWith(prefix))
  for (const s of input.strip) {
    if (s.key === 'overdue-invoices' && input.queues.some((q) => q.id === 'unpaid-invoices')) continue
    if (s.key === 'ai-drafts' && have('ai-changes:')) continue
    if (s.key === 'quote-approvals' && have('unsigned-proposals:held-')) continue
    if (s.spots) aims.set(`count:${s.key}`, { spots: s.spots })
    rows.push({ key: `count:${s.key}`, kind: needsYouKind(s.key), sentence: s.key === 'rig-check' ? s.label : `${s.count} ${s.label.charAt(0).toLowerCase()}${s.label.slice(1)}`, rank: s.key === 'overdue-invoices' ? 0 : s.tone === 'bad' ? 1 : 3, at: at++, ...(s.href ? { action: { label: STRIP_ACTION[s.key], href: s.href } } : {}) })
  }

  for (const w of input.waiting ?? []) {
    const message = w.link_url?.match(/\/n\/([0-9a-fA-F-]{36})$/)?.[1]
    if (message) aims.set(`waiting:${w.id}`, { spots: [`message:${message}`] })
    const body = w.body.length > 120 ? `${w.body.slice(0, 119)}…` : w.body
    rows.push({ key: `waiting:${w.id}`, kind: 'people', sentence: `${w.title}: ${body}`, ...(waitingFor(w.created_at, input.now) ? { detail: waitingFor(w.created_at, input.now)! } : {}), rank: w.priority === 'fyi' ? 3 : 1, at: at++, waitingId: w.id, ...(w.link_url ? { action: { label: w.blind ? 'Open the job' : 'Reply', href: w.link_url } } : {}) })
  }
  const forms = input.signatures
  for (const f of forms?.items ?? []) {
    rows.push({ key: `signature:${f.id}`, kind: 'people', sentence: `${f.customer}: ${f.form} not signed`, detail: `Sent ${f.sentOn}`, rank: 3, at: at++, action: { label: 'Open', href: f.href } })
  }
  const moreForms = forms ? forms.total - forms.items.length : 0
  const more = moreForms > 0 ? [...needs.more, { group: 'Forms', count: moreForms }] : needs.more

  rows.sort((a, b) => a.rank - b.rank || a.at - b.at)
  const mixed = mixKinds(rows)
  // The headline counts the rows "See all" opens; "+ N more" lines say what lies beyond them.
  const total = rows.length
  const aimed = ({ at: _at, ...r }: NeedsYouRow & { at?: number }): NeedsYouRow =>
    // A link that already names its job spot is ringed by the job's own rules: not aimed a second time.
    r.action?.href.includes('?fix=') ? r :
    // A waiting message with no message of its own (a crew problem, a bell) has nothing to ring.
    !r.action || (r.key.startsWith('waiting:') && !aims.has(r.key)) ? r : { ...r, action: { ...r.action, href: aimRow(r.key, r.action.href, aims.get(r.key)) } }
  const groups: NeedsYouGroup[] = []
  // Past the rows a list loads, the records are still counted: in the headline, the chips and the folded line.
  const fold = (id: NeedsYouGroupId, count: number, short: boolean, q: { words: (n: string) => string; oldest?: number; kind: NeedsYouKind; href?: string; button?: string; more: (beyond: number) => string }) => {
    const members = rows.filter((r) => r.group === id)
    if (count < FOLD_AT || members.length === 0) return
    const beyond = Math.max(0, count - members.length)
    const sentence = q.words(short ? `At least ${count}` : String(count))
    const action = beyond > 0 && q.href ? { action: { label: q.button ?? `See all ${count}`, href: q.href } } : {}
    groups.push({ id, count, beyond, ...(q.href ? { href: q.href } : {}), more: q.more(beyond), row: { key: `group:${id}`, sentence, ...(q.oldest ? { detail: `oldest ${q.oldest} ${plural(q.oldest, 'day', 'days')}` } : {}), rank: Math.min(...members.map((r) => r.rank)) as NeedsYouRank, kind: q.kind, ...action } })
  }
  const unpaid = input.queues.find((q) => q.id === 'unpaid-invoices')
  if (unpaid) {
    // No amount for a viewer who sees no invoice money: the loader sends none.
    const sum = unpaid.overdueCents ? `, ${formatCents(unpaid.overdueCents).replace(/\.00$/, '')}` : ''
    const mayOpen = input.canOpenInvoices ?? caps.billing
    fold('overdue-invoices', unpaid.overdue ?? 0, !!unpaid.short, { words: (n) => `${n} overdue invoices${sum}`, oldest: unpaid.oldestDays, kind: 'money', ...(mayOpen ? { href: '/billing?show=overdue' } : {}), more: (b) => `${b} more overdue invoices${mayOpen ? ' in Billing' : ''}` })
  }
  const quotes = input.queues.filter((q) => q.id === 'unsigned-proposals')
  if (quotes.length) {
    const n = quotes.reduce((t, q) => t + q.count - q.items.filter((i) => i.id.startsWith('held-')).length, 0)
    // The owner's list holds only quotes out over a week: say so.
    const overWeek = quotes.every((q) => q.overWeek)
    // The quotes page has no "over a week" view, so that button promises no number.
    const waiting = overWeek ? 'waiting over a week' : input.quote?.byApproval ? 'awaiting approval' : 'waiting for a signature'
    fold('unsigned-quotes', n, quotes.some((q) => q.short), { words: (count) => `${count} ${quoteWord}s ${waiting}`, oldest: Math.max(0, ...quotes.map((q) => q.oldestDays ?? 0)), kind: 'people', href: '/proposals?view=sent', ...(overWeek ? { button: `See ${quoteWord}s` } : {}), more: (b) => `${b} more ${quoteWord}s: see ${quoteWord}s` })
  }
  const beyond = groups.reduce((t, g) => t + g.beyond, 0)
  // Those two lists say what lies beyond their rows themselves (a "+ N more" of unpaid invoices would count ones not yet due).
  const extra = more.filter((m) => m.group !== unpaid?.title && !groups.some((g) => m.group === input.queues.find((q) => q.id === (g.id === 'overdue-invoices' ? 'unpaid-invoices' : 'unsigned-proposals'))?.title))

  return { rows: mixed.map(aimed), ...(groups.length ? { groups } : {}), upcoming: upcoming.map(aimed), more: extra, total: total + beyond, partial: needs.items.some((i) => i.kind === 'failed'), hiddenOldAppointments: input.health?.hiddenOldAppointments ?? 0 }
}

/**
 * Today on a computer: does "Team right now" go under the Needs you list (left) or under the schedule (right)? Whichever leaves
 * the two columns ending closer together, from rough heights (px). Pure.
 */
export function todayTeamBeside(args: { rows: number; upcoming: number; scheduleRows: number; ranges: boolean }): boolean {
  const list = args.rows === 0 ? 150 + Math.min(args.upcoming, 3) * 70 : 110 + Math.min(args.rows, 5) * 80 + (args.rows > 5 ? 60 : 0)
  const schedule = (args.ranges ? 280 : 90) + Math.max(args.scheduleRows, 1) * 64
  // Within 80px they end close enough together: the team goes under the list.
  return list <= schedule + 80
}
