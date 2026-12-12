/**
 * Server reads/writes of `rep_training_progress` (migration 202612120010). Everything goes through the service client,
 * company-scoped with `orgDb`, and tolerates the table not existing yet (deploy order): reads come back empty / hidden
 * with a server warning, the write answers `missing` (the route turns that into 503).
 *
 * Who sees other people's training on Sisu (Nathan, 2026-12-12: "rep sees own; owners/managers see every trainee"), for this
 * section only (the leaderboard keeps `resolveDashboardMemberScope`):
 *   1. field roles (`resolveIsFieldRole`, runs first) → themselves only;
 *   2. admin / owner / operations, or an owner by `isOwnerProfile` (super admin) → the whole company;
 *   3. anyone with direct or indirect reports (users.manager_user_id, `collectDescendants`) → those reports + themselves;
 *   4. everyone else (closers with teammates included) → themselves only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { collectDescendants } from '@/lib/manager-hierarchy'
import { isOwnerProfile } from '@/lib/super-admin'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadUserSaleSignedAts } from '@/lib/reporting/period-metrics'
import { isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import { formatDateTimeInTimezone } from '@/lib/timezone'
import {
  emptyTrainingProgress,
  isTrainingGraduated,
  progressFromRow,
  toApiTimestamp,
  summarizeTrainingProgress,
  type TrainingProgress,
} from '@/lib/training-progress'

const TABLE = 'rep_training_progress'
const COLUMNS = 'user_id, days, checks, quiz, updated_at'

type ProgressRow = { user_id: string; days: unknown; checks: unknown; quiz: unknown; updated_at: string | null }

export type OwnTrainingProgress = TrainingProgress & { userId: string; updatedAt: string | null }

type OwnRowRead = { missing: true } | { missing: false; row: ProgressRow | null }

async function readOwnRow(admin: SupabaseClient, orgId: string, userId: string): Promise<OwnRowRead> {
  const { data, error } = await orgDb(admin, orgId).from(TABLE).select(COLUMNS).eq('user_id', userId).maybeSingle()
  if (error) {
    if (isMissingTable(error)) return { missing: true }
    throw new Error(`training progress read: ${error.message}`)
  }
  return { missing: false, row: (data as ProgressRow | null) ?? null }
}

/** The caller's own row, or empty defaults (no row yet, or the table is not there yet — logged). Other errors throw. */
export async function loadOwnTrainingProgress(admin: SupabaseClient, orgId: string, userId: string): Promise<OwnTrainingProgress> {
  const read = await readOwnRow(admin, orgId, userId)
  if (read.missing) {
    console.warn(`[training-progress] ${TABLE} is not there yet (migration 202612120010 not applied); answering empty progress`)
    return { ...emptyTrainingProgress(), userId, updatedAt: null }
  }
  return { ...progressFromRow(read.row), userId, updatedAt: toApiTimestamp(read.row?.updated_at) }
}

export type SaveTrainingProgressResult =
  | { ok: true; updatedAt: string }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'stale'; updatedAt: string | null }

/**
 * THE one writer: the caller's own row, full state, compare-and-write on `updated_at` so a stale device can never overwrite
 * newer progress. `baseUpdatedAt` = the updated_at the sender last saw (null = it never saw a row).
 *  - null base: INSERT … ON CONFLICT (org_id, user_id) DO NOTHING; no row written → stale (two first saves cannot both win).
 *  - a base: one UPDATE … WHERE updated_at is the base's millisecond; no row changed → stale (another save got there first, or no row exists).
 * The new stamp is always later than the base, so it can never equal a stamp another device still holds.
 * `value` must already be validated.
 */
export async function saveOwnTrainingProgress(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  value: TrainingProgress,
  baseUpdatedAt: string | null
): Promise<SaveTrainingProgressResult> {
  const db = orgDb(admin, orgId)
  const nowMs = Date.now()
  const baseMs = baseUpdatedAt ? Date.parse(baseUpdatedAt) : -Infinity
  const updatedAt = new Date(Math.max(nowMs, baseMs + 1)).toISOString()
  const fields = { days: value.days, checks: value.checks, quiz: value.quiz, updated_at: updatedAt }

  const stale = async (): Promise<SaveTrainingProgressResult> => {
    const read = await readOwnRow(admin, orgId, userId)
    if (read.missing) return { ok: false, reason: 'missing' }
    return { ok: false, reason: 'stale', updatedAt: toApiTimestamp(read.row?.updated_at) }
  }
  const missing = (): SaveTrainingProgressResult => {
    console.warn(`[training-progress] ${TABLE} is not there yet (migration 202612120010 not applied); refusing the save`)
    return { ok: false, reason: 'missing' }
  }

  if (baseUpdatedAt === null) {
    // INSERT … ON CONFLICT (org_id, user_id) DO NOTHING: 0 rows back = a row already exists → stale.
    const { data, error } = await db
      .from(TABLE)
      .upsert({ user_id: userId, ...fields }, { onConflict: 'org_id,user_id', ignoreDuplicates: true })
      .select('updated_at')
    if (error) {
      if (isMissingTable(error)) return missing()
      throw new Error(`training progress insert: ${error.message}`)
    }
    if (!Array.isArray(data) || data.length !== 1) return stale()
    return { ok: true, updatedAt }
  }

  // One conditional UPDATE. The match is the base's millisecond (base ≤ updated_at < base + 1 ms), i.e. exactly "the stored
  // stamp shown in the API format equals the base": a row stamped with microseconds (a hand edit) can still be saved over.
  const { data, error } = await db
    .from(TABLE)
    .update(fields)
    .eq('user_id', userId)
    .gte('updated_at', baseUpdatedAt)
    .lt('updated_at', new Date(baseMs + 1).toISOString())
    .select('updated_at')
  if (error) {
    if (isMissingTable(error)) return missing()
    throw new Error(`training progress update: ${error.message}`)
  }
  if (!Array.isArray(data) || data.length !== 1) return stale()
  return { ok: true, updatedAt }
}

