/**
 * "My pay": one person's own view of the payroll, from the same engine as "Pay this week".
 *   This week — their lines on the open week (draft) or the approved week, with the math
 *   Coming    — jobs credited to them that are not payable yet, with the reason and an estimate
 *   Paid      — their last approved weeks, line by line
 * Only the signed-in person's rows ever leave this module (the engine plans the whole org; everything else is dropped
 * before composing).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { roundMoney } from '@/lib/money'
import { lastCutoffAtOrBefore, nextWeekCutoff, WEEKDAY_NAMES, weekdayOfYmd, type PayWeekSchedule } from '@/lib/payroll-week-schedule'
import { loadPeriodAdjustments } from '@/lib/payroll-adjustments'
import { loadAdvances } from '@/lib/payroll-advances'
import { newPlanReads, planPayrollPeriod, type PlannedJob, type PlanReads } from '@/lib/payroll-period-materialization'
import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'
import { ymdInZone } from '@/lib/timezone'
import { loadMinimumDecisions } from '@/lib/payroll-weekly-minimum'
import type { PlanDayCache } from '@/lib/payroll-hours'
import { sameDisputeLine } from '@/lib/my-pay-dispute-key'
import { adjustmentPayTypeLabel, adjustmentReasonVisible, jobLineLabel, readPaySheetSettings } from '@/lib/payroll-pay-sheet'
import { composeWeek, loadJobs, loadWeekMinimums, payWeekAt, placePeriod, planWeekAdvances, loadUnits, UNSAVED_WEEK_ID, payoutRoleWord, type PayWeekLine, type PayWeekPeriod } from '@/lib/payroll-pay-week'

export type MyPayJob = { key: string; title: string; why: string; amount: number; math: string; jobId?: string; lineKind: string; /** The pay-type word shown instead of the kind for a job-tied fix (Commission / Withholding). */ typeWord?: string; /** 'advance_recovery', 'fix'… on an adjustment line. */ adjustmentKind?: string }

export type MyPayDispute = { id: string; label: string; jobId: string | null; periodId: string | null; message: string; status: string; reply: string | null; createdAt: string }

export type MyPay = {
  name: string
  /** The big number: what is (or will be) on the next check. */
  headline: { amount: number; state: 'draft' | 'approved'; payDate: string; /** Last day of the week that check is for. */ weekEnding?: string }
  /** The week "This week" is drawn from: its questions are saved against it, so they keep matching once it is paid. null when no week exists yet. */
  currentPeriodId: string | null
  thisWeek: MyPayJob[]
  coming: MyPayJob[]
  comingTotal: number
  paid: Array<{ periodId: string; payDate: string; total: number; lines: MyPayJob[] }>
  disputes: MyPayDispute[]
  /** Fixes the office queued on next week's check. */
  nextWeekFixes: Array<{ id: string; amount: number; /** The job's number, customer and street (when the fix is tied to a job). */ label: string; /** The office's typed reason: '' unless the company turned show math on. */ reason: string }>
}

const payWeekdayWord = (ymd: string) => WEEKDAY_NAMES[weekdayOfYmd(ymd)] ?? 'next'

/**
 * A line tied to a job is named like the pay sheet (`jobLineLabel`). The office's typed reason on a fix is shown only when the company's
 * pay sheet has show math on (the same rule as the pay sheet); system lines (advances, carried balance) keep their own sentence.
 */
const line = (l: PayWeekLine, why: string, i: number, showMath: boolean): MyPayJob => ({
  key: `${l.kind}-${l.jobId ?? ''}-${i}`,
  title: (l.jobId || l.adjustmentKind === 'recurring_commission' ? jobLineLabel(l) : '') || l.what || l.kind,
  why,
  amount: l.amount,
  math: l.kind === 'Adjustment' && !adjustmentReasonVisible(l.adjustmentKind, showMath) ? '' : l.math,
  jobId: l.jobId,
  lineKind: l.kind,
  ...(l.adjustmentKind ? { adjustmentKind: l.adjustmentKind } : {}),
  ...(l.kind === 'Adjustment' && (l.jobId || l.adjustmentKind === 'recurring_commission') ? { typeWord: adjustmentPayTypeLabel({ kind: l.adjustmentKind ?? 'fix', jobId: l.jobId, amount: l.amount }, {}) } : {}),
})

