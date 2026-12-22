/**
 * How a person judged one in-app AI draft (server only). Groundwork for The Gopher (the platform's own AI, later): the
 * signal can only be captured when it happens, so it is captured from now on, in the company's OWN audit trail.
 *
 * Reuses what exists, adds no second log:
 *   - the draft is its `ai_audit_log` row (written by the AI door, `aiRunId` = that row's id, handed to the screen);
 *   - the feedback goes in `ai_message_feedback` (the chat thumbs table), one row per person per draft
 *     (UNIQUE org_id, audit_id, user_id), so a double tap or a retry changes nothing and a later outcome merges into it.
 * Stored: thumbs up/down, an optional short reason (200 chars), and the outcome (used as is / used after editing / not
 * used). The draft text itself is NOT stored (the door's rule: prompts and answers are never stored).
 * Whether a company's rows may ever be used for training is `aiTrainingAllowed` (lib/ai/training.ts); capture runs regardless.
 * Before migration 202612220160 the write fails and the route answers 503 "not ready"; nothing else changes.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'

export const AI_FEEDBACK_OUTCOMES = ['used', 'used_edited', 'not_used'] as const
export type AiFeedbackOutcome = (typeof AI_FEEDBACK_OUTCOMES)[number]
export type AiFeedbackRating = 'up' | 'down'
export const AI_FEEDBACK_REASON_MAX = 200

export type AiFeedbackInput = { runId?: unknown; rating?: unknown; reason?: unknown; outcome?: unknown }
export type AiFeedbackResult = { ok: true } | { ok: false; status: number; error: string; code?: 'not_ready' }

/** Missing column / table / unique key = migration 202612220160 not applied yet. */
const NOT_READY_CODES = new Set(['42703', '42P01', '42P10', 'PGRST204', 'PGRST205'])

function runIdOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : NaN
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function cleanReason(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string') return undefined
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_FEEDBACK_REASON_MAX)
  return t || null
}

/** Validates, checks the run is the caller's own successful AI draft in this company, then upserts. */
export async function recordAiFeedback(admin: SupabaseClient, who: { orgId: string; userId: string }, input: AiFeedbackInput): Promise<AiFeedbackResult> {
  const runId = runIdOf(input.runId)
  if (!runId) return { ok: false, status: 400, error: 'Invalid AI run' }
  const rating = input.rating === undefined ? undefined : input.rating === 'up' || input.rating === 'down' ? (input.rating as AiFeedbackRating) : null
  if (rating === null) return { ok: false, status: 400, error: 'Invalid rating' }
  const outcome =
    input.outcome === undefined ? undefined : (AI_FEEDBACK_OUTCOMES as readonly unknown[]).includes(input.outcome) ? (input.outcome as AiFeedbackOutcome) : null
  if (outcome === null) return { ok: false, status: 400, error: 'Invalid outcome' }
  if (rating === undefined && outcome === undefined) return { ok: false, status: 400, error: 'Nothing to save' }
  const reason = cleanReason(input.reason)

  const db = orgDb(admin, who.orgId)
  // Only the person who got the draft, in this company, about a draft that was actually shown (result ok, an `ai:` task).
  const { data: run, error: runError } = await db.from('ai_audit_log').select('id, user_id, tool, result').eq('id', runId).maybeSingle()
  if (runError) {
    console.error('[ai-feedback] run lookup failed', runError.message)
    return { ok: false, status: 500, error: 'Could not save feedback' }
  }
  const r = run as { user_id?: string | null; tool?: string; result?: string } | null
  if (!r || r.user_id !== who.userId || !String(r.tool ?? '').startsWith('ai:') || r.result !== 'ok') return { ok: false, status: 404, error: 'AI run not found' }

  const row: Record<string, unknown> = { user_id: who.userId, audit_id: runId, updated_at: new Date().toISOString() }
  if (rating !== undefined) row.rating = rating
  if (outcome !== undefined) row.outcome = outcome
  if (reason !== undefined) row.reason = reason
  // org-scope-ok: orgDb sets org_id; the conflict key includes it.
  const { error } = await db.from('ai_message_feedback').upsert(row, { onConflict: 'org_id,audit_id,user_id' })
  if (error) {
    if (NOT_READY_CODES.has(String(error.code ?? ''))) return { ok: false, status: 503, error: 'Feedback is not set up yet', code: 'not_ready' }
    console.error('[ai-feedback] save failed', error.message)
    return { ok: false, status: 500, error: 'Could not save feedback' }
  }
  return { ok: true }
}
