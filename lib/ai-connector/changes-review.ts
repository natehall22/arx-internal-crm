/** The person's side of an AI change: the same engine, bound to the real write tools. Called by the review page and its API only. */
import { approveChange, clientNameOf, countApproval, declineChange, loadChangeForReview } from '@/lib/ai-connector/changes'
import { batchGroupOf, isBatchApproveTool } from '@/lib/ai-connector/change-risk'
import { AI_WRITES_FEATURE, MAX_BATCH_CHANGES } from '@/lib/ai-connector/config'
import { changeToolByName } from '@/lib/ai-connector/tools'
import { ID, ToolError, type ChangePreview, type ToolContext } from '@/lib/ai-connector/tools/types'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { orgDb } from '@/lib/supabase/org-db'

/** Every change tool in the one registry (MCP_TOOLS), never a hand-kept sub-list. */
const lookup = changeToolByName

/** `ctx` comes from the person's own session; the company switch is read now. */
export async function personContext(base: Omit<ToolContext, 'writesAllowed'>): Promise<ToolContext> {
  return { ...base, writesAllowed: await isOrgFeatureOn(base.orgId, AI_WRITES_FEATURE) }
}

export const approveAiChange = (ctx: ToolContext, id: string) => approveChange(ctx, id, lookup)
export const declineAiChange = declineChange
export const loadAiChange = loadChangeForReview

export type PendingChange = { id: string; tool: string; title: string; summary: string | null; lines: Array<{ label: string; value: string }>; warnings: string[]; createdAt: string; expiresAt: string; appName: string; batchable: boolean; group: string }

/** This person's changes still waiting (unexpired), oldest first: the batch list. Only their own rows, in their company. */
export async function listPendingChanges(ctx: ToolContext, limit = MAX_BATCH_CHANGES): Promise<PendingChange[]> {
  const nowIso = new Date(ctx.now ?? Date.now()).toISOString()
  const { data } = await orgDb(ctx.admin, ctx.orgId)
    .from('ai_changes')
    .select('id, tool, client_id, preview, created_at, expires_at')
    .eq('user_id', ctx.userId)
    .eq('status', 'pending')
    .gt('expires_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(limit)
  const rows = (data ?? []) as Array<{ id: string; tool: string; client_id: string | null; preview: ChangePreview | null; created_at: string; expires_at: string }>
  const names = new Map<string | null, string>()
  for (const r of rows) if (!names.has(r.client_id)) names.set(r.client_id, await clientNameOf(ctx, r.client_id))
  return rows.map((r) => ({
    id: r.id,
    tool: r.tool,
    title: r.preview?.title ?? 'A change',
    summary: r.preview?.summary ?? null,
    lines: r.preview?.lines ?? [],
    warnings: r.preview?.warnings ?? [],
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    appName: names.get(r.client_id) ?? 'an AI app',
    batchable: isBatchApproveTool(r.tool),
    group: batchGroupOf(r.tool),
  }))
}

export type BatchItemResult = { id: string; ok: boolean; status: 'saved' | 'declined' | 'one_at_a_time' | 'refused'; summary?: string; error?: string; /** Refused for good (expired, changed, not theirs): not worth another tap. */ final?: boolean; records?: Array<{ label: string; path: string }> }

/**
 * Approve or decline several of this person's changes in one go. Each one goes through the SAME engine as the single page
 * (`approveChange` / `declineChange`: owner of the change, window, once, permission + preview re-checked, its own audit row).
 * A tool not on the batch list (change-risk.ts) is answered `one_at_a_time` and left pending for its own page.
 * The batch counts as ONE approval against the per-minute limit (throws `rate_limited` before anything is saved); the daily
 * caps still count every change.
 */
export async function decideBatch(ctx: ToolContext, ids: string[], decision: 'approve' | 'decline'): Promise<BatchItemResult[]> {
  const unique = Array.from(new Set(ids)).slice(0, MAX_BATCH_CHANGES)
  const { data } = await orgDb(ctx.admin, ctx.orgId).from('ai_changes').select('id, tool, user_id').in('id', unique.filter((x) => ID.test(x)))
  const toolOf = new Map(((data ?? []) as Array<{ id: string; tool: string; user_id: string }>).filter((r) => r.user_id === ctx.userId).map((r) => [r.id, r.tool]))
  if (decision === 'approve') await countApproval(ctx)
  const out: BatchItemResult[] = []
  for (const id of unique) {
    const tool = toolOf.get(id)
    if (tool && !isBatchApproveTool(tool)) {
      out.push({ id, ok: false, status: 'one_at_a_time', error: 'Open this one on its own page to approve it.' })
      continue
    }
    try {
      // Unknown / not theirs falls through to the engine, which answers the same "not found" as the single page.
      const r = decision === 'approve' ? await approveChange(ctx, id, lookup, { inBatch: true }) : await declineChange(ctx, id)
      out.push({ id, ok: true, status: decision === 'approve' ? 'saved' : 'declined', summary: typeof r.data.summary === 'string' ? r.data.summary : undefined, records: Array.isArray(r.data.records) ? (r.data.records as BatchItemResult['records']) : undefined })
    } catch (e) {
      if (!(e instanceof ToolError)) {
        console.error('[ai-changes] batch item failed', id, e)
        out.push({ id, ok: false, status: 'refused', error: 'Something went wrong with this one. Try it again.' })
      } else out.push({ id, ok: false, status: 'refused', error: e.message, final: e.reason !== 'rate_limited' })
    }
  }
  return out
}
