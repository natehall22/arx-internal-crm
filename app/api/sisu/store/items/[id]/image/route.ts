import { NextRequest, NextResponse } from 'next/server'

import { removePhoto, savePhoto, STORE_ITEM_PHOTO, type PhotoResult } from '@/lib/entity-photo'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { sendPrivatePhoto, sisuRouteAuth, uploadedPhoto } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A prize's photo (owner / admin). Storage and the row are handled by the ONE photo store, lib/entity-photo.ts. */
async function change(params: { id: string }, run: (admin: Parameters<typeof savePhoto>[0], orgId: string) => Promise<PhotoResult>) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!isContestAdmin(ctx.actor)) return NextResponse.json({ error: 'Only an owner or admin edits the store.' }, { status: 403 })
  if (!UUID.test(params.id)) return NextResponse.json({ error: STORE_ITEM_PHOTO.notFound }, { status: 404 })
  const r = await run(ctx.admin, ctx.orgId)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  await writeSisuAudit(ctx.admin, ctx.orgId, ctx.actor.id, r.image_url ? 'store_item.photo_set' : 'store_item.photo_removed', params.id)
  return NextResponse.json({ image_url: r.image_url })
}

/** The picture, for anyone signed in at the prize's company. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await sisuRouteAuth()
  return ctx instanceof NextResponse ? ctx : sendPrivatePhoto(ctx, STORE_ITEM_PHOTO, params.id)
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  return change(params, async (admin, orgId) => savePhoto(admin, orgId, STORE_ITEM_PHOTO, params.id, await uploadedPhoto(req)))
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  return change(params, (admin, orgId) => removePhoto(admin, orgId, STORE_ITEM_PHOTO, params.id))
}
