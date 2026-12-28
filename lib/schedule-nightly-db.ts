/**
 * Nightly auto-roll + end-of-day nudge (server). Settings: lib/schedule-nightly.ts. Both run from the hourly cron
 * /api/cron/schedule-nightly for companies with `servicePlans` on AND the owner's switch on (default OFF).
 *
 *  - Auto-roll writes NOTHING itself and moves SERVICE VISITS and a job's TRADE work orders: every move is the existing `rollWorkOrder` (→ applyVisitAction 'move') with `auto: true`, which logs the move as kind 'auto_roll'. That kind is
 *    never counted as "Rolled N×" (a builder "not ready" roll); it only shows in the move history.
 *  - The nudge is a bell (existing notifications), one per person per company day (unique index), listing work order numbers only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fromZonedTime } from 'date-fns-tz'

import { hourInZone } from '@/lib/customer-messages'
import { canSeeAllReminders } from '@/lib/reminders'
import { inRunWindow, readNightlySettings } from '@/lib/schedule-nightly'
import { addDaysYmd, SERVICE_VISIT_TYPE, ymdInZone } from '@/lib/service-plans'
import { loadVisits } from '@/lib/service-plans-db'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { loadClockedInUserIds, readOnStops, STOP_IDS_PER_READ } from '@/lib/time-tracking-db'
import { entryFromRow, entryStops } from '@/lib/time-tracking'
import { rollWorkOrder } from '@/lib/work-order-roll'
import { autoRollSpent, canAutoRollTrade, jobAllowsAutoRoll, tradeLastDay } from '@/lib/work-order-rolls'
import { chunk200, loadAutoRollState, loadCrewWorkNotDone } from '@/lib/auto-roll-state'
import { loadOrgTrades, tradeLabel } from '@/lib/org-trades'

export type NightlyOrg = { id: string; settings: Record<string, unknown> | null; timezone: string }

/** Work dated further back than this is left for a person (it is probably stale data, not "yesterday's crew"). */
export const AUTO_ROLL_LOOKBACK_DAYS = 30
/** Rolls per company per run. The rest go on the next hourly run. */
export const AUTO_ROLL_CAP = 200
const CHUNK = 200

export type AutoRollResult = { skipped?: 'off' | 'not_time'; error?: true; candidates?: number; rolled?: number; left?: number; failed?: number }

const chunks = <T,>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, i * CHUNK + CHUNK))
/** Most pages one run reads for one company (a backstop; the cap on ROLLED rows normally ends the loop first). */
const MAX_PAGES = 25

/** The instant the company's calendar day `ymd` starts (DST-safe). */
export const dayStartInstant = (ymd: string, timeZone: string): Date => fromZonedTime(`${ymd}T00:00:00`, timeZone)

type RollRow = { id: string; scheduled_date: string | null; job_id?: string | null; install_days?: unknown }


/**
 * Auto-roll moves SERVICE VISITS and a JOB's trade work orders (one per trade). Every move is the existing `rollWorkOrder`
 * (visit → applyVisitAction 'move'; trade → assignInstallTrade, which re-derives the job's schedule, moves the Google / Outlook
 * invite and renews the crew link), logged as 'auto_roll'. It never touches a job's money or status.
 *  - Visit: unstarted (no clock time) and not moved by a person today.
 *  - Trade: still 'scheduled' (not done / cancelled) with a crew and a day, and its LAST day (a 1½ / 2 day crew spans two) has
 *    passed; the job is not cancelled or on hold; not moved by a person today. Subs don't clock, so clock time is not asked of it.
 * Rows are read a page at a time in the query (still scheduled, a passed day inside the lookback) and paged past when skipped,
 * so old rows that are skipped forever cannot starve newer ones; the run stops after `cap` rows were ROLLED (visits and trades
 * share the cap). A failed clock-time / move-log / job lookup skips the company for this run (fail closed).
 */
