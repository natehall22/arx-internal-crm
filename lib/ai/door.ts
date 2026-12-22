/**
 * THE AI door (server only). Every AI call the CRM makes goes through `runAi`, and
 * every check happens here, in this order:
 *   1. kill switch   env AI_DOOR=off stops every task at once;
 *   2. company       feature switch `aiTasks` (lib/org-features.ts; plan entitlements included);
 *   3. permission    the task's gate, resolved with the EXISTING permission model (lib/ops-access.ts, lib/sales-doc-access.ts);
 *   4. demo          a demo company runs on its own small monthly limit; an unknown demo status refuses;
 *   5. load          the caller's loader reads and checks the records (the task itself never gets a database client);
 *   6. size          the worst-case cost of this run must fit the task's per-run limit (refused, never trimmed);
 *   7. reserve       SQL `ai_spend_reserve` holds the worst case against the company's HARD monthly limit (row lock);
 *   8. call          the task's pinned provider + model, with a timeout;
 *   9. settle        SQL `ai_spend_settle` books the real cost (from the provider's token counts);
 *  10. schema        the answer must fit the task's schema, or it is refused;
 *  11. audit         one `ai_audit_log` row through the ONE writer (`writeAudit`): who, task, records read, tokens,
 *                    cost, time. Prompts and answers are NEVER stored. An answer that cannot be audited is not given.
 * Before migration 202612020110 the reserve call fails and every task answers "AI is not set up yet".
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { writeAudit, type AuditEntry } from '@/lib/ai-connector/audit'
import { dbRateGate } from '@/lib/ai-connector/rate-limit'
import { costMicroUsd, estimateInputTokens, monthlyCapMicroUsd } from '@/lib/ai/pricing'
import { getAiProvider } from '@/lib/ai/providers'
import { AiProviderError, type AiMessage, type AiUsage } from '@/lib/ai/providers/types'
import type { AiPermission, AiTaskDef } from '@/lib/ai/tasks'
import { demoStatusOf } from '@/lib/demo-org'
import { resolveIsFieldRole } from '@/lib/effective-permissions'
import { resolveOpsAccess } from '@/lib/ops-access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { resolveSalesDocAccessBarred } from '@/lib/sales-doc-access'
import { createServiceClient } from '@/lib/supabase/service'

export type AiCaller = {
  userId: string
  profile: { id: string; org_id: string; role: string; custom_role_id?: string | null }
}

export type AiRefusalCode =
  | 'door_off'
  | 'feature_off'
  | 'forbidden'
  | 'rate_limited'
  | 'demo_unknown'
  | 'not_found'
  | 'rejected'
  | 'not_configured'
  | 'run_cap'
  | 'monthly_cap'
  | 'not_set_up'
  | 'provider_error'
  | 'timeout'
  | 'bad_output'
  | 'audit_failed'

export type AiRefusal = { ok: false; status: number; code: AiRefusalCode; message: string }

export type AiRunMeta = { inputTokens: number; outputTokens: number; costMicroUsd: number; ms: number }

/** What a caller's loader returns: the task input, or why there is nothing to run (a plain message for the screen). */
export type AiLoaded<I> = { input: I; recordIds?: string[] } | { notFound: true } | { reject: { status: number; message: string } }

const REFUSALS: Record<AiRefusalCode, { status: number; message: string }> = {
  door_off: { status: 503, message: 'AI is turned off right now. Try again later.' },
  feature_off: { status: 403, message: 'AI helpers are turned off for this company.' },
  forbidden: { status: 403, message: 'Forbidden' },
  rate_limited: { status: 429, message: 'Too many AI requests right now. Try again in a few minutes.' },
  demo_unknown: { status: 503, message: 'AI is not available right now. Try again in a minute.' },
  not_found: { status: 404, message: 'Not found' },
  rejected: { status: 400, message: 'Nothing to send to the AI.' },
  not_configured: { status: 503, message: 'AI is not set up on this server.' },
  run_cap: { status: 413, message: 'This request is too large for the AI. Try with less.' },
  monthly_cap: { status: 429, message: 'This company has used its AI allowance for this month. It starts again on the 1st.' },
  not_set_up: { status: 503, message: 'AI is not set up yet.' },
  provider_error: { status: 502, message: 'The AI did not answer. Try again.' },
  timeout: { status: 504, message: 'The AI took too long to answer. Try again.' },
  bad_output: { status: 502, message: 'The AI sent an answer we could not use. Try again.' },
  audit_failed: { status: 503, message: 'AI is not available right now. Try again in a minute.' },
}

