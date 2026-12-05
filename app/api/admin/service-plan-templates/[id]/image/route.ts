import { NextResponse } from 'next/server'

import { PLAN_TEMPLATE_PHOTO, removePhoto, savePhoto } from '@/lib/entity-photo'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'

export const dynamic = 'force-dynamic'

const expected = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * POST (multipart `file`) / DELETE — the one photo of a plan template or package. Same people as the template editor
 * (admin or owner, `servicePlanRouteAuth('templates')`; field roles never). A photo is presentation: it does not bump the
 * template `version` and sold plans are not touched (they read their template's photo live). The editor sends the save version it holds (`expectedUpdatedAt`); a template that moved on answers 409, so a photo never
 * carries an editor past someone else's change. The reply carries the new `updated_at` (a database trigger moves it) for the editor to adopt.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const ctx = await servicePlanRouteAuth('templates')
  if (ctx instanceof Response) return ctx
  const formData = await request.formData().catch(() => null)
  const r = await savePhoto(ctx.admin, ctx.orgId, PLAN_TEMPLATE_PHOTO, params.id, formData?.get('file'), { expectedUpdatedAt: expected(formData?.get('expectedUpdatedAt')) })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ image_url: r.image_url, updated_at: r.updated_at ?? null })
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const ctx = await servicePlanRouteAuth('templates')
  if (ctx instanceof Response) return ctx
  const r = await removePhoto(ctx.admin, ctx.orgId, PLAN_TEMPLATE_PHOTO, params.id, { expectedUpdatedAt: expected(new URL(request.url).searchParams.get('expectedUpdatedAt')) })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ success: true, image_url: null, updated_at: r.updated_at ?? null })
}