export async function runAutoRollForOrg(admin: SupabaseClient, org: NightlyOrg, now = new Date(), cap = AUTO_ROLL_CAP): Promise<AutoRollResult> {
  const s = readNightlySettings(org.settings?.scheduling).autoRoll
  if (!s.enabled) return { skipped: 'off' }
  if (!inRunWindow(hourInZone(now, org.timezone), s.hour)) return { skipped: 'not_time' }
  const today = ymdInZone(now, org.timezone)
  const db = orgDb(admin, org.id)
  const dayStart = dayStartInstant(today, org.timezone).toISOString()

  const tally = { rolled: 0, left: 0, failed: 0, candidates: 0 }
  for (const kind of ['visit', 'trade'] as const) {
    if (tally.rolled >= cap) break
    // Rolled rows leave the result set (their day is no longer in the past); rows we skip stay, so the next page starts after them.
    let offset = 0
    for (let page = 0; page < MAX_PAGES && tally.rolled < cap; page++) {
      let q = db
        .from('work_orders')
        .select('id, scheduled_date, job_id, install_days')
        .eq('work_order_type', kind === 'visit' ? SERVICE_VISIT_TYPE : 'install')
        .eq('status', 'scheduled')
        .lt('scheduled_date', today)
        .gte('scheduled_date', addDaysYmd(today, -AUTO_ROLL_LOOKBACK_DAYS))
      if (kind === 'trade') q = q.not('trade', 'is', null).not('job_id', 'is', null).not('assigned_sub_id', 'is', null)
      const { data, error } = await q.order('scheduled_date').order('id').range(offset, offset + CHUNK - 1)
      if (error) throw error
      const rows = (data ?? []) as RollRow[]
      if (rows.length === 0) break
      tally.candidates += rows.length

      // "Unstarted" (visits): nobody clocked time on it. "Nobody moved it today": no move by a person since the company's midnight.
      const ids = rows.map((r) => r.id)
      const started = new Set<string>()
      const heldJobs = new Set<string>()
      const fail = (what: string, message: string): AutoRollResult => {
        console.error(`[schedule-nightly] ${what} lookup failed; skipping company`, { orgId: org.id, message })
        return { error: true, ...tally }
      }
      for (const part of chunk200(ids)) {
        if (kind === 'visit') {
          // A lot worked as one of "several lots" has clock time too (readOnStops: the shared-stop list, when that column exists).
          for (let i = 0; i < part.length; i += STOP_IDS_PER_READ) {
            const sub = part.slice(i, i + STOP_IDS_PER_READ)
            const t = await readOnStops<Array<Record<string, unknown>>>('work_order_id', sub, (f) => {
              const q = db.from('time_entries').select('*')
              return (f ? q.or(f) : q.in('work_order_id', sub)).is('removed_at', null)
            })
            if (t.error && !isMissingTable(t.error)) return fail('clock-time', t.error.message ?? 'read failed')
            if (!t.error) for (const r of t.data ?? []) for (const st of entryStops(entryFromRow(r))) if (st.workOrderId) started.add(st.workOrderId)
          }
        }
      }
      let state: Awaited<ReturnType<typeof loadAutoRollState>>
      try {
        state = await loadAutoRollState(admin, org.id, ids, dayStart)
      } catch (e) {
        return fail('move-log', (e as { message?: string }).message ?? 'error')
      }
      if (kind === 'trade') {
        const jobIds = Array.from(new Set(rows.map((r) => r.job_id).filter((x): x is string => !!x)))
        for (const part of chunk200(jobIds)) {
          const j = await db.from('production_jobs').select('id, status, cancelled_at').in('id', part)
          if (j.error) return fail('job', j.error.message)
          for (const r of (j.data ?? []) as Array<{ id: string; status: string | null; cancelled_at: string | null }>) if (!jobAllowsAutoRoll(r)) heldJobs.add(r.id)
        }
      }

      for (const w of rows) {
        if (tally.rolled >= cap) break
        // Work with clock time, work a person just moved, a job on hold / cancelled, or a crew still inside its days stays for the office.
        const st = state.get(w.id)
        if (
          started.has(w.id) ||
          (st?.personAt && st.personAt >= dayStart) || // a person moved it today
          autoRollSpent(st?.autoAt, st?.personAt) || // already carried over once; it waits for a person (listed on Today)

          !w.scheduled_date ||
          (kind === 'trade' && ((w.job_id && heldJobs.has(w.job_id)) || !canAutoRollTrade({ status: 'scheduled', scheduled_date: w.scheduled_date, install_days: w.install_days }, today)))
        ) {
          tally.left++
          offset++
          continue
        }
        try {
          const res = await rollWorkOrder(admin, org.id, w.id, { reason: null, by: { userId: null, subId: null }, schedulingUserId: '', expectFrom: w.scheduled_date, now, auto: true })
          if (res.ok) tally.rolled++
          else if (res.status === 409) {
            // The move can be saved and a later plan sync fail (409 with the date already changed): that is still a roll.
            const { data: cur } = await db.from('work_orders').select('scheduled_date').eq('id', w.id).maybeSingle()
            if (cur && (cur as { scheduled_date: string | null }).scheduled_date !== w.scheduled_date) {
              tally.rolled++
              console.error('[schedule-nightly] auto-roll moved the work but a follow-up sync failed', { orgId: org.id, workOrderId: w.id, error: res.error })
            } else {
              tally.left++ // moved / done / blocked since we read it: nothing to do
              offset++
            }
          } else {
            tally.failed++
            offset++
          }
        } catch (e) {
          tally.failed++
          offset++
          console.error('[schedule-nightly] auto-roll failed', { orgId: org.id, workOrderId: w.id, e })
        }
      }
      if (rows.length < CHUNK) break
    }
  }
  return { candidates: tally.candidates, rolled: tally.rolled, left: tally.left, failed: tally.failed }
}

