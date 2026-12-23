import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { isSuperAdmin } from '@/lib/super-admin'

/** The door of every owner screen route of the AI connector: signed in (401) and an owner (403). */
export async function aiConnectorOwner(): Promise<{ userId: string; orgId: string } | NextResponse> {
  try {
    const { profile } = await requireAuthApi()
    if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can manage the AI connector' }, { status: 403 })
    return { userId: profile.id, orgId: profile.org_id }
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
