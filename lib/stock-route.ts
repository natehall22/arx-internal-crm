/**
 * The shared door of the Equipment and Inventory API routes: signed in (401), the company switch on (403), and the acting person
 * with their manage flag (lib/equipment-db.ts `resolveStockActor`). Kept out of lib/equipment-db.ts so that module stays testable
 * without the auth stack.
 */
import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { resolveStockActor, type StockActor } from '@/lib/equipment-db'
import type { OrgFeature } from '@/lib/org-features'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { createServiceClient } from '@/lib/supabase/service'

export type StockProfileRow = { id: string; org_id: string; role: string; custom_role_id?: string | null; is_super_admin?: boolean | null; active?: boolean | null; category_limit?: string[] | null; full_name?: string | null }

export async function stockRequest(feature: Extract<OrgFeature, 'equipment' | 'inventory'>): Promise<
  { admin: ReturnType<typeof createServiceClient>; actor: StockActor; profile: StockProfileRow } | Response
> {
  let profile: StockProfileRow
  try {
    profile = (await requireAuthApi()).profile as unknown as StockProfileRow
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const off = await orgFeatureOffResponse(profile.org_id, feature)
  if (off) return off
  const admin = createServiceClient()
  const actor = await resolveStockActor(admin, profile)
  return { admin, actor, profile }
}

/** A writer's answer as a response. */
export function answer(result: { ok: boolean; status?: number; error?: string }, status = 200): Response {
  if (!result.ok) return NextResponse.json({ error: result.error ?? 'Something went wrong' }, { status: result.status ?? 500 })
  return NextResponse.json(result, { status })
}
