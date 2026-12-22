import { formatInTimeZone } from 'date-fns-tz'
import { NextRequest, NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { MFA_MAX_GRACE_DAYS, mfaGraceEndsAt, mfaRequiredFor, verifiedFactors } from '@/lib/mfa'
import { dbRateGate } from '@/lib/ai-connector/rate-limit'
import { loadMfaSettings, resetTwoStep } from '@/lib/mfa-server'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { mergeOrgSettings } from '@/lib/org-settings'
import { orgDb } from '@/lib/supabase/org-db'
import { createServiceClient } from '@/lib/supabase/service'
import { isOwnerProfile } from '@/lib/super-admin'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * Settings → Two-step sign-in (owners only, never in a support session): who must use it and who has set it up, the grace days,
 * and resetting a person's two-step sign-in when they lose their phone (audited in permission_audit). Rules: lib/mfa.ts.
 */
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } })

async function owner() {
  try {
    const auth = await requireAuthApi()
    if (auth.support || !isOwnerProfile(auth.profile)) return { refused: json({ error: 'Owners only' }, 403) }
    return { auth }
  } catch {
    return { refused: json({ error: 'Unauthorized' }, 401) }
  }
}

type PersonRow = { id: string; full_name: string | null; email: string | null; role: string | null; is_super_admin: boolean | null; active: boolean | null }

export async function GET() {
  const { auth, refused } = await owner()
  if (!auth) return refused
  const admin = createServiceClient()
  const orgId = auth.profile.org_id
  const settings = await loadMfaSettings(admin, orgId)
  const { data, error } = await orgDb(admin, orgId).from('users').select('id, full_name, email, role, is_super_admin, active').eq('active', true).order('full_name')
  if (error) return json({ error: 'Could not load people' }, 500)
  const rows = (data ?? []) as PersonRow[]
  // One auth read per person, ten at a time (an owner screen, bounded by the company's own size).
  const enrolled = new Map<string, boolean>()
  for (let i = 0; i < rows.length; i += 10) {
    await Promise.all(
      rows.slice(i, i + 10).map(async (r) => {
        const { data: u } = await admin.auth.admin.getUserById(r.id)
        enrolled.set(r.id, verifiedFactors(u?.user).length > 0)
      })
    )
  }
  const people = rows
    .map((r) => ({ id: r.id, name: r.full_name || r.email || 'Unnamed', role: r.role, required: mfaRequiredFor(r), enrolled: enrolled.get(r.id) === true }))
    .filter((p) => p.required || p.enrolled)
  const graceEndsAt = settings.graceStartedAt ? mfaGraceEndsAt(settings) : null
  const tz = await loadOrgTimeZone(admin, orgId)
  return json({
    graceDays: settings.graceDays,
    requireInApp: settings.requireInApp,
    graceEndsAt,
    // A day in the company's time zone.
    graceEndsLabel: graceEndsAt ? formatInTimeZone(new Date(graceEndsAt), tz, 'MMMM d, yyyy') : null,
    maxGraceDays: MFA_MAX_GRACE_DAYS,
    people,
  })
}

export async function PUT(req: NextRequest) {
  const { auth, refused } = await owner()
  if (!auth) return refused
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const set: Record<string, unknown> = {}
  if ('graceDays' in body) {
    const n = Number(body.graceDays)
    if (!Number.isInteger(n) || n < 0 || n > MFA_MAX_GRACE_DAYS) return json({ error: `Pick 0 to ${MFA_MAX_GRACE_DAYS} days.` }, 400)
    set.graceDays = n
  }
  if ('requireInApp' in body) {
    if (typeof body.requireInApp !== 'boolean') return json({ error: 'Invalid request' }, 400)
    set.requireInApp = body.requireInApp
  }
  if (!Object.keys(set).length) return json({ error: 'Invalid request' }, 400)
  const saved = await mergeOrgSettings(createServiceClient(), auth.profile.org_id, set, { path: ['twoStep'] })
  if (saved.error) return json({ error: 'Could not save' }, 500)
  return json({ ok: true })
}

/**
 * { action: 'reset', userId }: remove the person's authenticator apps and backup codes, end their sessions, email them
 * (lib/mfa-server.ts resetTwoStep; audit row first). The owner must have passed two-step themselves, and resets are rate-limited.
 */
export async function POST(req: NextRequest) {
  const { auth, refused } = await owner()
  if (!auth) return refused
  if (auth.mfa?.aal !== 'aal2') return json({ error: 'Set up two-step sign-in on your own account and sign in with it first.' }, 403)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const userId = typeof body.userId === 'string' ? body.userId : ''
  if (body.action !== 'reset' || !userId) return json({ error: 'Invalid request' }, 400)
  const admin = createServiceClient()
  const gate = await dbRateGate(admin)(`mfa:reset:${auth.profile.id}`, 10, 3600)
  if (!gate.ok) return json({ error: 'Too many resets. Try again later.' }, 429)
  const r = await resetTwoStep(admin, { orgId: auth.profile.org_id, actorUserId: auth.profile.id, targetUserId: userId, by: 'owner' })
  if (!r.ok) return json({ error: r.error }, r.status)
  return json({ ok: true, removed: r.removed, signedOut: r.sessionsEnded })
}
