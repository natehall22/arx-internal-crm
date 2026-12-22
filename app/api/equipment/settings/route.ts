import { NextResponse } from 'next/server'

import { FLEET_SETTINGS_KEY, listStockPeople, loadFleetSettings } from '@/lib/equipment-db'
import { mergeOrgSettings } from '@/lib/org-settings'
import { stockRequest } from '@/lib/stock-route'
import { isSuperAdmin } from '@/lib/super-admin'
import { isUuid } from '@/lib/uuid'

export const dynamic = 'force-dynamic'

/**
 * Settings → Jobs & plans → Fleet: who gets fleet Tasks (problems, service due, registration / insurance) when a piece has no
 * service person of its own. Owners only. Empty = the company's first owner / admin (the default before this setting).
 */
async function gate() {
  const r = await stockRequest('equipment')
  if (r instanceof Response) return r
  if (!isSuperAdmin(r.profile as never)) return NextResponse.json({ error: 'Only owners can change this.' }, { status: 403 })
  return r
}

export async function GET() {
  const r = await gate()
  if (r instanceof Response) return r
  const [s, people] = await Promise.all([loadFleetSettings(r.admin, r.actor.orgId), listStockPeople(r.admin, r.actor.orgId)])
  return NextResponse.json({ taskUserId: s.taskUserId, people })
}

/** PATCH { taskUserId: uuid | null } */
export async function PATCH(request: Request) {
  const r = await gate()
  if (r instanceof Response) return r
  const body = (await request.json().catch(() => null)) as { taskUserId?: unknown } | null
  const v = body?.taskUserId
  if (v !== null && v !== '' && !isUuid(v)) return NextResponse.json({ error: 'Pick someone from your company' }, { status: 400 })
  const id = v ? (v as string) : null
  if (id) {
    const { activeMember } = await import('@/lib/reminders')
    if (!(await activeMember(r.admin, r.actor.orgId, id))) return NextResponse.json({ error: 'Pick someone from your company' }, { status: 400 })
  }
  const { error } = await mergeOrgSettings(r.admin, r.actor.orgId, id ? { taskUserId: id } : {}, { path: [FLEET_SETTINGS_KEY], remove: id ? [] : ['taskUserId'] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  const { writeAudit } = await import('@/lib/ai-connector/audit')
  await writeAudit(r.admin, { orgId: r.actor.orgId, userId: r.actor.id, clientId: null, tool: 'equipment.settings', recordIds: id ? [id] : [], result: 'ok', detail: 'Fleet task person' }).catch(() => undefined)
  return NextResponse.json({ ok: true, taskUserId: id })
}