/** Everything of this person's on a week that does not depend on the commission plan, so it is read while the plan is worked out. */
function readMyWeek(admin: SupabaseClient, orgId: string, userId: string, period: PayWeekPeriod, planCache: PlanDayCache) {
  const reads = Promise.all([
    admin.from('payroll_rep_hours').select('regular_hours, overtime_hours, hourly_rate_snapshot, hourly_earnings').eq('org_id', orgId).eq('payroll_period_id', period.id).eq('user_id', userId).maybeSingle(),
    admin.from('payroll_bonus_lines').select('id, bonus_type, amount, description, status').eq('org_id', orgId).eq('payroll_period_id', period.id).eq('user_id', userId).in('status', ['approved', 'paid']),
    loadPeriodAdjustments(admin, orgId, period.id),
    period.status === 'open' ? loadAdvances(admin, orgId, { userIds: [userId] }) : [],
    loadUnits(admin, orgId, period, [userId], planCache),
    loadMinimumDecisions(admin, orgId, period.id),
  ])
  // Awaited later: a read that fails meanwhile is thrown there, never an unhandled rejection.
  reads.catch(() => undefined)
  return reads
}

async function myWeekLines(admin: SupabaseClient, orgId: string, userId: string, period: PayWeekPeriod, rows: Parameters<typeof composeWeek>[0]['rows'], name: string, active: boolean, planCache: PlanDayCache = new Map(), started?: ReturnType<typeof readMyWeek>) {
  const draft = period.status === 'open'
  const jobIds = Array.from(new Set(rows.map((r) => r.job_id)))
  const [{ data: hoursRow, error: hoursError }, { data: bonusRows, error: bonusError }, stored, advances, units, decisions] = await (started ?? readMyWeek(admin, orgId, userId, period, planCache))
  // As on the Pay screen: an open week's advance repayment is planned below, never read from a stored pending line.
  const adjustments = stored.filter((a) => a.userId === userId && !(draft && a.kind === 'advance_recovery' && a.periodId === period.id))
  // Money that could not be read is an error, never $0.
  if (hoursError || bonusError) throw hoursError || bonusError
  // Every job named on a line (commission rows and job-tied fixes), customers loaded in one batch, company-scoped.
  const jobs = await loadJobs(admin, orgId, Array.from(new Set([...jobIds, ...adjustments.map((a) => a.jobId).filter((id): id is string => !!id)])))
  const hours = hoursRow
    ? [{ user_id: userId, full_name: name, role: '', plan_name: null, plan_type: null, hourly_rate: Number(hoursRow.hourly_rate_snapshot) || 0, regular_hours: Number(hoursRow.regular_hours) || 0, overtime_hours: Number(hoursRow.overtime_hours) || 0, hourly_earnings: Number(hoursRow.hourly_earnings) || 0, notes: null, has_entry: true }]
    : []
  const inputs: Parameters<typeof composeWeek>[0] = {
    rows,
    jobs,
    names: new Map([[userId, { name, role: '' }]]),
    hours,
    units,
    bonuses: (bonusRows ?? []).map((b) => ({ id: b.id as string, userId, amount: Number(b.amount) || 0, description: (b.description as string) ?? null, bonusType: b.bonus_type as string })),
    adjustments,
  }
  // The same weekly-minimum rule as the office's screen (basis summed from the same lines; an approved week reads what Approve stored).
  const before = composeWeek(inputs).people.find((p) => p.userId === userId)
  const { minimums, notMet } = await loadWeekMinimums(admin, orgId, period, [{ id: userId, active }], new Map([[userId, before?.lines ?? []]]), undefined, planCache, Promise.resolve(decisions))
  const mine = composeWeek({ ...inputs, minimums }).people.find((p) => p.userId === userId) ?? null
  if (!mine || advances.length === 0) return mine
  const recovery = await planWeekAdvances(admin, orgId, period, advances, new Map([[userId, mine.raw]]), notMet, undefined, planCache)
  if (recovery.adjustments.length === 0) return mine
  return composeWeek({ ...inputs, minimums, adjustments: [...adjustments, ...recovery.adjustments] }).people.find((p) => p.userId === userId) ?? null
}

