/**
 * The door for every Sisu Phase 2 route (contests, store, owner review): signed in (401), the company's Sisu
 * incentives switch on (403, the standard feature-off answer), and the contests migration applied (a clear 409 for
 * writes; readers answer `available: false` instead of a 500). Everything after this is company-scoped by `orgId`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { readPrivatePhoto, type PhotoTarget } from '@/lib/entity-photo'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { contestsAvailable } from '@/lib/sisu-contests-db'
import type { ContestActor } from '@/lib/sisu-contest-rules'
import { createServiceClient } from '@/lib/supabase/service'

export type SisuRouteContext = { admin: SupabaseClient; orgId: string; actor: ContestActor & { role: string | null }; available: boolean; customRoleId: string | null }

export async function sisuRouteAuth(): Promise<SisuRouteContext | NextResponse> {
  let profile: { id: string; org_id: string | null; role: string | null; is_super_admin?: boolean | null; active?: boolean | null; custom_role_id?: string | null }
  try {
    ;({ profile } = (await requireAuthApi()) as unknown as { profile: typeof profile })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!profile.org_id) return NextResponse.json({ error: 'No company' }, { status: 400 })
  const off = await orgFeatureOffResponse(profile.org_id, 'incentives')
  if (off) return off
  const admin = createServiceClient()
  const actor = { id: profile.id, role: profile.role, is_super_admin: profile.is_super_admin ?? null, active: profile.active ?? null }
  return { admin, orgId: profile.org_id, actor, available: await contestsAvailable(admin, profile.org_id), customRoleId: profile.custom_role_id ?? null }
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

/** GET of a private Sisu photo: signed in, and the row is in the caller's own company. Kept a day by that browser only; a new photo has a new address. */
export async function sendPrivatePhoto(ctx: SisuRouteContext, target: PhotoTarget, id: string): Promise<NextResponse> {
  const r = UUID.test(id) ? await readPrivatePhoto(ctx.admin, ctx.orgId, target, id) : { ok: false as const, status: 404, error: 'No photo' }
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status, headers: { 'cache-control': 'no-store' } })
  return new NextResponse(r.body, {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', vary: 'Cookie, Authorization', 'x-content-type-options': 'nosniff' },
  })
}

/** The uploaded file of a photo POST (multipart, field `file`); null when there is none. Read only after the caller may change the photo. */
export const uploadedPhoto = async (req: Request): Promise<unknown> => (await req.formData().catch(() => null))?.get('file') ?? null
