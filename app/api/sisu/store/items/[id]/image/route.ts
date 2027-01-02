import { NextRequest, NextResponse } from 'next/server'

import { removePhoto, savePhoto, STORE_ITEM_PHOTO, type PhotoResult } from '@/lib/entity-photo'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { sendPrivatePhoto, sisuRouteAuth, tooManyPhotos, uploadedPhoto } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A prize's photo (owner / admin). Storage and the row are handled by the ONE photo store, lib/entity-photo.ts. */
async function change(params: { id: string }, run: (admin: Parameters<typeof savePhoto>[0], orgId: string, id: string) => Promise<PhotoResult>, upload = false) {
  const id = params.id.toLowerCase() // the iPhone writes ids in capitals
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  if (!isContestAdmin(ctx.actor)) return NextResponse.json({ error: 'Only an owner or admin edits the store.' }, { status: 403 })
  if (!UUID.test(id)) return NextResponse.json({ error: STORE_ITEM_PHOTO.notFound }, { status: 404 })
  const wait = upload ? await tooManyPhotos(ctx) : null
  if (wait) return wait
  const r = await run(ctx.admin, ctx.orgId, id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  if (!r.nothing) await writeSisuAudit(ctx.admin, ctx.orgId, ctx.actor.id, r.image_url ? 'store_item.photo_set' : 'store_item.photo_removed', id)
  return NextResponse.json({ image_url: r.image_url })
}

/** The picture, for anyone signed in at the prize's company. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await sisuRouteAuth({ contests: false })
  return ctx instanceof NextResponse ? ctx : sendPrivatePhoto(ctx, STORE_ITEM_PHOTO, params.id.toLowerCase(), req.nextUrl.searchParams.get('v'))
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  return change(params, async (admin, orgId, id) => savePhoto(admin, orgId, STORE_ITEM_PHOTO, id, await uploadedPhoto(req)), true)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  return change(params, (admin, orgId, id) => removePhoto(admin, orgId, STORE_ITEM_PHOTO, id))
}