/** The org-wide plan is the expensive part and identical for every rep: share it for a short while. */
const PLAN_TTL_MS = 30_000
const planCache = new Map<string, { at: number; plan: Promise<Awaited<ReturnType<typeof planPayrollPeriod>>> }>()
function cachedPlan(admin: SupabaseClient, orgId: string, period: PayWeekPeriod, now: Date, reads: PlanReads) {
  const key = `${orgId}:${period.id}:${period.cutoffAt}`
  const hit = planCache.get(key)
  if (hit && Date.now() - hit.at < PLAN_TTL_MS) return hit.plan
  // Same inputs as the Pay screen (time zone + late-money window), so a rep's number is the office's number.
  const plan = planPayrollPeriod(admin, { orgId, periodId: period.id, includeWaiting: true, timeZone: period.clock.timeZone, lateFundingUntil: period.lateFundingUntil, now, reads, period: { id: period.id, cutoff_at: period.cutoffAt, scheduled_pay_date: period.payDate, status: period.status } })
  planCache.set(key, { at: Date.now(), plan })
  plan.catch(() => planCache.delete(key))
  return plan
}

/** Who has "My pay": a commission/hourly role, or anyone who already has a pay plan or pay history. */
export async function canSeeMyPay(admin: SupabaseClient, orgId: string, userId: string, role: string | null | undefined): Promise<boolean> {
  if (COMMISSION_ROLES.has(String(role || '').toLowerCase().trim())) return true
  const [{ count: plans }, { count: lines }] = await Promise.all([
    admin.from('user_comp_plans').select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('user_id', userId),
    admin.from('payroll_payout_lines').select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('user_id', userId),
  ])
  return (plans ?? 0) > 0 || (lines ?? 0) > 0
}

/** A commission line on a job that is finished and paid for, with the moment both were true. */
export type EarnedLine = { jobId: string; at: string; amount: number }

type MyWeek = {
  name: string
  active: boolean
  showMath: boolean
  schedule: PayWeekSchedule
  period: PayWeekPeriod
  draft: boolean
  /** Payday is behind us in the company's own zone. */
  paydayPassed: boolean
  /** What is (or will be) on the check: never below $0. */
  amount: number
  lines: PayWeekLine[]
  coming: MyPayJob[]
  /** Finished and paid-for commission not on an approved week yet. */
  earned: EarnedLine[]
}

/**
 * One person's current check and everything of theirs still to come. A failed read throws.
 *  - The check is the week that just ended: the plan while it is open, the stored lines once approved. Once its payday has passed with
 *    nothing of theirs on it, it moves on to the running week. A passed payday that does have pay stays until the office approves it.
 *  - Still to come is every other sold job, from the RUNNING week's plan: that one also holds jobs sold after the last week closed. A
 *    job on the check is left out, and a job on an approved week is never planned again, so nothing is counted twice.
 * `period: null` = this company has never opened a pay week.
 */
