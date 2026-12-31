import { NextRequest, NextResponse } from 'next/server'

import { PERSON_PHOTO, removePhoto, savePhoto, type PhotoResult } from '@/lib/entity-photo'
import { isContestAdmin } from '@/lib/sisu-contest-rules'
import { writeSisuAudit } from '@/lib/sisu-contests-db'
import { sendPrivatePhoto, sisuRouteAuth, uploadedPhoto, type SisuRouteContext } from '@/lib/sisu-route-auth'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: { id: string } }

/** `me` = the signed-in person. */
const personOf = (ctx: SisuRouteContext, { params }: Ctx) => (params.id === 'me' ? ctx.actor.id : params.id)

/** Your own photo, or anyone's in your company for an owner / admin (active or not, so photos can be loaded ahead). One audit row per change. */
async function change(route: Ctx, run: (ctx: SisuRouteContext, id: string) => Promise<PhotoResult>) {
  const ctx = await sisuRouteAuth()
  if (ctx instanceof NextResponse) return ctx
  const id = personOf(ctx, route)
  if (id !== ctx.actor.id && !isContestAdmin(ctx.actor)) return NextResponse.json({ error: 'You can change only your own photo.' }, { status: 403 })
  if (!UUID.test(id)) return NextResponse.json({ error: PERSON_PHOTO.notFound }, { status: 404 })
  const r = await run(ctx, id)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  await writeSisuAudit(ctx.admin, ctx.orgId, ctx.actor.id, r.image_url ? 'person.photo_set' : 'person.photo_removed', id)
  return NextResponse.json({ photo_url: r.image_url })
}

/** The picture, for anyone signed in at the person's company. */
export async function GET(_req: NextRequest, route: Ctx) {
  const ctx = await sisuRouteAuth()
  return ctx instanceof NextResponse ? ctx : sendPrivatePhoto(ctx, PERSON_PHOTO, personOf(ctx, route))
}

export async function POST(req: NextRequest, route: Ctx) {
  return change(route, async (ctx, id) => savePhoto(ctx.admin, ctx.orgId, PERSON_PHOTO, id, await uploadedPhoto(req)))
}

export async function DELETE(_req: NextRequest, route: Ctx) {
  return change(route, (ctx, id) => removePhoto(ctx.admin, ctx.orgId, PERSON_PHOTO, id))
}
