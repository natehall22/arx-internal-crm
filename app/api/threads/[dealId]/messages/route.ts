import { guardThreadSchema } from '@/lib/threads/route-guard'
import { NextResponse } from 'next/server'

import { dealRefOf } from '@/lib/threads/get-thread'

import { parseContact } from '@/lib/customer-contact'
import { getTimeline } from '@/lib/threads/get-thread'
import { threadAuth, threadDeal, type ThreadCtx } from '@/lib/threads/api'
import { notifyMessage } from '@/lib/threads/notify'
import { loadOrgFeatures } from '@/lib/org-features'
import { orgFeatureOffResponse } from '@/lib/org-features-server'
import { refuseDraftNoteTask } from '@/lib/note-task'
import { createServiceClient } from '@/lib/supabase/service'
import { sendCustomerReply } from '@/lib/customer-messages-db'
import { STAFF_TEXT_MAX } from '@/lib/sms/compliance'
import { loadTextDeliveries } from '@/lib/sms/delivery'
import { textStatus } from '@/lib/sms/gate'
import { loadMessage, postMessage } from '@/lib/threads/post-message'
import { resolveByReply } from '@/lib/threads/waiting'
import { AUDIENCES, canReadMessage, defaultAudience, writableAudiences, type Audience } from '@/lib/threads/visibility'
import { getOrgBrand } from '@/lib/org-brand'
import { anyMessageOn } from '@/lib/customer-messages'
import { messageSettingsOf } from '@/lib/customer-messages-db'

async function customerChannelOn(orgId: string): Promise<boolean> {
  const f = await loadOrgFeatures(createServiceClient(), orgId)
  return f.customerPortal || f.customerMessages || f.texting
}

/** Same test `sendCustomerReply` starts with (`loadSendContext`): the switch is on AND at least one automatic email type is on. Fails to false. */
async function customerEmailWillGo(admin: ThreadCtx['admin'], orgId: string, switchOn: boolean): Promise<boolean> {
  if (!switchOn) return false
  try {
    const { data } = await admin.from('orgs').select('settings').eq('id', orgId).maybeSingle()
    return anyMessageOn(messageSettingsOf((data as { settings: Record<string, unknown> | null } | null)?.settings), 'email')
  } catch {
    return false
  }
}

async function handleGET(request: Request, { params }: { params: { dealId: string } }) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const deal = await threadDeal(ctx, params.dealId)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const url = new URL(request.url)
  const audiences = (url.searchParams.get('audience') ?? '')
    .split(',')
    .filter((a): a is Audience => (AUDIENCES as readonly string[]).includes(a))
  const dealRef = dealRefOf(deal)

  // Jump to a message (search result / notification deep link): page so that it is the newest row.
  let before = url.searchParams.get('before')
  const around = url.searchParams.get('around')
  if (around && !before) {
    const target = await loadMessage(ctx.admin, ctx.viewer.orgId, around)
    if (target && canReadMessage(ctx.viewer, dealRef, target)) before = new Date(Date.parse(target.created_at) + 1).toISOString()
  }
  const timeline = await getTimeline(ctx.admin, ctx.viewer, deal, {
    scope: url.searchParams.get('scope') === 'customer' ? 'customer' : 'deal',
    audiences,
    humanOnly: url.searchParams.get('humanOnly') === '1',
    before,
    limit: Number(url.searchParams.get('limit')) || undefined,
  })
  const surfaceParam = url.searchParams.get('surface')
  const surface = surfaceParam === 'sales' || surfaceParam === 'job' || surfaceParam === 'overview' ? surfaceParam : 'other'
  // Texts a staff member sent from here: delivered / waiting / not sent, under the message (only with texting on).
  const features = await loadOrgFeatures(ctx.admin, ctx.viewer.orgId)
  const toCustomerIds = features.texting ? timeline.messages.filter((m) => m.audience === 'customer').map((m) => m.id) : []
  const textDeliveries = toCustomerIds.length ? await loadTextDeliveries(ctx.admin, ctx.viewer.orgId, toCustomerIds).catch(() => ({})) : {}
  // Names for the "Private — you, owners, <names>" badge: only for the private notes this person can already read.
  const privateIds = Array.from(new Set([...timeline.messages, ...timeline.pinned].filter((m) => m.audience === 'private').flatMap((m) => m.visible_user_ids)))
  const privateNames: Record<string, string> = {}
  if (privateIds.length) {
    const { data: named } = await ctx.admin.from('users').select('id, full_name').eq('org_id', ctx.viewer.orgId).in('id', privateIds)
    for (const u of (named ?? []) as Array<{ id: string; full_name: string | null }>) privateNames[u.id] = u.full_name || 'Someone'
  }
  return NextResponse.json({
    ...timeline,
    ...(privateIds.length ? { privateNames } : {}),
    ...(features.texting ? { texting: true, textDeliveries } : {}),
    // What "To customer" really does here: shown in the portal (portal on) and emailed (automatic customer emails on). The composer words itself from these.
    customerPortal: features.customerPortal,
    customerEmail: await customerEmailWillGo(ctx.admin, ctx.viewer.orgId, features.customerMessages),
    hasCustomer: !!deal.customer_id,
    writable: writableAudiences(ctx.viewer, dealRef, await customerChannelOn(ctx.viewer.orgId)),
    defaultAudience: defaultAudience(ctx.viewer, { surface }, dealRef),
    // The same default for each place the person can be working, so the browser can follow the section they are in without re-reading.
    defaultAudiences: Object.fromEntries((['sales', 'job', 'overview', 'other'] as const).map((sf) => [sf, defaultAudience(ctx.viewer, { surface: sf }, dealRef)])),
    canAllowSetters: !ctx.viewer.pricingBarred,
    canPin: ctx.viewer.ownerLike || ctx.viewer.jobEdit || ctx.viewer.managerLike,
    canPinOwn: ctx.viewer.closerLike,
    viewerId: ctx.viewer.userId,
    isOwner: ctx.viewer.ownerLike,
    seesSalesHistoryChip: ctx.viewer.jobBoard && !ctx.viewer.ownerLike,
  })
}

