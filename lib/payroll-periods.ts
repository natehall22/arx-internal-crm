import type { SupabaseClient } from '@supabase/supabase-js'

import { nextWeekCutoff, payDateFor, sameWeekEnding, weekCutoffContaining, weekLabel, type PayWeekSchedule } from '@/lib/payroll-week-schedule'
import { loadPayWeekSchedule } from '@/lib/payroll-week-schedule-server'

export type PeriodRow = {
  id: string
  period_label: string | null
  cutoff_at: string
  scheduled_pay_date: string
  status: string
  units_frozen_at?: string | null
  locked_at?: string | null
  lock_claimed_at?: string | null
}
export const PERIOD_COLS = 'id, period_label, cutoff_at, scheduled_pay_date, status, units_frozen_at, locked_at, lock_claimed_at, created_at'

/**
 * The non-cancelled week closing at `target`: its cutoff is on the same calendar date in the company's zone (hand-typed legacy
 * cutoffs at another hour still match; a week one day off — e.g. the old Wednesday next to a new Thursday — never does).
 * Earliest created first.
 */
export async function findWeekNear(admin: SupabaseClient, orgId: string, target: Date, s: Pick<PayWeekSchedule, 'timeZone'>, opts: { openOnly?: boolean } = {}): Promise<PeriodRow | null> {
  let q = admin
    .from('payroll_periods')
    .select(PERIOD_COLS)
    .eq('org_id', orgId)
    .neq('status', 'cancelled')
    .gte('cutoff_at', new Date(target.getTime() - 36 * 3_600_000).toISOString())
    .lte('cutoff_at', new Date(target.getTime() + 36 * 3_600_000).toISOString())
  if (opts.openOnly) q = q.eq('status', 'open')
  const { data, error } = await q.order('created_at', { ascending: true }).limit(10)
  if (error) throw error
  return ((data ?? []) as PeriodRow[]).find((r) => sameWeekEnding(r.cutoff_at, target, s)) ?? null
}

const SUFFIX_LIMIT = 9

/**
 * The label a new week closing at `target` gets: the plain "Week ending …" label, or — ONLY when that label (and each suffix
 * before it) is held by a CANCELLED week (an emptied old week) — the first free "(2)", "(3)" … A label held by a live week is
 * never stepped past: that is the same week (someone else just made it) or a real clash, and the caller re-reads / fails.
 */
async function labelForNewWeek(admin: SupabaseClient, orgId: string, base: string): Promise<string> {
  const candidates = [base, ...Array.from({ length: SUFFIX_LIMIT - 1 }, (_, i) => `${base} (${i + 2})`)]
  const { data, error } = await admin.from('payroll_periods').select('period_label, status').eq('org_id', orgId).in('period_label', candidates)
  if (error) throw error
  const held = new Map(((data ?? []) as Array<{ period_label: string; status: string }>).map((r) => [r.period_label, r.status]))
  for (const label of candidates) {
    const status = held.get(label)
    if (status === undefined || status !== 'cancelled') return label
  }
  return base
}

/**
 * Find-or-create the week closing at `target` (the ONE place a week row is made: Pay screen, next week, fixes, time clock).
 * The database holds one live week per cutoff (unique (org_id, cutoff_at) where not cancelled, migration 202611240010) and
 * one row per label. Two callers at once: the loser's insert hits either key (23505) and re-reads the winner's row, a few
 * times with a short wait. A failed insert never moves on to a suffixed label — a suffix is only for a label a cancelled
 * week holds (`labelForNewWeek`), so a race can never make a second live copy of the week.
 */
