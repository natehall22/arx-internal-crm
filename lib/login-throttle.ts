/**
 * Staff sign-in throttle (security audit M2): failed sign-ins counted in the database per account + address, per account
 * and per address (migration 202612220400_auth_login_throttle.sql; the SQL owns the counting and the backoff).
 *
 * - Before `signInWithPassword`: `loginLockedFor` → seconds to wait (0 = go ahead). A locked key refuses without checking
 *   the password, with the same words for every account (unknown emails are counted like real ones: no enumeration).
 * - Known device (review fix): a successful sign-in sets a signed, httpOnly cookie for that account on that browser
 *   (`issueKnownDevice`). From a known device only its OWN pair key (account + device) can refuse; the account and address
 *   locks are skipped, so an attacker hammering an owner's email from many addresses, or a bad bot on a shared office
 *   address, can never stop that person's correct password on a device they have signed in from before. A new device
 *   still meets the account and address locks.
 * - After a wrong password: `recordLoginFailure`. After a successful sign-in: `clearLoginFailures` (pair + email only).
 * - Never a global lockout: keys are per email / per address, every lock runs out (60 s, doubling to 15 min max).
 * - Fails OPEN: before the migration is applied, or on any database error, sign-in works exactly as before and the
 *   problem is logged ("login throttle not applied"). A throttle must never take staff sign-in down.
 *
 * Client address: `clientIpFromRequest` (the first `x-forwarded-for` hop). On Vercel the platform sets that header itself
 * from the connecting address and overwrites anything the client sent, so the first hop is the real client. If the app is
 * ever put behind another proxy or CDN, this (and every other address limit) must read that proxy's header instead.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingFunctionNamed } from '@/lib/supabase/errors'

export const LOGIN_THROTTLE_RULES = {
  pair: { limit: 10, windowSeconds: 15 * 60 },
  email: { limit: 30, windowSeconds: 60 * 60 },
  ip: { limit: 50, windowSeconds: 15 * 60 },
} as const
export const LOGIN_LOCK_BASE_SECONDS = 60
export const LOGIN_LOCK_MAX_SECONDS = 15 * 60

/** The same words for every locked account (never says whether the account exists). */
export function loginLockedMessage(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60))
  return `Too many sign-in attempts. Please wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export type LoginThrottleKeys = { pair: string; email: string; ip: string | null; /** A signed known-device cookie matched this account: only `pair` (account + device) may refuse. */ knownDevice: boolean }

/**
 * Hashed keys for one attempt. The email is trimmed and lower-cased; an unknown address ('unknown') gets no ip key. With a
 * known device the pair key is account + device (an attacker on the same address can't lock it), else account + address.
 */
export function loginThrottleKeys(email: string, ip: string, deviceId: string | null = null): LoginThrottleKeys {
  const e = email.trim().toLowerCase()
  const knownIp = ip && ip !== 'unknown' ? ip.trim() : null
  return {
    pair: deviceId ? `pair:${sha(`login-device|${e}|${deviceId}`)}` : `pair:${sha(`login-pair|${e}|${knownIp ?? '-'}`)}`,
    email: `email:${sha(`login-email|${e}`)}`,
    ip: knownIp ? `ip:${sha(`login-ip|${knownIp}`)}` : null,
    knownDevice: !!deviceId,
  }
}

function allKeys(k: LoginThrottleKeys): Array<{ key: string; rule: { limit: number; windowSeconds: number } }> {
  return [
    { key: k.pair, rule: LOGIN_THROTTLE_RULES.pair },
    { key: k.email, rule: LOGIN_THROTTLE_RULES.email },
    ...(k.ip ? [{ key: k.ip, rule: LOGIN_THROTTLE_RULES.ip }] : []),
  ]
}

/** The keys that may refuse BEFORE the password check: a known device answers only to its own pair key. */
function refusingKeys(k: LoginThrottleKeys): string[] {
  return k.knownDevice ? [k.pair] : allKeys(k).map((x) => x.key)
}

// ---- known device cookie ----------------------------------------------------------------------------------------------

/** 180 days; renewed on every successful sign-in. Sent only to the sign-in route. */
export const KNOWN_DEVICE_MAX_AGE_SECONDS = 180 * 24 * 60 * 60
export const KNOWN_DEVICE_COOKIE_PATH = '/api/auth/login'

function deviceSecret(): string | null {
  const root = process.env.LOGIN_DEVICE_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  return root ? createHmac('sha256', root).update('capitol-known-device-v1').digest('hex') : null
}

/** One cookie per account on a browser (several people can share an office computer). The name carries no email. */
export function knownDeviceCookieName(email: string): string {
  return `capitol_kd_${sha(`kd-name|${email.trim().toLowerCase()}`).slice(0, 16)}`
}

const signDevice = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url')

/** The device id when the cookie is genuine, for this account, and not too old; else null. */
export function readKnownDevice(value: string | null | undefined, email: string, now: number = Date.now()): string | null {
  const secret = deviceSecret()
  if (!secret || !value) return null
  const parts = value.split('.')
  if (parts.length !== 5 || parts[0] !== 'v1') return null
  const [, deviceId, emailTag, issued, mac] = parts
  const body = `v1.${deviceId}.${emailTag}.${issued}`
  const want = Buffer.from(signDevice(secret, body))
  const got = Buffer.from(mac)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  if (emailTag !== sha(`kd-email|${email.trim().toLowerCase()}`).slice(0, 24)) return null
  const t = Number(issued)
  if (!Number.isFinite(t) || now - t > KNOWN_DEVICE_MAX_AGE_SECONDS * 1000 || t > now + 60_000) return null
  return /^[A-Za-z0-9_-]{16,64}$/.test(deviceId) ? deviceId : null
}

/** The cookie to set after a successful sign-in (keeps the device id when there is one). Null when no secret is configured. */
export function issueKnownDevice(email: string, deviceId: string | null, now: number = Date.now()): { name: string; value: string } | null {
  const secret = deviceSecret()
  if (!secret) return null
  const id = deviceId ?? randomBytes(18).toString('base64url')
  const body = `v1.${id}.${sha(`kd-email|${email.trim().toLowerCase()}`).slice(0, 24)}.${now}`
  return { name: knownDeviceCookieName(email), value: `${body}.${signDevice(secret, body)}` }
}

function logFailOpen(step: string, error: { code?: string; message?: string }) {
  const notApplied = ['auth_login_throttle_check', 'auth_login_throttle_fail', 'auth_login_throttle_clear'].some((fn) => isMissingFunctionNamed(error, fn))
  if (notApplied) console.warn(`login throttle not applied (migration 202612220400 pending): ${step} skipped, sign-in allowed`)
  else console.error(`login throttle ${step} failed (sign-in allowed):`, error.message ?? error)
}

/** Seconds this attempt must wait (0 = go ahead). Fails open. */
export async function loginLockedFor(admin: SupabaseClient, keys: LoginThrottleKeys): Promise<number> {
  try {
    const { data, error } = await admin.rpc('auth_login_throttle_check', { p_keys: refusingKeys(keys) })
    if (error) {
      logFailOpen('check', error)
      return 0
    }
    const n = typeof data === 'number' ? data : Number(data)
    return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0
  } catch (e) {
    logFailOpen('check', e as { message?: string })
    return 0
  }
}

/** Count one wrong password. Returns the lock now in force (seconds, 0 = none). Fails open. */
export async function recordLoginFailure(admin: SupabaseClient, keys: LoginThrottleKeys): Promise<number> {
  const list = allKeys(keys)
  try {
    const { data, error } = await admin.rpc('auth_login_throttle_fail', {
      p_keys: list.map((k) => k.key),
      p_limits: list.map((k) => k.rule.limit),
      p_windows: list.map((k) => k.rule.windowSeconds),
      p_base_lock_seconds: LOGIN_LOCK_BASE_SECONDS,
      p_max_lock_seconds: LOGIN_LOCK_MAX_SECONDS,
    })
    if (error) {
      logFailOpen('fail', error)
      return 0
    }
    const n = typeof data === 'number' ? data : Number(data)
    return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0
  } catch (e) {
    logFailOpen('fail', e as { message?: string })
    return 0
  }
}

/** A successful sign-in forgets this account's counts (never the address's: it may be shared with an attacker). */
export async function clearLoginFailures(admin: SupabaseClient, keys: LoginThrottleKeys): Promise<void> {
  try {
    const { error } = await admin.rpc('auth_login_throttle_clear', { p_keys: [keys.pair, keys.email] })
    if (error) logFailOpen('clear', error)
  } catch (e) {
    logFailOpen('clear', e as { message?: string })
  }
}