export function refusal(code: AiRefusalCode): AiRefusal {
  return { ok: false, code, ...REFUSALS[code] }
}

/**
 * A reservation outlives the slowest run (every task timeout is under 2 minutes, and each route's maxDuration sits above
 * its task timeout). A run that died without settling is booked as SPENT at its full worst case once the lease ends
 * (SQL ai_spend_reserve) — never dropped. Settling is idempotent by reservation id.
 */
const LEASE_SECONDS = 300

/**
 * Call limits, on top of the money caps: the connector's database counters (`dbRateGate` → SQL ai_rate_hit, memory
 * fallback), never a second limiter. Defaults here; make them owner settings when someone asks.
 */
export const DOOR_RATE_LIMITS = { perPersonPerHour: 60, perCompanyPerHour: 600 } as const

export function aiDoorOff(): boolean {
  return String(process.env.AI_DOOR ?? '').trim().toLowerCase() === 'off'
}

/** What /api/health reports (no secrets): the kill switch and whether a provider key is present. */
export function aiDoorHealth(): { door: 'on' | 'off'; providerConfigured: boolean } {
  return { door: aiDoorOff() ? 'off' : 'on', providerConfigured: getAiProvider('openai').configured() }
}

async function permits(admin: SupabaseClient, caller: AiCaller, permission: AiPermission): Promise<boolean> {
  switch (permission) {
    case 'job_board':
      return (await resolveOpsAccess(admin, caller.userId, caller.profile)).canJobBoard
    case 'sales_docs':
      return !(await resolveSalesDocAccessBarred(admin, caller.userId, caller.profile))
  }
}

/** Are the one-click helpers on CRM screens offered to this person? Company has AI on and they are not a field role. */
export async function aiHelpersAvailable(profile: { role: string; org_id: string; custom_role_id?: string | null }): Promise<boolean> {
  if (!(await isOrgFeatureOn(profile.org_id, 'aiTasks'))) return false
  return !(await resolveIsFieldRole(createServiceClient(), profile))
}

/**
 * Steps 1–4 without spending anything: what a screen or route asks before loading records (e.g. "show the button?").
 * Returns null when the task may run, else the refusal.
 */
export async function checkAiAccess(task: AiTaskDef<unknown, unknown>, caller: AiCaller, admin: SupabaseClient = createServiceClient()): Promise<AiRefusal | null> {
  return (await gate(task, caller, admin)).refusal
}

async function gate(task: AiTaskDef<unknown, unknown>, caller: AiCaller, admin: SupabaseClient): Promise<{ refusal: AiRefusal | null; isDemo: boolean }> {
  if (aiDoorOff()) return { refusal: refusal('door_off'), isDemo: false }
  if (!(await isOrgFeatureOn(caller.profile.org_id, 'aiTasks'))) return { refusal: refusal('feature_off'), isDemo: false }
  if (!(await permits(admin, caller, task.permission))) return { refusal: refusal('forbidden'), isDemo: false }
  const demo = await demoStatusOf(admin, caller.profile.org_id)
  if (demo === 'unknown') return { refusal: refusal('demo_unknown'), isDemo: false }
  return { refusal: null, isDemo: demo === 'demo' }
}

/** One counted call per run, per person and per company (checked only when a run is about to happen). */
async function withinRateLimits(admin: SupabaseClient, caller: AiCaller): Promise<boolean> {
  const hit = dbRateGate(admin)
  const person = await hit(`door:user:${caller.userId}`, DOOR_RATE_LIMITS.perPersonPerHour, 3600)
  if (!person.ok) return false
  const company = await hit(`door:org:${caller.profile.org_id}`, DOOR_RATE_LIMITS.perCompanyPerHour, 3600)
  return company.ok
}

