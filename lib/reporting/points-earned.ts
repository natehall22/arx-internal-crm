/**
 * Sisu points EARNED in a period, per person: the numbers behind the points board (`rankReps`, metric 'points').
 *
 *  - Earned, never the balance: a prize asked for, delivered or given back (`source = 'redemption'`) is left out, so spending moves nobody.
 *  - Counts work, contest places and the owner's adjustments, with their sign: a correction lowers the total.
 *  - The day is the day the work was done (`work_day`; those points are added days later); any other row, the company day it was added.
 *  - An adjustment that was undone is dropped together with its undo (`adjustPoints`), whatever day each landed on.
 *  - `before`: where they stood before the period's last day. While it runs: the rows already there this morning. A period that is over: the
 *    rows of the earlier days (work of its last days is added after it ends, so "already there" would leave those days out).
 *
 * Every read is paged and throws: a board of zeros must never stand for a read that failed.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { fetchSupabaseAllPages, oneRowPerId } from '@/lib/supabase-fetch-all-pages'
import { isMissingColumn } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { ymdInZone } from '@/lib/timezone'

export const EARNED_SOURCES = ['work', 'contest_place', 'adjustment']
const UNDONE = ':undone'

type LedgerRow = { id: string; user_id: string; delta: number; created_at: string; source_key: string | null; work_day?: string | null }
export type PointsEarned = { total: Map<string, number>; before: Map<string, number> }

export async function loadPointsEarned(admin: SupabaseClient, args: { orgId: string; period: { start: Date; end: Date }; timeZone: string; before: { since: string; window: 'today' | 'last_day' } | null }): Promise<PointsEarned> {
  const ledger = orgDb(admin, args.orgId)
  const rows = (byWorkDay = true) => ledger.from('sisu_points_ledger').select(`id, user_id, delta, created_at, source_key${byWorkDay ? ', work_day' : ''}`).in('source', EARNED_SOURCES)
  const firstDay = ymdInZone(args.period.start, args.timeZone)
  const lastDay = ymdInZone(new Date(args.period.end.getTime() - 1), args.timeZone)
  const added = (byWorkDay: boolean) =>
    fetchSupabaseAllPages<LedgerRow>((from, to) => {
      const q = rows(byWorkDay).gte('created_at', args.period.start.toISOString()).lt('created_at', args.period.end.toISOString())
      return (byWorkDay ? q.is('work_day', null) : q).order('id', { ascending: true }).range(from, to)
    })
  const worked = () => fetchSupabaseAllPages<LedgerRow>((from, to) => rows().gte('work_day', firstDay).lte('work_day', lastDay).order('id', { ascending: true }).range(from, to))
  const byDay = async (): Promise<LedgerRow[]> => {
    try {
      return (await Promise.all([worked(), added(true)])).flat()
    } catch (e) {
      // Before migration 202612300100 there is no work day, and no points for work either.
      if (!isMissingColumn(e as { code?: string; message?: string }, 'work_day')) throw e
      return added(false)
    }
  }
  const [counted, undos] = await Promise.all([
    byDay(),
    fetchSupabaseAllPages<{ id: string; source_key: string }>((from, to) =>
      ledger.from('sisu_points_ledger').select('id, source_key').eq('source', 'adjustment').like('source_key', `%${UNDONE}`).order('id', { ascending: true }).range(from, to)
    ),
  ])
  const dropped = new Set(undos.flatMap((u) => [u.source_key, u.source_key.slice(0, -UNDONE.length)]))
  const out: PointsEarned = { total: new Map(), before: new Map() }
  const earlier = (r: LedgerRow) =>
    args.before?.window === 'last_day' ? (r.work_day ?? ymdInZone(new Date(r.created_at), args.timeZone)) < lastDay : args.before ? Date.parse(r.created_at) < Date.parse(args.before.since) : false
  for (const r of oneRowPerId(counted)) {
    if (r.source_key && dropped.has(r.source_key)) continue
    const points = Number(r.delta) || 0
    out.total.set(r.user_id, (out.total.get(r.user_id) ?? 0) + points)
    if (earlier(r)) out.before.set(r.user_id, (out.before.get(r.user_id) ?? 0) + points)
  }
  return out
}
