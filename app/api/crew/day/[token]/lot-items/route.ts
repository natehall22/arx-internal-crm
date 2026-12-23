import { NextResponse } from 'next/server'

import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { loadCrewProjectStops } from '@/lib/crew-day-projects'
import { crewIsOwnCrew } from '@/lib/crew-flow-db'
import { cleanClientKey, cleanLotNote, type LotCrewActor } from '@/lib/lot-work'
import { addLotWorkLine, loadCrewAddItemsOn, removeLotWorkLine, updateLotWorkLine } from '@/lib/lot-work-db'
import { crewTapDay } from '@/lib/crew-offline'
import { activeCrewDay } from '@/lib/service-plans-access'
import { crewLinkGone } from '@/lib/crew-link-gone'
import { CREW_WORK_FINISHED_MESSAGE } from '@/lib/crew-link'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

type Gate = { ok: true; admin: ReturnType<typeof createServiceClient>; orgId: string; jobId: string; crew: LotCrewActor; body: Record<string, unknown> } | { ok: false; res: NextResponse }
const fail = (error: string, status: number): { ok: false; res: NextResponse } => ({ ok: false, res: NextResponse.json({ error }, { status }) })

/**
 * The ONE gate for a crew link adding / changing lot items: a live link, the company's "Crew leads can add items in the field" switch,
 * and a project stop in THIS link's own list (today / yesterday, assigned to this crew; the same list as pallets). The write then
 * targets that stop's job only (never a job id from the request).
 */
async function crewGate(request: Request, token: string): Promise<Gate> {
  const admin = createServiceClient()
  const link = await activeCrewDay(admin, token)
  if (!link) return { ok: false, res: NextResponse.json(await crewLinkGone(token), { status: 404 }) }
  if (!(await loadCrewAddItemsOn(admin, link.orgId))) return fail('Adding items is turned off. Ask the office.', 403)
  // Subcontractor links don't add lot items (open owner decision; hidden on their page too).
  if (!(await crewIsOwnCrew(admin, { orgId: link.orgId, subId: link.subId }))) return fail('Ask the office to add items.', 403)
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const id = typeof body.id === 'string' ? body.id : ''
  if (!id) return fail('Pick the stop', 400)
  // The day it was tapped (sent late from the phone's queue: that day's stops and that day's own lines; today or yesterday).
  const today = crewTapDay(body, await loadOrgTimeZone(admin, link.orgId))
  const stops = await loadCrewProjectStops(admin, { orgId: link.orgId, subId: link.subId }, today).catch(() => null)
  if (!stops) return fail('Could not check your stops. Try again.', 503)
  const stop = stops.find((s) => s.id === id)
  if (!stop) return fail('Stop not found', 404)
  // Finished work is closed to the crew (lib/crew-link.ts crewAccessClosed): extras after that go through the office.
  if (stop.finished) return fail(CREW_WORK_FINISHED_MESSAGE, 410)
  return { ok: true, admin, orgId: link.orgId, jobId: stop.jobId, crew: { subId: link.subId, label: link.crewName, today }, body }
}

const qtyOf = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : null)

/**
 * POST { id, itemId, optionKey?, qty, note?, clientKey? } — add an item from the lot's price list. The price is read from the list on the
 * server; none is accepted. `clientKey` = the phone's key for this add attempt: a retry with the same key answers 200 with the line already made.
 */
export async function POST(request: Request, { params }: { params: { token: string } }) {
  const g = await crewGate(request, params.token)
  if (!g.ok) return g.res
  const { body } = g
  if (body.priceCents != null || body.price != null || body.reason != null || body.lineDate != null) return NextResponse.json({ error: 'A crew cannot set a price or date' }, { status: 403 })
  if (typeof body.itemId !== 'string' || !body.itemId) return NextResponse.json({ error: 'Pick an item' }, { status: 400 })
  const qty = qtyOf(body.qty)
  if (qty == null || !Number.isFinite(qty)) return NextResponse.json({ error: 'Quantity must be more than zero' }, { status: 400 })
  const note = cleanLotNote(body.note)
  if (!note.ok) return NextResponse.json({ error: note.error }, { status: 400 })
  const made = await addLotWorkLine(g.admin, g.orgId, null, g.jobId, { itemId: body.itemId, optionKey: typeof body.optionKey === 'string' && body.optionKey ? body.optionKey : null, qty, lineDate: null, priceCents: null, reason: null }, false, { ...g.crew, note: note.note, clientKey: cleanClientKey(body.clientKey) })
  if (!made.ok) return NextResponse.json({ error: made.error }, { status: made.status })
  return NextResponse.json({ id: made.id, existing: made.existing === true }, { status: made.existing ? 200 : 201 })
}

/** PATCH { id, lineId, qty } — change the quantity of this crew's own item from today, while the office has not billed it. */
export async function PATCH(request: Request, { params }: { params: { token: string } }) {
  const g = await crewGate(request, params.token)
  if (!g.ok) return g.res
  const lineId = typeof g.body.lineId === 'string' ? g.body.lineId : ''
  const qty = qtyOf(g.body.qty)
  if (!lineId) return NextResponse.json({ error: 'Pick the item' }, { status: 400 })
  if (qty == null || !Number.isFinite(qty)) return NextResponse.json({ error: 'Quantity must be more than zero' }, { status: 400 })
  const r = await updateLotWorkLine(g.admin, g.orgId, null, g.jobId, lineId, { qty }, false, g.crew)
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}

/** DELETE { id, lineId } — remove this crew's own item from today, while the office has not billed it. */
export async function DELETE(request: Request, { params }: { params: { token: string } }) {
  const g = await crewGate(request, params.token)
  if (!g.ok) return g.res
  const lineId = typeof g.body.lineId === 'string' ? g.body.lineId : ''
  if (!lineId) return NextResponse.json({ error: 'Pick the item' }, { status: 400 })
  const r = await removeLotWorkLine(g.admin, g.orgId, g.jobId, lineId, null, g.crew)
  return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: r.status })
}
