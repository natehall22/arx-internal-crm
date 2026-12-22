import { selectWithVisibleCol } from '@/lib/threads/private-columns'
import { guardThreadSchema } from '@/lib/threads/route-guard'
import { NextResponse } from 'next/server'

import { dealRefOf } from '@/lib/threads/get-thread'

import { jobHiddenFrom } from '@/lib/category-scope'
import { threadAuth, threadDeal } from '@/lib/threads/api'
import { dealIdsForJobs } from '@/lib/threads/job-notes'
import { scrubNotificationsForActivity } from '@/lib/threads/notify'
import { loadMessage } from '@/lib/threads/post-message'
import { AUDIENCES, canDeleteMessage, canPin, canReadMessage, canReclassify, looksLikePricing, type Audience, type DealRef } from '@/lib/threads/visibility'

const MAX_CUSTOMER_PINS = 3

/** Pin / unpin / edit / delete (tombstone) / re-classify. Nothing is ever hard-deleted. */
async function handlePATCH(request: Request, { params }: { params: { id: string } }) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const { admin, viewer } = ctx

  const { data: row } = await selectWithVisibleCol('id, org_id, opportunity_id, production_job_id, customer_id, user_id, body, created_at, audience, restricted_pricing, deleted_at, pinned_at, visible_user_ids', (cols) =>
    admin.from('activities').select(cols).eq('id', params.id).eq('org_id', viewer.orgId).maybeSingle()
  )
  const r = row as {
    id: string; opportunity_id: string | null; production_job_id: string | null; customer_id: string | null; user_id: string | null; body: string | null
    created_at: string; audience: Audience | null; restricted_pricing: boolean | null; deleted_at: string | null; visible_user_ids: string[] | null
  } | null
  if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // A note written on a job with no deal: read as on the deal its job has now, else gated by the job itself.
  const jobDealId = !r.opportunity_id && r.production_job_id ? (await dealIdsForJobs(admin, viewer.orgId, [r.production_job_id])).get(r.production_job_id) ?? null : null
  const dealId = r.opportunity_id ?? jobDealId
  const noDealJobId = !dealId ? r.production_job_id : null
  if (!dealId && !noDealJobId) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  let dealRef: DealRef = null
  if (dealId) {
    const deal = await threadDeal(ctx, dealId)
    if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    dealRef = dealRefOf(deal)
  } else {
    const { data: job } = await admin.from('production_jobs').select('id').eq('id', noDealJobId as string).eq('org_id', viewer.orgId).maybeSingle()
    if (!job || (await jobHiddenFrom(admin, ctx.profile, noDealJobId as string))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (!canReadMessage(viewer, dealRef, { audience: r.audience, restricted_pricing: r.restricted_pricing, user_id: r.user_id, visible_user_ids: r.visible_user_ids })) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (r.deleted_at) return NextResponse.json({ error: 'Message was removed' }, { status: 409 })

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const now = new Date().toISOString()

  switch (body.action) {
    case 'pin': {
      if (!canPin(viewer, r)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      const scope = body.scope === 'customer' ? 'customer' : 'deal'
      if (scope === 'customer') {
        if (!r.customer_id) return NextResponse.json({ error: 'No customer on this deal' }, { status: 409 })
        const { count } = await admin
          .from('activities')
          .select('id', { count: 'exact', head: true })
          .eq('org_id', viewer.orgId).eq('customer_id', r.customer_id).eq('pin_scope', 'customer')
          .not('pinned_at', 'is', null).is('deleted_at', null).neq('id', r.id)
        if ((count ?? 0) >= MAX_CUSTOMER_PINS) return NextResponse.json({ error: `A customer can have ${MAX_CUSTOMER_PINS} alerts` }, { status: 409 })
      }
      const expires = typeof body.expiresAt === 'string' && !Number.isNaN(Date.parse(body.expiresAt)) ? body.expiresAt : null
      await admin.from('activities').update({ pinned_at: now, pinned_by: viewer.userId, pin_scope: scope, pin_expires_at: expires }).eq('id', r.id).eq('org_id', viewer.orgId)
      break
    }
    case 'unpin': {
      if (!canPin(viewer, r)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      await admin.from('activities').update({ pinned_at: null, pinned_by: null, pin_scope: null, pin_expires_at: null }).eq('id', r.id).eq('org_id', viewer.orgId)
      break
    }
    case 'edit': {
      // A message that went to the customer (emailed, shown in their account) cannot be changed afterwards.
      if (r.audience === 'customer') return NextResponse.json({ error: 'A message sent to the customer cannot be edited' }, { status: 409 })
      if (r.user_id !== viewer.userId) return NextResponse.json({ error: 'Only the author can edit' }, { status: 403 })
      const text = typeof body.body === 'string' ? body.body.trim() : ''
      if (!text || text.length > 5000) return NextResponse.json({ error: 'Invalid message' }, { status: 400 })
      // An edit can turn a harmless note into a priced one: re-screen, and never clear an existing flag.
      const flag = r.restricted_pricing === true || looksLikePricing(text) || (r.audience === 'crew' && looksLikePricing(text))
      await admin.from('activities').update({ body: text, edited_at: now, restricted_pricing: flag ? true : r.restricted_pricing }).eq('id', r.id).eq('org_id', viewer.orgId)
      if (flag && r.restricted_pricing !== true) await scrubNotificationsForActivity(admin, r.id)
      break
    }
    case 'delete': {
      if (!canDeleteMessage(viewer, r)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      await admin.from('activities').update({ deleted_at: now, deleted_by: viewer.userId, pinned_at: null }).eq('id', r.id).eq('org_id', viewer.orgId)
      await scrubNotificationsForActivity(admin, r.id, true)
      break
    }
    case 'reclassify': {
      const to = body.audience as Audience
      if (!(AUDIENCES as readonly string[]).includes(to) || !canReclassify(viewer, to, r.audience)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      // A job with no deal holds job talk only (the same audiences postMessage allows there).
      if (noDealJobId && to !== 'production' && to !== 'crew') return NextResponse.json({ error: 'Only job notes can be on a job with no deal' }, { status: 409 })
      // Moving a priced message onto a wider audience (crew leaves the building) flags it; text is re-screened, never un-flagged.
      const flag = r.restricted_pricing === true || looksLikePricing(r.body ?? '')
      await admin.from('activities').update({ audience: to, restricted_pricing: flag ? true : r.restricted_pricing }).eq('id', r.id).eq('org_id', viewer.orgId)
      await scrubNotificationsForActivity(admin, r.id)
      break
    }
    default:
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }
  return NextResponse.json({ message: await loadMessage(admin, viewer.orgId, r.id) })
}

export const PATCH = guardThreadSchema(handlePATCH)