export type SisuTrainingCard = {
  currentDay: number | null
  quizzesPassed: number
  allDaysDone: boolean
  graduated: boolean
}

export type SisuTrainee = SisuTrainingCard & {
  userId: string
  name: string
  hasSale: boolean
  /** updated_at in the company's time zone, e.g. "Thu, Dec 10 at 4:05 PM"; null if never saved. */
  lastActive: string | null
}

export type SisuTrainingView = {
  /** The viewer's own card; null when they have no progress row (or the table is not there). */
  self: SisuTrainingCard | null
  /** Trainees the viewer may see (never for field roles); null = do not show the list. */
  trainees: SisuTrainee[] | null
}

const HIDDEN: SisuTrainingView = { self: null, trainees: null }

export type SisuTrainingViewer = {
  id: string
  org_id: string
  role: string
  custom_role_id?: string | null
  is_super_admin?: boolean | null
  active?: boolean | null
}

/** Roles that see every trainee in the company. Its own list on purpose: the payroll set has the same members but must never grow. */
const TRAINING_ORG_WIDE_ROLES = new Set(['admin', 'owner', 'operations'])
/** Levels followed down the manager chain (same cap as isUserInManagerHierarchy's walk up). */
const HIERARCHY_MAX_DEPTH = 24

/**
 * Sisu's training data for one viewer. Never throws: any failure (table missing, read error) hides the card and the list,
 * so Sisu always renders.
 */
export async function loadSisuTrainingView(admin: SupabaseClient, viewer: SisuTrainingViewer): Promise<SisuTrainingView> {
  try {
    const db = orgDb(admin, viewer.org_id)
    const isField = await resolveIsFieldRole(admin, viewer)

    const orgWide = !isField && (TRAINING_ORG_WIDE_ROLES.has(String(viewer.role || '').toLowerCase()) || isOwnerProfile(viewer))
    let rowsQuery = db.from(TABLE).select(COLUMNS)
    if (isField) rowsQuery = rowsQuery.eq('user_id', viewer.id)
    const { data, error } = await rowsQuery
    if (error) {
      if (isMissingTable(error)) {
        console.warn(`[training-progress] ${TABLE} is not there yet; Sisu hides the training card`)
      } else {
        console.error('[training-progress] Sisu read failed; hiding the training card', error)
      }
      return HIDDEN
    }
    let rows = (data ?? []) as ProgressRow[]
    if (!isField && !orgWide) {
      // Own row + rows of people under the viewer in the manager chain: ONE company-scoped read of the hierarchy, walked
      // down in memory (cycle-safe, depth-capped). A read error throws → the section is hidden (fail closed).
      const { data: chain, error: chainError } = await db.from('users').select('id, manager_user_id')
      if (chainError) throw new Error(`training progress hierarchy: ${chainError.message}`)
      const userMap = new Map<string, string | null>(
        ((chain ?? []) as Array<{ id: string; manager_user_id: string | null }>).map((u) => [u.id, u.manager_user_id])
      )
      const allowed = collectDescendants(viewer.id, userMap, HIERARCHY_MAX_DEPTH)
      allowed.add(viewer.id)
      rows = rows.filter((r) => allowed.has(r.user_id))
    }
    if (rows.length === 0) return HIDDEN

    // Names and active flag, company-scoped. Deactivated people drop off the list (their row is kept).
    const ids = rows.map((r) => r.user_id)
    const { data: userRows, error: usersError } = await db.from('users').select('id, full_name, active').in('id', ids)
    if (usersError) throw new Error(`training progress users: ${usersError.message}`)
    const userById = new Map<string, { full_name: string | null; active: boolean | null }>()
    for (const u of (userRows ?? []) as Array<{ id: string; full_name: string | null; active: boolean | null }>) userById.set(u.id, u)

    const visible = rows.filter((r) => r.user_id === viewer.id || (userById.has(r.user_id) && userById.get(r.user_id)!.active !== false))
    const [timezone, saleCounts] = await Promise.all([
      loadOrgTimeZone(admin, viewer.org_id),
      Promise.all(visible.map((r) => loadUserSaleSignedAts(admin, viewer.org_id, r.user_id).then((s) => s.length))),
    ])

    let self: SisuTrainingCard | null = null
    const trainees: SisuTrainee[] = []
    visible.forEach((r, i) => {
      const summary = summarizeTrainingProgress(progressFromRow(r))
      const card: SisuTrainingCard = { ...summary, graduated: isTrainingGraduated(summary, saleCounts[i]) }
      if (r.user_id === viewer.id) self = card
      trainees.push({
        ...card,
        userId: r.user_id,
        name: userById.get(r.user_id)?.full_name || 'Unnamed',
        hasSale: saleCounts[i] > 0,
        lastActive: r.updated_at ? formatDateTimeInTimezone(r.updated_at, timezone) : null,
      })
    })
    trainees.sort((a, b) => a.name.localeCompare(b.name))

    // Field roles never get a list; anyone else gets one only when it holds someone besides themselves.
    const showList = !isField && trainees.some((t) => t.userId !== viewer.id)
    return { self, trainees: showList ? trainees : null }
  } catch (e) {
    console.error('[training-progress] Sisu training view failed; hiding it', e)
    return HIDDEN
  }
}