export async function loadMyWeek(admin: SupabaseClient, orgId: string, userId: string, now: Date): Promise<MyWeek | { name: string; period: null; earned: EarnedLine[] }> {
  const [{ data: me, error: meError }, schedule, { data: orgRow }] = await Promise.all([
    admin.from('users').select('full_name, active').eq('id', userId).eq('org_id', orgId).maybeSingle(),
    loadPayWeekSchedule(admin, orgId),
    admin.from('orgs').select('settings').eq('id', orgId).maybeSingle(),
  ])
  if (meError) throw meError
  const active = me?.active !== false
  const name = (me?.full_name as string) || 'You'
  const showMath = readPaySheetSettings(orgRow?.settings).showMath
  const today = ymdInZone(now, schedule.timeZone)
  // Both weeks are read together. The running one follows the ended one's own stored cutoff (hand-typed on an old week), so it is
  // read again in the rare case that points at another moment.
  const endedTarget = lastCutoffAtOrBefore(now, schedule)
  const guess = nextWeekCutoff(endedTarget, schedule)
  const [ended, guessed] = await Promise.all([payWeekAt(admin, orgId, endedTarget, schedule), payWeekAt(admin, orgId, guess, schedule)])
  const upcoming = nextWeekCutoff(ended.cutoffAt, schedule)
  const running = upcoming.getTime() === guess.getTime() ? guessed : await payWeekAt(admin, orgId, upcoming, schedule)
  // One request's reads, shared by the two weeks' plans and this person's own lines. Never kept.
  const reads = newPlanReads()
  const canMoveOn = ended.payDate < today && running.status === 'open'
  const endedReads = readMyWeek(admin, orgId, userId, ended, reads.plans)
  const runningReads = canMoveOn ? readMyWeek(admin, orgId, userId, running, reads.plans) : undefined
  // A running week somebody approved early is planned as if it were not stored: what it paid is never planned again.
  const [endedPlan, runningPlan] = await Promise.all([
    ended.status === 'open' ? cachedPlan(admin, orgId, ended, now, reads) : null,
    cachedPlan(admin, orgId, running.status === 'open' ? running : { ...running, id: UNSAVED_WEEK_ID, status: 'open' }, now, reads),
  ])
  const mineIn = (jobs: PlannedJob[]) => jobs.flatMap((j) => j.rows).filter((r) => r.user_id === userId)
  const earnedIn = (jobs: PlannedJob[]): EarnedLine[] => jobs.flatMap((j) => mineIn([j]).map((r) => ({ jobId: j.job.id, at: j.eligibleAt, amount: roundMoney(Number(r.net_amount) || 0) })))
  // What the ended week pays them: the plan while it is open, the stored lines once approved.
  let rows: Parameters<typeof composeWeek>[0]['rows']
  if (endedPlan) rows = mineIn(endedPlan.jobs)
  else {
    const { data, error } = await admin.from('payroll_payout_lines').select('job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot').eq('org_id', orgId).eq('payroll_period_id', ended.id).eq('user_id', userId)
    if (error) throw error
    rows = (data ?? []) as typeof rows
  }
  // Stored lines count too: the shared running plan can be a few seconds older than an approval.
  const onEnded = new Set([...(endedPlan?.jobs ?? []).map((j) => j.job.id), ...rows.map((r) => r.job_id)])
  const afterEnded = runningPlan.jobs.filter((j) => !onEnded.has(j.job.id))
  const earned = [...earnedIn(endedPlan?.jobs ?? []), ...earnedIn(afterEnded)]

  if (ended.id === UNSAVED_WEEK_ID) {
    const { data: any, error } = await admin.from('payroll_periods').select('id').eq('org_id', orgId).limit(1)
    if (error) throw error
    if (!any?.length) return { name, period: null, earned }
  }

  // Names for every job that can be shown as still to come, read while the check is added up.
  const mine = (rows: PlannedJob['rows']) => rows.some((r) => r.user_id === userId)
  const [endedPerson, info] = await Promise.all([
    myWeekLines(admin, orgId, userId, ended, rows, name, active, reads.plans, endedReads),
    loadJobs(admin, orgId, [...afterEnded, ...runningPlan.waiting].filter((j) => mine(j.rows)).map((j) => j.job.id)),
  ])
  let period = ended
  let person = endedPerson
  const movedOn = !person?.lines.length && canMoveOn
  if (movedOn) {
    period = running
    person = await myWeekLines(admin, orgId, userId, running, mineIn(afterEnded), name, active, reads.plans, runningReads)
  }

  const later: Array<{ job: PlannedJob['job']; why: string; rows: PlannedJob['rows'] }> = [
    ...(movedOn ? [] : afterEnded.map((j) => ({ job: j.job, why: `Ready. On the ${payWeekdayWord(running.payDate)} check (${running.payDate}).`, rows: j.rows }))),
    ...runningPlan.waiting.map((w) => ({ job: w.job, why: w.reasonText, rows: w.rows })),
  ].filter((j) => !onEnded.has(j.job.id) && mine(j.rows))
  const coming = later.flatMap(({ job, why, rows }) =>
    rows.filter((r) => r.user_id === userId).map((r): MyPayJob => {
      const j = info.get(job.id)
      return {
        key: `c-${job.id}-${r.participant_role}`,
        title: jobLineLabel({ jobNumber: job.job_number, customer: j?.customer_name, address: j?.address_text }) || job.job_number,
        why,
        amount: roundMoney(Number(r.net_amount) || 0),
        math: `Estimate: ${payoutRoleWord(r.participant_role)} line on this job`,
        jobId: job.id,
        lineKind: 'Commission',
      }
    })
  )
  return { name, active, showMath, schedule, period, draft: period.status === 'open', paydayPassed: period.payDate < today, amount: roundMoney(Math.max(0, person?.raw ?? 0)), lines: person?.lines ?? [], coming, earned }
}