function promptChars(messages: AiMessage[]): number {
  let n = 0
  for (const m of messages) {
    if (typeof m.content === 'string') n += m.content.length
    else for (const p of m.content) if (p.type === 'text') n += p.text.length
  }
  return n
}

function imageCount(messages: AiMessage[]): number {
  let n = 0
  for (const m of messages) if (typeof m.content !== 'string') for (const p of m.content) if (p.type === 'image') n++
  return n
}

type Reservation = { id: string; amount: number }

async function reserve(admin: SupabaseClient, orgId: string, amount: number, cap: number): Promise<Reservation | AiRefusal> {
  try {
    const { data, error } = await admin.rpc('ai_spend_reserve', { p_org_id: orgId, p_amount: amount, p_cap: cap, p_lease_seconds: LEASE_SECONDS })
    if (error) {
      console.error('[ai-door] spend reserve failed (migration 202612020110 applied?)', error.message)
      return refusal('not_set_up')
    }
    const r = data as { ok?: boolean; reservation_id?: string } | null
    if (!r?.ok || !r.reservation_id) return r?.ok === false ? refusal('monthly_cap') : refusal('not_set_up')
    return { id: r.reservation_id, amount }
  } catch (e) {
    console.error('[ai-door] spend reserve threw', e)
    return refusal('not_set_up')
  }
}

/** Books the real cost. Never throws: a failed settle is logged and the reservation simply expires (counted until then). */
async function settle(admin: SupabaseClient, orgId: string, r: Reservation, actual: number): Promise<void> {
  try {
    const { error } = await admin.rpc('ai_spend_settle', { p_org_id: orgId, p_reservation_id: r.id, p_actual: Math.max(0, Math.ceil(actual)) })
    if (error) console.error('[ai-door] spend settle failed', error.message)
  } catch (e) {
    console.error('[ai-door] spend settle threw', e)
  }
}

function meterOf(task: AiTaskDef<unknown, unknown>, usage: AiUsage | null, reserved: number, ms: number): AiRunMeta {
  // No usage reported (provider hiccup) = charge the whole reservation: never under-count.
  if (!usage) return { inputTokens: 0, outputTokens: 0, costMicroUsd: reserved, ms }
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costMicroUsd: costMicroUsd(task.model, usage.inputTokens, usage.outputTokens), ms }
}

async function audit(
  admin: SupabaseClient,
  caller: AiCaller,
  task: AiTaskDef<unknown, unknown>,
  result: AuditEntry['result'],
  detail: string | null,
  recordIds: string[],
  meter?: AiRunMeta
): Promise<{ ok: true; id: number | null } | { ok: false }> {
  try {
    const id = await writeAudit(admin, {
      orgId: caller.profile.org_id,
      userId: caller.userId,
      clientId: null,
      tool: `ai:${task.key}`,
      recordIds,
      result,
      detail,
      usage: { task: task.key, provider: task.provider, model: task.model, ...(meter ?? { inputTokens: 0, outputTokens: 0, costMicroUsd: 0, ms: 0 }) },
    })
    return { ok: true, id: id ?? null }
  } catch (e) {
    console.error('[ai-door] audit write failed', e)
    return { ok: false }
  }
}

/** Refusals worth a line in the log (someone tried and was stopped by a gate or a limit). */
const AUDITED_REFUSALS = new Set<AiRefusalCode>(['forbidden', 'run_cap', 'monthly_cap', 'rate_limited'])

async function refuse(admin: SupabaseClient, caller: AiCaller, task: AiTaskDef<unknown, unknown>, r: AiRefusal, recordIds: string[] = []): Promise<AiRefusal> {
  if (AUDITED_REFUSALS.has(r.code)) await audit(admin, caller, task, r.code === 'forbidden' ? 'denied' : 'rate_limited', r.code, recordIds)
  return r
}

type Prepared<I> = { input: I; recordIds: string[]; messages: AiMessage[]; reservation: Reservation }

