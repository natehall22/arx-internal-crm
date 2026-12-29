/**
 * May the platform (PRODUCT_NAME) ever use this company's records and AI activity (never what is listed below) to improve
 * The Gopher? (server only). Owner decisions 2026-12-22: every company is opted in by default (missing = allowed), and
 * ONLY the platform turns it off or on per company, on /support -> Plans; the company itself never sees or changes it.
 *
 * PROMISED on the public Privacy page (components/landing/legal/words.ts, Nathan 2026-12-29), whatever this flag says. Any
 * future export must: remove customer names, phone numbers, emails and street addresses first; leave out information from
 * connected Google or Microsoft accounts, signed documents, payroll and payment details; use only what was entered after the
 * owners were told (the page takes effect on EFFECTIVE there); and leave a company out when it asks (turn this flag off).
 * A lawyer reads the plan before the first training run.
 *
 * Nothing reads this to train or export yet. Capture (lib/ai/feedback.ts, ai_audit_log, ai_changes) runs regardless:
 * it is the company's own audit trail. This flag only says whether those rows may ever leave that purpose.
 * Store: `ai_training_consent` (migration 202612220160, service role only); writer SQL `set_ai_training` (logs to
 * plan_entitlement_log as feature 'aiTraining' in the same transaction).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export const AI_TRAINING_DEFAULT = true

/** The table / function does not exist yet (migration not applied): nobody can have turned a company off. */
const MISSING_CODES = new Set(['42P01', 'PGRST205', '42883', 'PGRST202'])

/**
 * Allowed for this company? Missing row = the default (allowed). The table not existing yet = the default too (no row can
 * say otherwise). Any other read error fails CLOSED (false): a future export must never take a company that said no.
 */
export async function aiTrainingAllowed(admin: SupabaseClient, orgId: string): Promise<boolean> {
  // org-scope-ok: platform-owned table keyed by org_id, filtered here
  const { data, error } = await admin.from('ai_training_consent').select('allowed').eq('org_id', orgId).maybeSingle()
  if (error) return MISSING_CODES.has(String(error.code ?? '')) ? AI_TRAINING_DEFAULT : false
  const allowed = (data as { allowed?: unknown } | null)?.allowed
  return typeof allowed === 'boolean' ? allowed : AI_TRAINING_DEFAULT
}

/** Every company's stored choice (platform staff screen only). Companies with no row are left out = the default. */
export async function listAiTraining(admin: SupabaseClient): Promise<Map<string, boolean>> {
  // org-scope-ok: cross-company on purpose — the platform's own plan screen (callers are platform staff only)
  const { data, error } = await admin.from('ai_training_consent').select('org_id, allowed')
  if (error) {
    if (!MISSING_CODES.has(String(error.code ?? ''))) console.error('[ai-training] list failed', error.message)
    return new Map()
  }
  return new Map(((data as Array<{ org_id: string; allowed: boolean }> | null) ?? []).map((r) => [r.org_id, r.allowed === true]))
}

/** Platform staff only (the caller checks `requirePlatformStaffApi`). One atomic SQL call: the row + its log line. */
export async function setAiTraining(
  admin: SupabaseClient,
  c: { orgId: string; staffUserId: string; allowed: unknown }
): Promise<{ ok: true; allowed: boolean } | { ok: false; status: number; error: string }> {
  if (typeof c.allowed !== 'boolean') return { ok: false, status: 400, error: 'allowed must be true or false' }
  const { error } = await admin.rpc('set_ai_training', { p_org: c.orgId, p_staff: c.staffUserId, p_allowed: c.allowed })
  if (error) {
    if (error.code === 'P0002') return { ok: false, status: 404, error: 'No such company' }
    if (MISSING_CODES.has(String(error.code ?? ''))) return { ok: false, status: 503, error: 'Not set up yet (database update pending)' }
    console.error('[ai-training] set failed', error.message)
    return { ok: false, status: 500, error: 'Could not save' }
  }
  return { ok: true, allowed: c.allowed }
}
