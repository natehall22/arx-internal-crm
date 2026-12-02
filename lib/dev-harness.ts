/**
 * Whether the mobile-test harness (`/dev-harness/*`, app/dev-harness) may be served. ONE rule, used by middleware.ts (lets the
 * path through without a login) and by app/dev-harness/[screen]/page.tsx (renders it or 404s).
 *
 * - Not a production build (`next dev`, local Playwright): allowed, as before.
 * - A production build (what Vercel runs, and what CI's phone suite runs with `next start`): allowed ONLY when BOTH
 *   ENABLE_DEV_HARNESS=1 AND NEXT_PUBLIC_SUPABASE_URL is the harness's fake address. Vercel sets neither, and a real Supabase URL can
 *   never equal the fake one, so the live app cannot serve it (lib/__tests__/dev-harness-gate.test.ts).
 *
 * Callers pass literal `process.env.X` reads so Next inlines/reads each one normally (no `process.env` object access on the edge).
 */
export const DEV_HARNESS_FAKE_SUPABASE_URL = 'http://127.0.0.1:9'

export function devHarnessAllowed(env: { nodeEnv?: string; flag?: string; supabaseUrl?: string }): boolean {
  if (env.nodeEnv !== 'production') return true
  return env.flag === '1' && env.supabaseUrl === DEV_HARNESS_FAKE_SUPABASE_URL
}