export async function loadMyPay(admin: SupabaseClient, orgId: string, userId: string, now: Date): Promise<MyPay> {
  const week = await loadMyWeek(admin, orgId, userId, now)
  if (!week.period) {
    // No week exists yet (nobody has opened Payroll): nothing is on a check.
    return { name: week.name, headline: { amount: 0, state: 'draft', payDate: '' }, currentPeriodId: null, thisWeek: [], coming: [], comingTotal: 0, paid: [], disputes: [], nextWeekFixes: [] }
  }
  const { name, active, showMath, schedule, period, draft, amount, coming } = week
  const thisWeek = week.lines.map((l, i) => line(l, draft ? `On the ${payWeekdayWord(period.payDate)} check (${period.payDate}).` : `Approved. Paid ${period.payDate}.`, i, showMath))

  // Paid history: the last approved weeks (never the open one)
  const { data: past } = await admin.from('payroll_periods').select('id, cutoff_at, scheduled_pay_date, status, period_label, units_frozen_at').eq('org_id', orgId).in('status', ['locked', 'paid']).neq('id', period.id).order('cutoff_at', { ascending: false }).limit(6)
  const paid: MyPay['paid'] = []
  for (const p of past ?? []) {
    const pp: PayWeekPeriod = await placePeriod(admin, orgId, p as never, schedule)
    const { data } = await admin.from('payroll_payout_lines').select('job_id, user_id, participant_role, gross_amount, net_amount, comp_plan_snapshot').eq('org_id', orgId).eq('payroll_period_id', pp.id).eq('user_id', userId)
    const pers = await myWeekLines(admin, orgId, userId, pp, (data ?? []) as Parameters<typeof composeWeek>[0]['rows'], name, active)
    if (!pers || (pers.lines.length === 0 && pers.raw === 0)) continue
    paid.push({ periodId: pp.id, payDate: pp.payDate, total: pers.total, lines: pers.lines.map((l, i) => line(l, `Paid ${pp.payDate}.`, i, showMath)) })
  }

  const { data: dis } = await admin.from('payroll_disputes').select('id, line_label, job_id, payroll_period_id, message, status, reply, created_at').eq('org_id', orgId).eq('user_id', userId).order('created_at', { ascending: false }).limit(20)

  // Fixes the office queued on next week
  const next = await admin.from('payroll_periods').select('id').eq('org_id', orgId).eq('status', 'open').gt('cutoff_at', period.cutoffAt).order('cutoff_at', { ascending: true }).limit(1)
  const nextId = !draft ? ((next.data ?? [])[0]?.id as string | undefined) : undefined
  const nextFixes = nextId ? (await loadPeriodAdjustments(admin, orgId, nextId)).filter((a) => a.userId === userId) : []
  const nextJobs = await loadJobs(admin, orgId, Array.from(new Set(nextFixes.map((a) => a.jobId).filter((id): id is string => !!id))))
  const nextWeekFixes = nextFixes.map((a) => {
    const j = a.jobId ? nextJobs.get(a.jobId) : undefined
    return { id: a.id, amount: a.amount, label: j ? jobLineLabel({ jobNumber: j.job_number, customer: j.customer_name, address: j.address_text }) : jobLineLabel({ customer: a.customer, address: a.address }), reason: adjustmentReasonVisible(a.kind, showMath) ? a.reason : '' }
  })

  return {
    name,
    headline: { amount, state: draft ? 'draft' : 'approved', payDate: period.payDate, weekEnding: period.weekEnding },
    currentPeriodId: period.id === UNSAVED_WEEK_ID ? null : period.id,
    thisWeek,
    coming,
    comingTotal: roundMoney(coming.reduce((s, c) => s + c.amount, 0)),
    paid,
    disputes: (dis ?? []).map((d) => ({ id: d.id as string, label: d.line_label as string, jobId: (d.job_id as string) ?? null, periodId: (d.payroll_period_id as string) ?? null, message: d.message as string, status: d.status as string, reply: (d.reply as string) ?? null, createdAt: d.created_at as string })),
    nextWeekFixes,
  }
}

