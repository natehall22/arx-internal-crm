/** @jest-environment node */
/**
 * 2026-12-28: two-step sign-in put backup-code hashes in the token and a `factors` list in the stored user. The session cookie
 * reached 4,102 bytes, Safari dropped it silently, and the owner's iPhone looped on /login after a right password.
 */
import { NextResponse } from 'next/server'
import { writeSessionCookies } from '@/lib/supabase/session-refresh'
import { getSupabaseSessionFromCookieStore } from '@/lib/supabase/session-cookie'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://anzqkklwcgaoeunzpqjh.supabase.co'
const NAME = 'sb-anzqkklwcgaoeunzpqjh-auth-token'

const written = (token: string, existing: string[] = []) => {
  const res = NextResponse.next()
  const session = { access_token: token, refresh_token: 'abcdefghijkl', expires_at: 1798480000, expires_in: 3600, token_type: 'bearer', user: { id: 'u', factors: ['x'.repeat(900)] } }
  writeSessionCookies(res, existing, session, true)
  return { lines: res.headers.getSetCookie(), jar: res.cookies.getAll().filter((c) => c.value) }
}
/** What Safari counts: the whole Set-Cookie line. */
const fits = (lines: string[]) => lines.every((l) => Buffer.byteLength(l) <= 4096)

test('a two-step token with ten backup-code hashes is one cookie, well inside the limit, without the user object', () => {
  const payload = JSON.stringify({ sub: 'u', app_metadata: { mfa_backup: Array(10).fill('h'.repeat(32)) }, pad: 'p'.repeat(400) })
  const token = `${'h'.repeat(80)}.${Buffer.from(payload).toString('base64url')}.${'s'.repeat(86)}`
  const { lines, jar } = written(token)
  expect(jar.map((c) => c.name)).toEqual([NAME])
  expect(fits(lines)).toBe(true)
  expect(jar[0].value).not.toContain('factors')
  expect(getSupabaseSessionFromCookieStore({ getAll: () => jar })?.access_token).toBe(token)
})

test.each([3300, 3400, 3480, 3500, 3600, 7000, 12000])('a %i-character token: every cookie fits and reads back whole', (n) => {
  const token = 'a'.repeat(n)
  const { lines, jar } = written(token)
  expect(fits(lines)).toBe(true)
  expect(getSupabaseSessionFromCookieStore({ getAll: () => jar })?.access_token).toBe(token)
})

test('characters that grow when encoded are counted as they travel', () => {
  const token = '",é漢😀'.repeat(400)
  const { lines, jar } = written(token)
  expect(jar.length).toBeGreaterThan(1)
  expect(fits(lines)).toBe(true)
  expect(getSupabaseSessionFromCookieStore({ getAll: () => jar })?.access_token).toBe(token)
})

test('a new sign-in clears what an earlier session left (a stale single cookie would win over new chunks, and the reverse)', () => {
  expect(written('a'.repeat(7000), [NAME]).lines.some((l) => l.startsWith(`${NAME}=;`) && /Max-Age=0/i.test(l))).toBe(true)
  expect(written('short', [`${NAME}.0`, `${NAME}.1`]).lines.filter((l) => /Max-Age=0/i.test(l))).toHaveLength(2)
})
