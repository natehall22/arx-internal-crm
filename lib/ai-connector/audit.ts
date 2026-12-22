/**
 * The ONE writer of the AI audit log (`ai_audit_log`): the AI connector's tool calls AND the in-app AI door
 * (lib/ai/door.ts, `tool` = `ai:<task>`). Arguments are stored as a hash, never as text; prompts and answers are never stored.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { hashArgs } from '@/lib/ai-connector/crypto'
import { orgDb } from '@/lib/supabase/org-db'

export type AuditEntry = {
  orgId: string
  userId: string | null
  clientId: string | null
  tool: string
  recordIds?: string[]
  result: 'ok' | 'denied' | 'error' | 'rate_limited'
  args?: unknown
  detail?: string | null
  /** In-app AI door runs only (columns from migration 202612020110; left out entirely for connector rows). */
  usage?: { task: string; provider: string; model: string; inputTokens: number; outputTokens: number; costMicroUsd: number; ms: number }
}

/**
 * Throws when the row cannot be written: a tool call that cannot be logged is not answered.
 * Returns the new row's id (null if the database did not hand it back): an in-app AI draft carries it to the screen as
 * `aiRunId`, so the person's thumbs / outcome (lib/ai/feedback.ts) link to exactly this run.
 */
export async function writeAudit(admin: SupabaseClient, e: AuditEntry): Promise<number | null> {
  const { data, error } = await orgDb(admin, e.orgId).from('ai_audit_log').insert({
    user_id: e.userId,
    client_id: e.clientId,
    tool: e.tool.slice(0, 80),
    record_ids: (e.recordIds ?? []).slice(0, 50),
    result: e.result,
    args_hash: e.args === undefined ? null : hashArgs(e.args),
    detail: e.detail ? e.detail.slice(0, 300) : null,
    ...(e.usage
      ? {
          task: e.usage.task.slice(0, 80),
          provider: e.usage.provider.slice(0, 40),
          model: e.usage.model.slice(0, 80),
          input_tokens: Math.max(0, Math.round(e.usage.inputTokens)),
          output_tokens: Math.max(0, Math.round(e.usage.outputTokens)),
          cost_microusd: Math.max(0, Math.round(e.usage.costMicroUsd)),
          ms: Math.max(0, Math.round(e.usage.ms)),
        }
      : {}),
  }).select('id').maybeSingle()
  if (error) throw new Error(`audit log: ${error.message}`)
  const id = (data as { id?: unknown } | null)?.id
  return typeof id === 'number' ? id : typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : null
}

export type AuditRow = { id: number; user_id: string | null; client_id: string | null; tool: string; record_ids: string[]; result: string; detail: string | null; created_at: string }

export async function listAudit(admin: SupabaseClient, orgId: string, opts: { limit?: number; userId?: string } = {}): Promise<AuditRow[]> {
  let q = orgDb(admin, orgId).from('ai_audit_log').select('id, user_id, client_id, tool, record_ids, result, detail, created_at').order('id', { ascending: false }).limit(Math.min(opts.limit ?? 100, 200))
  if (opts.userId) q = q.eq('user_id', opts.userId)
  const { data } = await q
  return (data ?? []) as AuditRow[]
}
