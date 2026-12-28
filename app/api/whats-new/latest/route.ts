import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { newestMarker } from '@/lib/product-updates'
import { loadProductUpdates } from '@/lib/product-updates-server'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** The newest product update the caller can see, for the menu's "What's new" dot. No company data. */
export async function GET() {
  let auth
  try {
    auth = await requireAuthApi()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const updates = await loadProductUpdates(createServiceClient(), auth.authUser.id, auth.profile)
    return NextResponse.json({ user: auth.profile.id, latest: newestMarker(updates) })
  } catch (e) {
    console.error('GET /api/whats-new/latest', e)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}
