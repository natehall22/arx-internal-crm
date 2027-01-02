/**
 * The door for every Sisu Phase 2 route (contests, store, owner review): signed in (401), the company's Sisu
 * incentives switch on (403, the standard feature-off answer), and the contests migration applied (a clear 409 for
 * writes; readers answer `available: false` instead of a 500). A subcontractor's own login is refused (403): the database hides the staff
 * from it (`sub_user_deny`), and the service client used here skips that rule. Everything after this is company-scoped by `orgId`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { readPrivatePhoto, type PhotoTarget } from '@/lib/entity-photo'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import type { ContestActor } from '@/lib/sisu-contest-rules'
import { takeSharedAttempt } from '@/lib/db-rate-limit'
import { SUB_LOGIN_ROLE } from '@/lib/role-presets'
import { isSuperAdmin } from '@/lib/super-admin'
import { createServiceClient } from '@/lib/supabase/service'

export type SisuRouteContext = { admin: SupabaseClient; orgId: string; actor: ContestActor & { role: string | null }; available: boolean; customRoleId: string | null; /** Inside a support session (HQ acting as this person). */ support: boolean; uiPrefs: unknown }

/** The refusal for a sub-only login (role `sub`, not a super admin), or null. Every Sisu route that shows staff names, numbers or photos asks this. */
export const refuseSubLogin = (profile: { role: string | null; is_super_admin?: boolean | null }): NextResponse | null =>
  profile.role === SUB_LOGIN_ROLE && !isSuperAdmin(profile) ? NextResponse.json({ error: 'Sisu is for staff.' }, { status: 403 }) : null

/** `contests: false` = this route does not need to know whether contests are set up (one read less; `available` is then false). */
export async function sisuRouteAuth(opts: { contests?: boolean } = {}): Promise<SisuRouteContext | NextResponse> {
  let profile: { id: string; org_id: string | null; role: string | null; is_super_admin?: boolean | null; active?: boolean | null; custom_role_id?: string | null }
  let support = false
  try {
    const auth = (await requireAuthApi()) as unknown as { profile: typeof profile & { ui_prefs?: unknown }; support?: unknown }
    profile = auth.profile
    support = Boolean(auth.support)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!profile.org_id) return NextResponse.json({ error: 'No company' }, { status: 400 })
  const sub = refuseSubLogin(profile)
  if (sub) return sub
  const off = await orgFeatureOffResponse(profile.org_id, 'incentives')
  if (off) return off
  const admin = createServiceClient()
  const actor = { id: profile.id, role: profile.role, is_super_admin: profile.is_super_admin ?? null, active: profile.active ?? null }
  return { admin, orgId: profile.org_id, actor, available: opts.contests !== false && (await contestsAvailable(admin, profile.org_id)), customRoleId: profile.custom_role_id ?? null, support, uiPrefs: (profile as { ui_prefs?: unknown }).ui_prefs ?? null }
}

/** JSON body, or {} when it is not JSON. */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json()
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET of a private Sisu photo: signed in, and the row is in the caller's own company. Kept a day, by that browser only, and only at the
 * address that names this very photo (`v`): `me`, no `v` or an old one would go on showing a photo that was changed or removed.
 */
export async function sendPrivatePhoto(ctx: SisuRouteContext, target: PhotoTarget, id: string, v: string | null): Promise<NextResponse> {
  const r = UUID.test(id) ? await readPrivatePhoto(ctx.admin, ctx.orgId, target, id) : { ok: false as const, status: 404, error: 'No photo' }
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status, headers: { 'cache-control': 'no-store' } })
  return new NextResponse(r.body, {
    headers: { 'content-type': 'image/jpeg', 'cache-control': v === r.version ? 'private, max-age=86400' : 'private, no-store', vary: 'Cookie, Authorization', 'x-content-type-options': 'nosniff' },
  })
}

/** The uploaded file of a photo POST (multipart, field `file`); null when there is none. Read only after the caller may change the photo. */
export const uploadedPhoto = async (req: Request): Promise<unknown> => (await req.formData().catch(() => null))?.get('file') ?? null

/** Drawing a picture is heavy: this many uploads per person, enough for an admin loading a whole team's photos in one go. Null = go ahead. */
const UPLOADS = { limit: 100, seconds: 600 }
export async function tooManyPhotos(ctx: SisuRouteContext): Promise<NextResponse | null> {
  const r = await takeSharedAttempt(ctx.admin, { key: `sisu-photo:${ctx.actor.id}`, ...UPLOADS }, { label: 'sisu photo rate limit' })
  return r.ok ? null : NextResponse.json({ error: 'That is a lot of photos at once. Try again in a few minutes.' }, { status: 429, headers: { 'retry-after': String(r.retryAfterSec) } })
}