export async function findOrCreateWeek(admin: SupabaseClient, orgId: string, target: Date, s: PayWeekSchedule): Promise<{ id: string; status: string; cutoff_at: string }> {
  const existing = await findWeekNear(admin, orgId, target, s)
  if (existing) return existing
  const row = { org_id: orgId, cutoff_at: target.toISOString(), lock_at: target.toISOString(), scheduled_pay_date: payDateFor(target, s), status: 'open' }
  const label = await labelForNewWeek(admin, orgId, weekLabel(target, s))
  const { data, error } = await admin.from('payroll_periods').insert({ ...row, period_label: label }).select(PERIOD_COLS).single()
  if (!error && data) return data as PeriodRow
  if (error && (error as { code?: string }).code !== '23505') throw error
  for (let attempt = 0; attempt < 4; attempt++) {
    const found = await findWeekNear(admin, orgId, target, s)
    if (found) return found
    await new Promise((r) => setTimeout(r, 50 * (attempt + 1)))
  }
  throw new Error(`Could not create the pay week: "${label}" is already used by another week`)
}

/**
 * The OPEN week after the one closing at `cutoffAt`, created if it does not exist yet. "Next" is the company's CURRENT schedule:
 * after a pay-week change, the week after an old Wednesday week is the first new Sunday week (nextWeekCutoff), never another
 * Wednesday. The one place "next week" is found.
 */
export async function ensureNextOpenPeriod(admin: SupabaseClient, orgId: string, cutoffAt: string): Promise<{ id: string }> {
  const s = await loadPayWeekSchedule(admin, orgId)
  // Walk forward week by week: the first week that is OPEN takes the line; one that is already approved is skipped (a fix for an
  // old week lands on the next week that can still change); one that does not exist yet is created.
  let target = nextWeekCutoff(cutoffAt, s)
  for (let k = 1; k <= 8; k++) {
    const row = await findOrCreateWeek(admin, orgId, target, s)
    if (row.status === 'open') return { id: row.id }
    target = nextWeekCutoff(target, s)
  }
  throw new Error('Could not find an open week to put this on')
}

const LOCK_CLAIM_STALE_MS = 15 * 60 * 1000

/** A week can take or lose hours / a fix only while it is open AND no approval is mid-flight (a live lock claim). No week yet = open. */
export function periodIsEditable(p: { status?: unknown; lock_claimed_at?: unknown } | null): boolean {
  if (!p) return true
  if (p.status !== 'open') return false
  const claimed = p.lock_claimed_at ? new Date(String(p.lock_claimed_at)).getTime() : 0
  return !(claimed && Date.now() - claimed < LOCK_CLAIM_STALE_MS)
}

/** The message the payroll writers show while a week is being approved (the database refuses their write). */
export const PERIOD_CLAIMED_MESSAGE = 'This week is being approved right now. Try again in a minute.'
export const PERIOD_CLOSED_MESSAGE = 'This week is already approved, so its hours, bonuses and fixes can no longer change. Put the fix on the next open week.'

/** True when Postgres refused a payroll write for the week's state (SQLSTATE 55006: live approval claim, week already approved, or week frozen). */
export function isPeriodClaimedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return code === '55006' || (typeof message === 'string' && /payroll_period_(claimed|not_open|frozen)/.test(message))
}

/** The plain-English reason for such a refusal. */
export function periodRefusalMessage(error: unknown): string {
  const msg = String((error as { message?: unknown } | null)?.message ?? '')
  return /payroll_period_(not_open|frozen)/.test(msg) ? PERIOD_CLOSED_MESSAGE : PERIOD_CLAIMED_MESSAGE
}

/**
 * The open week for something earned at `earnedAt`: the week it belongs to if that week is still open (and not being
 * approved), else the next open week. A past week that was never opened is skipped, never revived. Null = none found.
 */
export async function pickOpenWeek(admin: SupabaseClient, orgId: string, earnedAt: Date, s: PayWeekSchedule, now: Date): Promise<{ id: string; cutoffAt: string } | null> {
  let target = weekCutoffContaining(earnedAt, s)
  for (let k = 0; k < 12; k++) {
    const row = await findWeekNear(admin, orgId, target, s)
    if (row) {
      if (periodIsEditable(row)) return { id: row.id, cutoffAt: row.cutoff_at }
    } else if (target.getTime() > now.getTime()) {
      const made = await findOrCreateWeek(admin, orgId, target, s)
      if (periodIsEditable(made as { status?: unknown })) return { id: made.id, cutoffAt: made.cutoff_at }
    }
    target = nextWeekCutoff(target, s)
  }
  return null
}