// ── End-of-day nudge ─────────────────────────────────────────────────────────────────────────────────────────────

export type NudgeResult = { skipped?: 'off' | 'not_time' | 'nothing_open'; rung?: number }

/** The bell text: counts and work order numbers only — never a name, address or phone. */
export function nudgeText(visitNumbers: string[], clockedIn: number, jobCrew: string[] = [], willRoll = false, notDone: string[] = [], crewListFailed = false): { title: string; body: string } {
  const parts: string[] = []
  if (visitNumbers.length) {
    const shown = visitNumbers.slice(0, 6).join(', ')
    parts.push(`${visitNumbers.length} visit${visitNumbers.length === 1 ? '' : 's'} still open (${shown}${visitNumbers.length > 6 ? `, +${visitNumbers.length - 6} more` : ''})`)
  }
  if (jobCrew.length) {
    const shown = jobCrew.slice(0, 4).join(', ')
    parts.push(`${willRoll ? 'Rolls to the next working day if not done' : 'Job crew work still open'}: ${shown}${jobCrew.length > 4 ? `, +${jobCrew.length - 4} more` : ''}`)
  }
  if (notDone.length) {
    const shown = notDone.slice(0, 4).join(', ')
    parts.push(`Crew work not marked done: ${shown}${notDone.length > 4 ? `, +${notDone.length - 4} more` : ''} — mark done or move it`)
  }
  if (crewListFailed) parts.push('Job crew work list couldn’t load')
  if (clockedIn) parts.push(`${clockedIn} still clocked in`)
  return { title: 'Close out today’s work', body: parts.join(' · ') }
}

/**
 * Job crew work whose LAST day is today and is not done: "Job 26-0003 · Landscaping", with its crew. These are what tonight's
 * roll would move; day 1 of a two-day crew is not listed. Only jobs the roll may touch. Throws on a lookup error (the bell then
 * says the list couldn’t load instead of leaving it out).
 */