export async function fileDispute(
  admin: SupabaseClient,
  input: { orgId: string; userId: string; label: string; message: string; periodId?: string | null; jobId?: string | null }
): Promise<{ ok: true; id: string } | { ok: false; status: number; error: string }> {
  const message = input.message.trim()
  const label = input.label.trim().slice(0, 200)
  if (!message || message.length > 1000) return { ok: false, status: 400, error: 'Tell us what looks wrong (a sentence or two).' }
  if (!label) return { ok: false, status: 400, error: 'Pick the line first.' }
  // The job / week must exist in this org — a rep cannot attach a note to someone else's data.
  if (input.jobId) {
    const { data } = await admin.from('production_jobs').select('id').eq('id', input.jobId).eq('org_id', input.orgId).maybeSingle()
    if (!data) return { ok: false, status: 404, error: 'Job not found' }
  }
  if (input.periodId) {
    const { data } = await admin.from('payroll_periods').select('id').eq('id', input.periodId).eq('org_id', input.orgId).maybeSingle()
    if (!data) return { ok: false, status: 404, error: 'Week not found' }
  }
  // A rep can have a handful of open questions, not a flood (they would bury everyone else's in the office's list).
  const { count: openCount } = await admin.from('payroll_disputes').select('id', { count: 'exact', head: true }).eq('org_id', input.orgId).eq('user_id', input.userId).eq('status', 'open')
  if ((openCount ?? 0) >= 10) return { ok: false, status: 429, error: 'You have 10 open questions already. The office will answer those first.' }
  // One open question per line at a time.
  // A line with a job is the same line by job + week + kind (see lib/my-pay-dispute-key.ts); one with no job by its label.
  const { data: openRows } = await admin.from('payroll_disputes').select('id, line_label, job_id, payroll_period_id').eq('org_id', input.orgId).eq('user_id', input.userId).eq('status', 'open').limit(50)
  const open = (openRows ?? []).filter((d) => sameDisputeLine({ label: d.line_label as string, jobId: d.job_id as string | null, periodId: d.payroll_period_id as string | null }, { label, jobId: input.jobId, periodId: input.periodId }))
  if (open.length) return { ok: false, status: 409, error: 'You already asked about this line. The office will reply.' }
  const { data, error } = await admin.from('payroll_disputes').insert({ org_id: input.orgId, user_id: input.userId, payroll_period_id: input.periodId ?? null, job_id: input.jobId ?? null, line_label: label, message, status: 'open' }).select('id').single()
  if (error || !data) {
    console.error('payroll dispute insert', error)
    return { ok: false, status: 500, error: 'Could not send that. Try again.' }
  }
  return { ok: true, id: data.id as string }
}
