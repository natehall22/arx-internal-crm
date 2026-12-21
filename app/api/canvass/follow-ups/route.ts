import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { createPinFollowUp, loadPinFollowUps, readPinFollowUpInput, type PinFollowUpActor } from '@/lib/pin-follow-up'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/**
 * Pin follow-ups (lib/pin-follow-up.ts is the one tool; web canvass app now, iPhone app later).
 *  GET  ?leadId= → { enabled, today, presets, linkReady, followUps } — off / a pin this person can't see = { enabled: false }.
 *  POST { leadId, dueOn, dueTime, note } → { reminder, linked, reused } — a timed task for the rep, on their own calendar.
 *  Done = PATCH /api/reminders/<id> { done: true } (the existing task route).
 */
async function actor(): Promise<PinFollowUpActor | null> {
  try {
    const { profile } = await requireAuthApi()
    return profile as unknown as PinFollowUpActor
  } catch {
    return null
  }
}

export async function GET(request: Request) {
  const who = await actor()
  if (!who) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const leadId = new URL(request.url).searchParams.get('leadId')
  try {
    const r = await loadPinFollowUps(createServiceClient(), who, leadId)
    // A refusal is an ordinary answer here (the button just doesn't show), never an error page.
    if (!r.ok) return NextResponse.json({ enabled: false, followUps: [] })
    return NextResponse.json({ enabled: true, today: r.today, presets: r.presets, linkReady: r.linkReady, followUps: r.followUps.map((f) => ({ id: f.id, body: f.body, dueOn: f.dueOn, dueTime: f.dueTime, assigneeName: f.assigneeName, mine: f.assigneeId === who.id })) })
  } catch (e) {
    console.error('GET /api/canvass/follow-ups failed', e)
    return NextResponse.json({ error: 'Could not load follow-ups. Try again.' }, { status: 503 })
  }
}

export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const who = await actor()
  if (!who) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const input = readPinFollowUpInput(await request.json().catch(() => null))
  if ('error' in input) return NextResponse.json({ error: input.error }, { status: 400 })
  try {
    const r = await createPinFollowUp(createServiceClient(), who, input)
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    const f = r.reminder
    return NextResponse.json({ reminder: { id: f.id, body: f.body, dueOn: f.dueOn, dueTime: f.dueTime }, linked: r.linked, reused: r.reused }, { status: r.reused ? 200 : 201 })
  } catch (e) {
    console.error('POST /api/canvass/follow-ups failed', e)
    return NextResponse.json({ error: 'Could not save the follow-up. Try again.' }, { status: 500 })
  }
}