async function handlePOST(request: Request, { params }: { params: { dealId: string } }) {
  const ctx = await threadAuth()
  if (ctx instanceof NextResponse) return ctx
  const deal = await threadDeal(ctx, params.dealId)
  if (!deal) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (body.contact !== undefined && !parseContact(body.contact)) {
    return NextResponse.json({ error: 'Pick how the contact went' }, { status: 400 })
  }
  // "Text customer": a reply TO the customer sent by text instead of email. Picked on purpose (never a default), and
  // refused BEFORE anything is posted when the customer can't be texted (so nothing lands in their portal unsent).
  const bySms = body.channel === 'sms'
  if (bySms) {
    if (body.audience !== 'customer') return NextResponse.json({ error: 'A text goes to the customer: pick “To customer”.' }, { status: 400 })
    if (typeof body.body === 'string' && body.body.trim().length > STAFF_TEXT_MAX) return NextResponse.json({ error: `A text can be ${STAFF_TEXT_MAX} characters at most.` }, { status: 400 })
    if (!deal.customer_id) return NextResponse.json({ error: 'This deal has no customer on file yet, so there is nobody to text.' }, { status: 409 })
    const status = await textStatus(ctx.admin, ctx.viewer.orgId, deal.customer_id)
    if (status.state === 'blocked') return NextResponse.json({ error: status.message, code: status.code }, { status: 409 })
  }
  // "+ Task" beside Send: the task's fields come along so a task that would be refused stops the note too (nothing half-sent).
  // The task itself is then saved by POST /api/reminders from the posted note.
  const task = body.task && typeof body.task === 'object' ? (body.task as Record<string, unknown>) : null
  if (task) {
    const off = await orgFeatureOffResponse(ctx.viewer.orgId, 'reminders')
    if (off) return off
  }
  const res = await postMessage(ctx.admin, ctx.profile, deal, {
    body: typeof body.body === 'string' ? body.body : '',
    surface: body.surface === 'sales' || body.surface === 'job' || body.surface === 'overview' ? body.surface : 'other',
    audience: (AUDIENCES as readonly string[]).includes(String(body.audience)) ? (body.audience as Audience) : null,
    replyToId: typeof body.replyToId === 'string' ? body.replyToId : null,
    selectedMentionIds: Array.isArray(body.selectedMentionIds) ? body.selectedMentionIds.filter((x): x is string => typeof x === 'string') : [],
    visibleUserIds: Array.isArray(body.visibleUserIds) ? body.visibleUserIds.filter((x): x is string => typeof x === 'string') : null,
    priority: body.priority === 'urgent' || body.priority === 'needs_reply' ? body.priority : null,
    allowSetters: body.allowSetters === true,
    clientId: typeof body.clientId === 'string' ? body.clientId : null,
    source: 'web',
    contact: body.contact === undefined ? null : parseContact(body.contact),
  }, { viewer: ctx.viewer, ...(task ? { check: (gate) => refuseDraftNoteTask(ctx.admin, ctx.profile, ctx.viewer, deal, gate, task) } : {}) })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })

  // Answering clears that person's open items for the message they replied to.
  if (res.message.reply_to_id) await resolveByReply(ctx.admin, ctx.viewer.userId, [res.message.reply_to_id])

  await notifyMessage(ctx.admin, {
    orgId: ctx.viewer.orgId,
    senderId: ctx.viewer.userId,
    senderName: ctx.profile.full_name || `${(await getOrgBrand(ctx.admin, ctx.viewer.orgId)).shortName || 'Your'} Team`,
    message: res.message,
    deal: { id: deal.id, customerId: deal.customer_id, leadId: deal.lead_id, label: await dealLabel(ctx.admin, ctx.viewer.orgId, deal.id) },
    recipients: res.recipients,
    blindMentions: res.blindMentions,
  }).catch((e) => console.error('notifyMessage', e))

  // "To customer": the customer also gets it by email (company From); the portal shows it either way.
  const sent = res.message.audience === 'customer' && deal.customer_id && !res.replayed ? await sendCustomerReply(ctx.admin, ctx.viewer.orgId, deal.customer_id, res.message.id, res.message.body, bySms ? { channel: 'sms', userId: ctx.viewer.userId } : {}) : undefined

  return NextResponse.json({ message: res.message, pricingNotice: res.pricingNotice, ...(sent ? (bySms ? { texted: sent } : { emailed: sent }) : {}) })
}

async function dealLabel(admin: ThreadCtx['admin'], orgId: string, dealId: string) {
  const { data } = await admin.from('opportunities').select('address_text').eq('id', dealId).eq('org_id', orgId).maybeSingle()
  return (data as { address_text?: string | null } | null)?.address_text || 'Job'
}

export const GET = guardThreadSchema(handleGET)
export const POST = guardThreadSchema(handlePOST)