async function loadOpenJobCrewToday(admin: SupabaseClient, orgId: string, today: string): Promise<Array<{ subId: string | null; label: string }>> {
  const db = orgDb(admin, orgId)
  const { data, error } = await db
    .from('work_orders')
    .select('id, trade, job_id, assigned_sub_id, scheduled_date, install_days')
    .eq('work_order_type', 'install')
    .eq('status', 'scheduled')
    .lte('scheduled_date', today)
    .gte('scheduled_date', addDaysYmd(today, -1))
    .not('trade', 'is', null)
    .not('job_id', 'is', null)
    .limit(500)
  if (error) throw error
  const rows = ((data ?? []) as Array<{ trade: string; job_id: string; assigned_sub_id: string | null; scheduled_date: string; install_days: unknown }>).filter((r) => tradeLastDay(r) === today)
  if (rows.length === 0) return []
  const jobById = new Map<string, { id: string; job_number: string | null; status: string | null; cancelled_at: string | null }>()
  for (const part of chunk200(Array.from(new Set(rows.map((r) => r.job_id))))) {
    const jobs = await db.from('production_jobs').select('id, job_number, status, cancelled_at').in('id', part)
    if (jobs.error) throw jobs.error
    for (const j of (jobs.data ?? []) as Array<{ id: string; job_number: string | null; status: string | null; cancelled_at: string | null }>) jobById.set(j.id, j)
  }
  const trades = await loadOrgTrades(admin, orgId)
  const out: Array<{ subId: string | null; label: string }> = []
  for (const r of rows) {
    const j = jobById.get(r.job_id)
    if (!j || !jobAllowsAutoRoll(j)) continue
    out.push({ subId: r.assigned_sub_id, label: `Job ${j.job_number ?? ''}`.trim() + ` · ${tradeLabel(r.trade, trades)}` })
  }
  return out
}

