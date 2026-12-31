/**
 * The win screen's one question: is there a final contest this person was in whose winner they have not been shown?
 * Seen contests are kept on the person (`users.ui_prefs.sisuWinsSeen`), so it shows once, on whatever they open Sisu
 * with. Only results from the last 14 days (the contest list's own window): switching this on replays nothing old.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadContestBoard, type ContestBoard } from '@/lib/sisu-contests-db'
import type { ContestActor } from '@/lib/sisu-contest-rules'
import { orgDb } from '@/lib/supabase/org-db'
import { setUserPref } from '@/lib/user-prefs'

export const WINS_SEEN_KEY = 'sisuWinsSeen'
const RECENT_MS = 14 * 86_400_000
const KEEP = 60

export const seenWins = (uiPrefs: unknown): string[] => {
  const v = (uiPrefs as Record<string, unknown> | null | undefined)?.[WINS_SEEN_KEY]
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** The newest unseen final result with a winner, or null. A failed read is null: no screen is better than a wrong one. */
export async function loadUnseenWin(admin: SupabaseClient, orgId: string, viewer: ContestActor, uiPrefs: unknown, now = new Date()): Promise<ContestBoard | null> {
  const db = orgDb(admin, orgId)
  const since = new Date(now.getTime() - RECENT_MS).toISOString()
  const { data, error } = await db.from('sisu_contests').select('id, settled_at').eq('status', 'settled').is('parent_id', null).gte('settled_at', since).order('settled_at', { ascending: false }).limit(20)
  if (error) return null
  const seen = new Set(seenWins(uiPrefs))
  const ids = ((data ?? []) as Array<{ id: string }>).map((c) => c.id).filter((id) => !seen.has(id))
  if (!ids.length) return null
  const entrants = await db.from('sisu_contest_entrants').select('contest_id, user_id, value').in('contest_id', ids)
  if (entrants.error) return null
  const rows = (entrants.data ?? []) as Array<{ contest_id: string; user_id: string; value: number | string | null }>
  // Mine, and somebody scored.
  const id = ids.find((c) => rows.some((r) => r.contest_id === c && r.user_id === viewer.id) && rows.some((r) => r.contest_id === c && Number(r.value ?? 0) > 0))
  if (!id) return null
  const board = await loadContestBoard(admin, orgId, viewer, id, now)
  return board && board.phase === 'settled' ? board : null
}

/** Remember that this person has seen this contest's winner. False = not this company's final contest, or not saved. */
export async function markWinSeen(admin: SupabaseClient, orgId: string, userId: string, uiPrefs: unknown, contestId: string): Promise<boolean> {
  const { data, error } = await orgDb(admin, orgId).from('sisu_contests').select('id').eq('id', contestId).eq('status', 'settled').maybeSingle()
  if (error || !data) return false
  const next = [...seenWins(uiPrefs).filter((x) => x !== contestId), contestId].slice(-KEEP)
  return (await setUserPref(admin, { userId, orgId }, WINS_SEEN_KEY, next)).ok
}
