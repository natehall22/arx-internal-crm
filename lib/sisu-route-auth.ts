/**
 * The door for every Sisu Phase 2 route (contests, store, owner review): signed in (401), the company's Sisu
 * incentives switch on (403, the standard feature-off answer), and the contests migration applied (a clear 409 for
 * writes; readers answer `available: false` instead of a 500). Everything after this is company-scoped by `orgId`.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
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