export async function runEndOfDayNudgeForOrg(admin: SupabaseClient, org: NightlyOrg, now = new Date(), opts: { timeTracking: boolean }): Promise<NudgeResult> {
  const s = readNightlySettings(org.settings?.scheduling).endOfDay
  if (!s.enabled) return { skipped: 'off' }
  if (!inRunWindow(hourInZone(now, org.timezone), s.hour)) return { skipped: 'not_time' }
  const today = ymdInZone(now, org.timezone)
  const db = orgDb(admin, org.id)

  const open = (await loadVisits(admin, org.id, { from: today, to: today, accessNotes: false })).filter((v) => v.status === 'scheduled')
  const clocked = opts.timeTracking ? await loadClockedInUserIds(admin, org.id) : []
  let crewListFailed = false
  const guard = async <T,>(what: string, f: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await f()
    } catch (e) {
      crewListFailed = true
      console.error(`[schedule-nightly] ${what} lookup failed`, { orgId: org.id, message: (e as { message?: string }).message })
      return []
    }
  }
  const jobCrew = await guard('open job crew', () => loadOpenJobCrewToday(admin, org.id, today))
  const notDone = await guard('crew work not done', () => loadCrewWorkNotDone(admin, org.id, today, dayStartInstant(today, org.timezone).toISOString()))
  const willRoll = readNightlySettings(org.settings?.scheduling).autoRoll.enabled
  if (open.length === 0 && clocked.length === 0 && jobCrew.length === 0 && notDone.length === 0 && !crewListFailed) return { skipped: 'nothing_open' }

  // Which crews each open clock belongs to, and who leads each crew.
  const crewIds = Array.from(new Set([...open.map((v) => v.subId), ...jobCrew.map((c) => c.subId), ...notDone.map((c) => c.subId)].filter((x): x is string => !!x)))
  const memberRows: Array<{ sub_id: string; user_id: string; is_lead: boolean }> = []
  if (crewIds.length || clocked.length) {
    const a = crewIds.length ? await db.from('crew_members').select('sub_id, user_id, is_lead').in('sub_id', crewIds) : { data: [], error: null }
    const b = clocked.length ? await db.from('crew_members').select('sub_id, user_id, is_lead').in('user_id', clocked) : { data: [], error: null }
    for (const r of [...((a.data ?? []) as typeof memberRows), ...((b.data ?? []) as typeof memberRows)]) memberRows.push(r)
  }
  const crewOfClocked = new Map<string, Set<string>>()
  for (const m of memberRows) if (clocked.includes(m.user_id)) (crewOfClocked.get(m.sub_id) ?? crewOfClocked.set(m.sub_id, new Set()).get(m.sub_id)!).add(m.user_id)
  const leadsOf = new Map<string, Set<string>>()
  for (const m of memberRows) if (m.is_lead) (leadsOf.get(m.sub_id) ?? leadsOf.set(m.sub_id, new Set()).get(m.sub_id)!).add(m.user_id)

  const { data: people } = await db.from('users').select('id, role, is_super_admin, active').eq('active', true)
  const activeIds = new Set<string>()
  const office = new Set<string>()
  for (const u of (people ?? []) as Array<{ id: string; role: string | null; is_super_admin: boolean | null; active: boolean | null }>) {
    activeIds.add(u.id)
    if (canSeeAllReminders(u)) office.add(u.id)
  }

  const numberOf = (v: (typeof open)[number]) => v.workOrderNumber ?? 'Visit'
  const toRing = new Map<string, { visits: string[]; clocked: number; crew: string[]; notDone: string[] }>()
  for (const id of Array.from(office)) toRing.set(id, { visits: open.map(numberOf), clocked: clocked.length, crew: jobCrew.map((c) => c.label), notDone: notDone.map((c) => c.label) })
  for (const subId of Array.from(new Set([...crewIds, ...Array.from(crewOfClocked.keys())]))) {
    const visits = open.filter((v) => v.subId === subId).map(numberOf)
    const n = crewOfClocked.get(subId)?.size ?? 0
    const crew = jobCrew.filter((c) => c.subId === subId).map((c) => c.label)
    const stuck = notDone.filter((c) => c.subId === subId).map((c) => c.label)
    if (visits.length === 0 && n === 0 && crew.length === 0 && stuck.length === 0) continue
    for (const lead of Array.from(leadsOf.get(subId) ?? [])) {
      if (!activeIds.has(lead) || toRing.has(lead)) continue // office already got everything
      toRing.set(lead, { visits, clocked: n, crew, notDone: stuck })
    }
  }

  // Already rung today: checked here as well as by the unique index, so the guard does not rest on the index alone.
  const already = new Set<string>()
  const ringIds = Array.from(toRing.keys())
  for (const part of chunks(ringIds)) {
    const { data: prior, error: priorErr } = await db.from('notifications').select('recipient_user_id, data').eq('type', 'eod_open_work').in('recipient_user_id', part)
    if (priorErr) {
      console.error('[schedule-nightly] bell check failed; skipping company', { orgId: org.id, message: priorErr.message })
      return { rung: 0 }
    }
    for (const r of (prior ?? []) as Array<{ recipient_user_id: string; data: { day?: string } | null }>) if (r.data?.day === today) already.add(r.recipient_user_id)
  }

  let rung = 0
  for (const [userId, what] of Array.from(toRing.entries())) {
    if (already.has(userId)) continue
    const { title, body } = nudgeText(what.visits, what.clocked, what.crew, willRoll, what.notDone, crewListFailed)
    // The notification goes in FIRST; the unique index (person + company day) turns a second run into a no-op.
    const { error } = await db.from('notifications').insert({
      recipient_user_id: userId,
      actor_user_id: null,
      type: 'eod_open_work',
      title,
      body,
      link_url: what.visits.length ? `/ops/schedule?view=visits&day=${today}` : what.crew.length || what.notDone.length ? `/ops/schedule?view=week&day=${today}` : '/admin/time',
      data: { day: today },
    })
    if (error) {
      if (error.code !== '23505') console.error('[schedule-nightly] bell failed', { orgId: org.id, message: error.message })
      continue
    }
    rung++
    // Loaded when needed: the push module pulls in a JWT library.
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    sendPushToUserBackground(userId, title, body, { type: 'eod_open_work', url: '/today' })
  }
  return { rung }
}