async function prepare<I, O>(task: AiTaskDef<I, O>, caller: AiCaller, load: () => Promise<AiLoaded<I>>, admin: SupabaseClient): Promise<Prepared<I> | AiRefusal> {
  const anyTask = task as unknown as AiTaskDef<unknown, unknown>
  const g = await gate(anyTask, caller, admin)
  if (g.refusal) return refuse(admin, caller, anyTask, g.refusal)
  const loaded = await load()
  if ('notFound' in loaded) return refusal('not_found')
  if ('reject' in loaded) return { ok: false, code: 'rejected', status: loaded.reject.status, message: loaded.reject.message }
  const recordIds = (loaded.recordIds ?? []).slice(0, 50)
  if (!getAiProvider(task.provider).configured()) return refusal('not_configured')
  const messages = task.buildPrompt(loaded.input)
  const worstCase = costMicroUsd(task.model, estimateInputTokens(promptChars(messages), imageCount(messages) * (task.imageTokens ?? 0)), task.maxOutputTokens)
  if (worstCase > task.maxRunMicroUsd) return refuse(admin, caller, anyTask, refusal('run_cap'), recordIds)
  if (!(await withinRateLimits(admin, caller))) return refuse(admin, caller, anyTask, refusal('rate_limited'), recordIds)
  const r = await reserve(admin, caller.profile.org_id, Math.max(1, worstCase), monthlyCapMicroUsd(g.isDemo))
  if ('ok' in r) return refuse(admin, caller, anyTask, r, recordIds)
  return { input: loaded.input, recordIds, messages, reservation: r }
}

function providerRefusal(e: unknown): AiRefusal {
  if (e instanceof AiProviderError && e.kind === 'timeout') return refusal('timeout')
  if (e instanceof AiProviderError && e.kind === 'not_configured') return refusal('not_configured')
  return refusal('provider_error')
}

function parseAnswer(task: AiTaskDef<unknown, unknown>, text: string): unknown {
  if (!task.json && !task.jsonLoose) return text
  try {
    return JSON.parse(text)
  } catch {
    if (!task.jsonLoose) return undefined
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return undefined
    try {
      return JSON.parse(m[0])
    } catch {
      return undefined
    }
  }
}

/** One AI answer, checked against the task's schema. Never saves anything. */
export async function runAi<I, O>(
  task: AiTaskDef<I, O>,
  caller: AiCaller,
  load: () => Promise<AiLoaded<I>>
): Promise<({ ok: true; output: O; aiRunId: number | null } & AiRunMeta) | AiRefusal> {
  const admin = createServiceClient()
  const anyTask = task as unknown as AiTaskDef<unknown, unknown>
  const p = await prepare(task, caller, load, admin)
  if ('ok' in p) return p

  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), task.timeoutMs)
  let text: string
  let usage: AiUsage | null = null
  try {
    const res = await getAiProvider(task.provider).complete({
      model: task.model,
      messages: p.messages,
      maxOutputTokens: task.maxOutputTokens,
      temperature: task.temperature,
      json: task.json,
      signal: controller.signal,
    })
    text = res.text
    usage = res.usage
  } catch (e) {
    clearTimeout(timer)
    // The provider may have spent tokens before failing; we cannot know, so a timeout keeps the reservation's worth.
    const meter = meterOf(anyTask, null, e instanceof AiProviderError && e.kind === 'timeout' ? p.reservation.amount : 0, Date.now() - started)
    await settle(admin, caller.profile.org_id, p.reservation, meter.costMicroUsd)
    await audit(admin, caller, anyTask, 'error', e instanceof AiProviderError ? e.kind : 'error', p.recordIds, meter)
    return providerRefusal(e)
  }
  clearTimeout(timer)
  const meter = meterOf(anyTask, usage, p.reservation.amount, Date.now() - started)
  await settle(admin, caller.profile.org_id, p.reservation, meter.costMicroUsd)

  const parsed = task.schema.safeParse(parseAnswer(anyTask, text))
  if (!parsed.success) {
    await audit(admin, caller, anyTask, 'error', 'bad_output', p.recordIds, meter)
    return refusal('bad_output')
  }
  const logged = await audit(admin, caller, anyTask, 'ok', null, p.recordIds, meter)
  if (!logged.ok) return refusal('audit_failed')
  // aiRunId = this run's audit row: the screen hands it back with the person's thumbs / outcome (lib/ai/feedback.ts).
  return { ok: true, output: parsed.data, aiRunId: logged.id, ...meter }
}
