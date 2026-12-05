import { NextRequest, NextResponse } from 'next/server'
import { requireAuthApi } from '@/lib/auth'
import { PRICEBOOK_ITEM_PHOTO, removePhoto, savePhoto } from '@/lib/entity-photo'
import { canEditPriceLists } from '@/lib/price-list-access'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

// Same admin / operations rule as price lists (lib/price-list-access.ts canEditPriceLists). The storage work is the ONE photo store, lib/entity-photo.ts.

async function gate() {
  let profile
  try {
    ;({ profile } = await requireAuthApi())
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!canEditPriceLists(profile.role as string)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  return profile
}

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const profile = await gate()
  if (profile instanceof Response) return profile
  const formData = await request.formData().catch(() => null)
  const r = await savePhoto(createServiceClient(), profile.org_id, PRICEBOOK_ITEM_PHOTO, params.id, formData?.get('file'))
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ image_url: r.image_url })
}

export async function DELETE(_request: NextRequest, { params }: { params: { id: string } }) {
  const profile = await gate()
  if (profile instanceof Response) return profile
  const r = await removePhoto(createServiceClient(), profile.org_id, PRICEBOOK_ITEM_PHOTO, params.id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ success: true })
}
