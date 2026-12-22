import { formatInTimeZone } from 'date-fns-tz'
import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'

import { CompanyLookupUnavailableError, requireAuthForTwoStep } from '@/lib/auth'
import { COMPANY_LOOKUP_UNAVAILABLE } from '@/lib/company-host'
import { normalizeBackupCode, normalizeTotpCode, verifiedFactors } from '@/lib/mfa'
import {
  backupCodesLeft,
  clearBackupCodes,
  enrollTotp,
  issueBackupCodes,
  listOwnFactors,
  logMfaEvent,
  removeAllFactors,
  spendBackupCode,
  verifyTotp,
  type GoTrueSession,
} from '@/lib/mfa-server'
import { dbRateGate } from '@/lib/ai-connector/rate-limit'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { PRODUCT_NAME } from '@/lib/product'
import { createServiceClient } from '@/lib/supabase/service'
import { writeSessionCookies } from '@/lib/supabase/session-refresh'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

/**
 * The person's OWN two-step sign-in (rules: lib/mfa.ts, docs/rules/access-and-permissions.md). Works before two-step is passed
 * (that is its job), so it uses requireAuthForTwoStep, never requireAuthApi. Browser: the upgraded session is written to the
 * session cookie. iPhone app (Bearer): the upgraded tokens come back in `session` for the app to store.
 * Never inside a support session (also refused by SUPPORT_NEVER_PATHS before this runs).
 */
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })

async function who() {
  try {
    const a = await requireAuthForTwoStep()
    if (!a || !a.accessToken) return { refused: json({ error: 'Unauthorized' }, 401) }
    if (a.context.support) return { refused: json({ error: 'Not available in support access' }, 403) }
    return { a: { ...a, accessToken: a.accessToken } }
  } catch (e) {
    if (e instanceof CompanyLookupUnavailableError) return { refused: json({ error: 'Temporarily unavailable', code: COMPANY_LOOKUP_UNAVAILABLE }, 503) }
    return { refused: json({ error: 'Unauthorized' }, 401) }
  }
}

export async function GET() {
  const { a, refused } = await who()
  if (!a) return refused
  const factors = await listOwnFactors(a.accessToken)
  if (!factors) return json({ error: 'Unauthorized' }, 401)
  const verified = verifiedFactors({ factors })
  const mfa = a.context.mfa
  const admin = createServiceClient()
  // The set-up deadline as a day in the COMPANY's time zone (never the phone's clock).
  const graceEndsLabel = mfa?.graceEndsAt
    ? formatInTimeZone(new Date(mfa.graceEndsAt), await loadOrgTimeZone(admin, a.context.profile.org_id), 'EEEE, MMMM d')
    : null
  return json({
    required: mfa?.required ?? false,
    enrolled: verified.length > 0,
    need: mfa?.need ?? 'ok',
    passed: mfa?.aal === 'aal2',
    graceEndsAt: mfa?.graceEndsAt ?? null,
    graceEndsLabel,
    backupCodesLeft: verified.length ? await backupCodesLeft(admin, a.context.authUser.id) : 0,
    factors: verified.map((f) => ({ id: f.id, createdAt: f.created_at ?? null })),
  })
}

