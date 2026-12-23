/**
 * How many DIFFERENT customer records one person's AI apps (all their connections together) may read in a day, so a connected AI app cannot slowly copy the customer list
 * (security review M5). Every tool that returns customers names them in `ToolResult.customerRecords`; `withRecordCap` (put on every
 * registered tool, tools/index.ts) counts them before the answer leaves. Seeing the same customer again costs nothing. Past the cap,
 * a customer already seen today still opens and a new one is refused; the owners are told once that day.
 *
 * Kept in `ai_once_keys` (service-role only, pruned by `ai_rate_hit`): one row per company + person + day + record, `expires_at` = first seen
 * + a fixed life, which is also the order they were seen in. No new table. If the table cannot be used, memory takes over.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { DAILY_RECORD_CAP } from '@/lib/ai-connector/config'
import { hashArgs } from '@/lib/ai-connector/crypto'
import { alertOwners } from '@/lib/ai-connector/owner-alert'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/timezone'
import { ToolError, type McpTool, type ToolContext, type ToolResult } from '@/lib/ai-connector/tools/types'

const KEEP_MS = 26 * 3_600_000

/** A saved number inside the allowed range, else the default. */
export function readRecordCap(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= DAILY_RECORD_CAP.min && raw <= DAILY_RECORD_CAP.max ? raw : DAILY_RECORD_CAP.default
}

export async function loadRecordCap(admin: SupabaseClient, orgId: string): Promise<number> {
  const { data } = await admin.from('orgs').select('cap:settings->aiConnector->dailyRecordCap').eq('id', orgId).maybeSingle()
  return readRecordCap((data as { cap?: unknown } | null)?.cap)
}

const memory = new Map<string, Set<string>>()
export function resetRecordCapForTests() {
  memory.clear()
}

/** The position (1 = first of the day) of the newest of these records for this person, after recording them. */
async function rankOf(admin: SupabaseClient, prefix: string, records: string[], nowMs: number): Promise<number> {
  const keys = records.map((r) => `${prefix}${r}`)
  try {
    const { error } = await admin.from('ai_once_keys').upsert(keys.map((key) => ({ key, expires_at: new Date(nowMs + KEEP_MS).toISOString() })), { onConflict: 'key', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
    const { data, error: readError } = await admin.from('ai_once_keys').select('key, expires_at').in('key', keys).order('expires_at', { ascending: false }).limit(1)
    const newest = (data as Array<{ expires_at: string }> | null)?.[0]?.expires_at
    if (readError || !newest) throw new Error(readError?.message ?? 'no row')
    // Everything seen up to (and with) the newest of ours: two calls at once can never both be "already seen".
    const { count, error: countError } = await admin.from('ai_once_keys').select('key', { count: 'exact', head: true }).like('key', `${prefix.replace(/_/g, '\\_')}%`).lte('expires_at', newest)
    if (countError || typeof count !== 'number') throw new Error(countError?.message ?? 'no count')
    return count
  } catch (e) {
    console.error('[ai-connector] record count fell back to memory', e instanceof Error ? e.message : e)
    const seen = memory.get(prefix) ?? new Set<string>()
    memory.set(prefix, seen)
    for (const k of keys) seen.add(k)
    const order = Array.from(seen)
    return Math.max(...keys.map((k) => order.indexOf(k) + 1))
  }
}

export async function countCustomerRecords(ctx: ToolContext, records: readonly string[]): Promise<void> {
  const unique = Array.from(new Set(records.filter(Boolean)))
  // No connection = the person's own screen (or a test of a tool on its own), never an AI app: mcp.ts always sets it.
  if (unique.length === 0 || !ctx.grantId) return
  const now = ctx.now ?? Date.now()
  const cap = await loadRecordCap(ctx.admin, ctx.orgId).catch(() => DAILY_RECORD_CAP.default)
  // Counted by person, never by connection: disconnecting and connecting again must not start a new count.
  // The company's own day: "until tomorrow" means their tomorrow.
  const day = ymdInZone(new Date(now), await loadOrgTimeZone(ctx.admin, ctx.orgId))
  const rank = await rankOf(ctx.admin, `mcp:cust:${ctx.orgId}:${ctx.userId}:${day}:`, unique, now)
  if (rank <= cap) return
  await alertOwners(ctx.admin, { orgId: ctx.orgId, userId: ctx.userId, clientId: ctx.clientId ?? null, kind: 'record_cap', detail: `Their AI apps reached the limit of ${cap} different customers in a day and were stopped.`, now: ctx.now })
  throw new ToolError('unavailable', `This person's AI apps have reached their limit of ${cap} different customer records for today. Customers already looked up still open. An owner can change the limit in the CRM (AI connector).`, 'daily_record_cap')
}

/** A report row or a Today line has no customer id: the same line counts once, by hash (its text is never stored). */
export const lineRecord = (line: unknown): string => `line:${hashArgs(line).slice(0, 32)}`

export function withRecordCap<T extends McpTool>(tool: T): T {
  return {
    ...tool,
    run: async (ctx: ToolContext, args: never): Promise<ToolResult> => {
      const out = await tool.run(ctx, args)
      await countCustomerRecords(ctx, out.customerRecords ?? [])
      return out
    },
  }
}
