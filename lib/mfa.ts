/**
 * Two-step sign-in (Supabase Auth TOTP MFA) — the pure rules. Client-safe: no server imports.
 *
 * Owner decision 2026-12-22: owners (isOwnerProfile: super admin or the `owner` role) and the payroll roles
 * (PAYROLL_ADMIN_ROLES: admin, owner, operations) MUST pass two-step sign-in. Everyone else may turn it on.
 * ONE decision (`mfaDecision`), asked by resolveAuth (lib/auth.ts) for every page and API, and by `getUserMfaChecked`
 * (lib/mfa-server.ts) for the older routes that check the token by hand. Rules: docs/rules/access-and-permissions.md.
 */
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { isOwnerProfile } from '@/lib/super-admin'

/** Days a required person may keep working before they must set up two-step sign-in (company setting `twoStep.graceDays`). */
export const MFA_DEFAULT_GRACE_DAYS = 7
export const MFA_MAX_GRACE_DAYS = 30
/** Shown once when two-step is set up (and on "New backup codes"). */
export const MFA_BACKUP_CODE_COUNT = 10

export type MfaProfile = { role?: string | null; is_super_admin?: boolean | null; active?: boolean | null } | null | undefined

/** Must this person pass two-step sign-in? Owners and the payroll roles; never inferred from permissions. */
export function mfaRequiredFor(profile: MfaProfile): boolean {
  if (!profile) return false
  return isPayrollAdminRole(profile.role) || isOwnerProfile(profile)
}

/**
 * The `aal` claim of an access token ('aal1' | 'aal2'), read WITHOUT checking the signature. Only call it on a token that
 * Supabase has just verified (auth.getUser(token) answered with a user): the claim is then as trustworthy as the token.
 */
export function tokenAal(token: string | null | undefined): 'aal1' | 'aal2' {
  if (!token) return 'aal1'
  try {
    const part = token.split('.')[1]
    if (!part) return 'aal1'
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')))
    return json && typeof json === 'object' && (json as { aal?: unknown }).aal === 'aal2' ? 'aal2' : 'aal1'
  } catch {
    return 'aal1'
  }
}

type FactorLike = { id?: string; status?: string | null; factor_type?: string | null; friendly_name?: string | null; created_at?: string | null }

/** The person's set-up (verified) authenticator apps, from the Supabase user object (`user.factors`). */
export function verifiedFactors<F extends FactorLike>(user: { factors?: F[] | null } | null | undefined): F[] {
  return (user?.factors ?? []).filter((f) => f && f.status === 'verified')
}

export function hasVerifiedFactor(user: { factors?: FactorLike[] | null } | null | undefined): boolean {
  return verifiedFactors(user).length > 0
}

/** 'ok' = let them in; 'challenge' = enter the code from the app; 'enroll' = set up an app first (nothing else works). */
export type MfaNeed = 'ok' | 'challenge' | 'enroll'

/**
 * THE rule.
 * - A session that passed two-step (aal2) is always fine.
 * - Anyone who HAS set up an app must enter its code (any role: turning it on means it is asked for).
 * - A required person with no app: free to work while the company's grace window is open, else must set one up.
 * - Everyone else: fine.
 */
export function mfaDecision(input: { aal: 'aal1' | 'aal2'; enrolled: boolean; required: boolean; graceOpen: boolean }): MfaNeed {
  if (input.aal === 'aal2') return 'ok'
  if (input.enrolled) return 'challenge'
  if (input.required && !input.graceOpen) return 'enroll'
  return 'ok'
}

/**
 * `requireInApp`: "Require two-step set-up in the iPhone app" (default OFF; app builds before 2026-12-28 have no set-up screen). Off = a request with
 * a Bearer token may DEFER set-up for a required person with no app. It never skips the code for someone who has an app.
 */
export type MfaSettings = { graceDays: number; graceStartedAt: string | null; requireInApp: boolean }

/** `orgs.settings.twoStep` → clean values. graceDays 0..30, default 7; requireInApp only when exactly true. */
export function readMfaSettings(settings: unknown): MfaSettings {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).twoStep : null
  const o = s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : {}
  const raw = Number(o.graceDays)
  const graceDays = Number.isFinite(raw) && o.graceDays !== null && o.graceDays !== '' ? Math.min(MFA_MAX_GRACE_DAYS, Math.max(0, Math.floor(raw))) : MFA_DEFAULT_GRACE_DAYS
  const started = typeof o.graceStartedAt === 'string' && !Number.isNaN(Date.parse(o.graceStartedAt)) ? o.graceStartedAt : null
  return { graceDays, graceStartedAt: started, requireInApp: o.requireInApp === true }
}

/** When the grace window ends (ISO), counted from the first time the company needed it. null start = starts now. */
export function mfaGraceEndsAt(s: Pick<MfaSettings, 'graceDays' | 'graceStartedAt'>, now: Date = new Date()): string {
  const start = s.graceStartedAt ? Date.parse(s.graceStartedAt) : now.getTime()
  return new Date(start + s.graceDays * 86_400_000).toISOString()
}

export function mfaGraceOpen(s: Pick<MfaSettings, 'graceDays' | 'graceStartedAt'>, now: Date = new Date()): boolean {
  return now.getTime() < Date.parse(mfaGraceEndsAt(s, now))
}

/** Backup code shape: 10 letters/digits shown as XXXXX-XXXXX; typed with or without the dash, any case. */
export function normalizeBackupCode(input: unknown): string | null {
  const s = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return /^[A-Z0-9]{10}$/.test(s) ? s : null
}

/** A 6-digit authenticator code (spaces allowed). */
export function normalizeTotpCode(input: unknown): string | null {
  const s = String(input ?? '').replace(/\s/g, '')
  return /^\d{6}$/.test(s) ? s : null
}