export async function POST(req: NextRequest) {
  const { a, refused } = await who()
  if (!a) return refused
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(body.action ?? '')
  const admin = createServiceClient()
  const userId = a.context.authUser.id
  const orgId = a.context.profile.org_id
  const passed = a.context.mfa?.aal === 'aal2'

  if (action === 'enroll') {
    const factors = await listOwnFactors(a.accessToken)
    if (!factors) return json({ error: 'Unauthorized' }, 401)
    // Adding an app when one is already set up needs a session that has passed two-step (Supabase enforces it too).
    if (verifiedFactors({ factors }).length > 0 && !passed) return json({ error: 'Enter the code from your app first.' }, 403)
    const { data: org } = await admin.from('orgs').select('name').eq('id', orgId).maybeSingle()
    const issuer = String((org as { name?: string } | null)?.name || PRODUCT_NAME)
    const r = await enrollTotp(a.accessToken, issuer)
    if (!r.ok) return json({ error: r.status === 422 ? 'Two-step sign-in is not turned on for this app yet. Ask the product team.' : 'Could not start set-up. Try again.' }, r.status === 401 ? 401 : 502)
    return json({ factorId: r.data.factorId, uri: r.data.uri || null, secret: r.data.secret })
  }

  if (action === 'verify') {
    const code = normalizeTotpCode(body.code)
    if (!code) return json({ error: 'Enter the 6-digit code from your app.' }, 400)
    const factors = await listOwnFactors(a.accessToken)
    if (!factors) return json({ error: 'Unauthorized' }, 401)
    // The factor must be the person's own: a set-up in progress (by id) or, to sign in, their app.
    const factor = body.factorId ? factors.find((f) => f.id === body.factorId) : verifiedFactors({ factors })[0]
    if (!factor) return json({ error: 'Start set-up again.' }, 404)
    const isNew = factor.status !== 'verified'
    const r = await verifyTotp(a.accessToken, factor.id, code)
    if (!r.ok) return json({ error: r.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'That code did not work. Check the time on your phone and try the newest code.' }, r.status === 429 ? 429 : 400)
    let backupCodes: string[] | null = null
    if (isNew) {
      backupCodes = await issueBackupCodes(admin, userId)
      await logMfaEvent(admin, { orgId, actorUserId: userId, targetUserId: userId, action: 'grant', before: 'off', after: 'on (set up by the person)' }).catch((e) => console.error('[mfa]', e))
    }
    return answerWithSession(r.data, a.bearer, { ok: true, backupCodes }, req.url.startsWith('https'))
  }

  if (action === 'backup_codes') {
    if (!passed || !a.context.mfa?.enrolled) return json({ error: 'Enter the code from your app first.' }, 403)
    const codes = await issueBackupCodes(admin, userId)
    if (!codes) return json({ error: 'Could not make new codes. Try again.' }, 500)
    return json({ ok: true, backupCodes: codes })
  }

  if (action === 'recover') {
    const code = normalizeBackupCode(body.code)
    if (!code) return json({ error: 'Backup codes look like ABCDE-FGHJK.' }, 400)
    const gate = await dbRateGate(admin)(`mfa:recover:${userId}`, 5, 900)
    if (!gate.ok) return json({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429)
    if (!(await spendBackupCode(admin, userId, code))) return json({ error: 'That backup code did not work.' }, 400)
    await logMfaEvent(admin, { orgId, actorUserId: userId, targetUserId: userId, action: 'default', before: 'on', after: 'off (backup code used)' }).catch((e) => console.error('[mfa]', e))
    const removed = await removeAllFactors(admin, userId)
    if (removed === null) return json({ error: 'Could not remove your old app. Ask an owner to reset two-step sign-in.' }, 500)
    await clearBackupCodes(admin, userId)
    return json({ ok: true, next: 'enroll' })
  }

  if (action === 'remove') {
    if (!passed) return json({ error: 'Enter the code from your app first.' }, 403)
    const removed = await removeAllFactors(admin, userId)
    if (removed === null) return json({ error: 'Could not turn it off. Try again.' }, 500)
    await clearBackupCodes(admin, userId)
    await logMfaEvent(admin, { orgId, actorUserId: userId, targetUserId: userId, action: 'default', before: 'on', after: 'off (removed by the person)' }).catch((e) => console.error('[mfa]', e))
    return json({ ok: true })
  }

  return json({ error: 'Invalid request' }, 400)
}

function answerWithSession(session: GoTrueSession, bearer: boolean, body: Record<string, unknown>, secure: boolean): NextResponse {
  if (bearer) {
    // The app stores these in place of the tokens it has (same session, now passed two-step).
    return json({ ...body, session: { access_token: session.access_token, refresh_token: session.refresh_token, expires_at: session.expires_at, expires_in: session.expires_in, token_type: session.token_type ?? 'bearer' } })
  }
  const res = json(body)
  let names: string[] = []
  try {
    names = cookies().getAll().map((c) => c.name)
  } catch {
    names = []
  }
  writeSessionCookies(res, names, { ...session, user: session.user }, secure)
  return res
}
