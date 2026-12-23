/**
 * One shared attempt counter for public forms: `portal_take_attempt` (migration 202611120060, atomic, every server
 * instance sees the same count). If the database function can't be reached, the in-memory limiter answers instead, so a
 * public form never goes down because of its own spam guard. (The portal's `takePortalAttempt` deliberately refuses on a
 * database error instead: sign-in links.)
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { consumePublicEstimateRateLimit } from '@/lib/public-estimate-rate-limit'

export async function takeSharedAttempt(
  admin: SupabaseClient,
  rule: { key: string; limit: number; seconds: number },
  opts: { now?: number; label?: string } = {}
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  const { data, error } = await admin.rpc('portal_take_attempt', { p_key: rule.key, p_limit: rule.limit, p_window_seconds: rule.seconds })
  if (error) {
    console.error(`${opts.label ?? 'rate limit'}: database counter unavailable, using the in-memory one`, error.message)
    const mem = consumePublicEstimateRateLimit({ key: rule.key, limit: rule.limit, windowMs: rule.seconds * 1000, now: opts.now })
    return mem.ok ? { ok: true } : { ok: false, retryAfterSec: mem.retryAfterSec }
  }
  return data === false ? { ok: false, retryAfterSec: rule.seconds } : { ok: true }
}
