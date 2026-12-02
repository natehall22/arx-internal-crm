/**
 * The Work board's two company settings (Settings → Job setup → Work board, owners only): "Stuck after N days" per stage
 * (`orgs.settings.workBoardTargets`) and the company's "Default job owner" (`orgs.settings.defaultJobOwner.userId`). ONE reader and ONE
 * writer; both write through mergeOrgSettings at their own path (it refuses top-level writes, so no generic save can touch them).
 * Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadJobOwnerCandidates } from '@/lib/job-owner'
import { mergeOrgSettings } from '@/lib/org-settings'
import { TARGET_KEYS, parseWorkBoardTargets, type WorkBoardTargets } from '@/lib/ops-groups'

export type WorkBoardSettings = {
  targets: WorkBoardTargets
  /** An active office / production person of this company, or null. A stored id that is no longer such a person reads as null (with `defaultOwnerProblem`). */
  defaultOwnerId: string | null
  defaultOwnerProblem: string | null
}

export async function loadWorkBoardSettings(admin: SupabaseClient, orgId: string): Promise<WorkBoardSettings> {
  const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
  const settings = ((data as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}) as Record<string, unknown>
  const targets = parseWorkBoardTargets(settings.workBoardTargets)
  const stored = (settings.defaultJobOwner as { userId?: unknown } | undefined)?.userId
  if (typeof stored !== 'string' || !stored) return { targets, defaultOwnerId: null, defaultOwnerProblem: null }
  // Checked on every read: the person may have been deactivated or moved since it was saved.
  const candidates = await loadJobOwnerCandidates(admin, orgId).catch(() => null)
  if (candidates && candidates.some((c) => c.id === stored)) return { targets, defaultOwnerId: stored, defaultOwnerProblem: null }
  console.warn('work board: the default job owner is not an active office person of this company; jobs without an owner show "No owner"')
  return { targets, defaultOwnerId: null, defaultOwnerProblem: candidates ? 'The saved default job owner is no longer an active person. Pick another.' : null }
}

export type WorkBoardSave = { targets?: Partial<Record<keyof WorkBoardTargets, unknown>>; defaultOwnerId?: string | null }

/** Validates, then saves each part at its own path. Returns a plain error message, or null. */
export async function saveWorkBoardSettings(admin: SupabaseClient, orgId: string, input: WorkBoardSave): Promise<string | null> {
  if (input.targets) {
    const set: Record<string, number> = {}
    for (const key of TARGET_KEYS) {
      if (!(key in input.targets)) continue
      const v = input.targets[key]
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 365) return 'Days must be a whole number from 1 to 365'
      set[key] = v
    }
    if (Object.keys(set).length > 0) {
      const { error } = await mergeOrgSettings(admin, orgId, set, { path: ['workBoardTargets'] })
      if (error) return 'Could not save'
    }
  }
  if (input.defaultOwnerId !== undefined) {
    if (input.defaultOwnerId !== null) {
      const candidates = await loadJobOwnerCandidates(admin, orgId)
      if (!candidates.some((c) => c.id === input.defaultOwnerId)) return 'Pick an active office or production person'
    }
    const { error } = await mergeOrgSettings(admin, orgId, { userId: input.defaultOwnerId }, { path: ['defaultJobOwner'] })
    if (error) return 'Could not save'
  }
  return null
}
