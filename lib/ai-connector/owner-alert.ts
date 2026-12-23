/**
 * Tells the owners (bell + phone push, the notifications every other office alert uses) that a connected AI app is behaving unusually.
 * Once a day per person + app + kind. Names the person and the app, never a customer or anything the app searched for. Never throws.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { appLabelForRedirect } from '@/lib/ai-connector/clients'
import { dbOnceGate, dbRateGate } from '@/lib/ai-connector/rate-limit'
import { VOLUME_ALERT } from '@/lib/ai-connector/config'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { ymdInZone } from '@/lib/timezone'
import { orgDb } from '@/lib/supabase/org-db'
import { isOwnerProfile } from '@/lib/super-admin'

export type AlertKind = 'record_cap' | 'volume' | 'refusals'
const LINK = '/admin/ai-connector'

/** Named by where it sends the person back, never by what it calls itself. */
export async function appLabelOf(admin: SupabaseClient, clientId: string | null): Promise<string> {
  if (!clientId) return 'An AI app'
  const { data } = await admin.from('ai_oauth_clients').select('redirect_uris').eq('client_id', clientId).maybeSingle()
  return appLabelForRedirect((data as { redirect_uris?: string[] | null } | null)?.redirect_uris ?? []) ?? 'An AI app'
}

export async function alertOwners(admin: SupabaseClient, a: { orgId: string; userId: string; clientId: string | null; kind: AlertKind; detail: string; now?: number }): Promise<void> {
  try {
    const day = ymdInZone(new Date(a.now ?? Date.now()), await loadOrgTimeZone(admin, a.orgId))
    if (!(await dbOnceGate(admin, a.now ? () => a.now as number : undefined)(`mcp:alert:${a.kind}:${a.userId}:${a.clientId ?? ''}:${day}`, 26 * 3600))) return
    const db = orgDb(admin, a.orgId)
    const { data } = await db.from('users').select('id, full_name, role, is_super_admin, active')
    const people = (data ?? []) as Array<{ id: string; full_name: string | null; role: string | null; is_super_admin: boolean | null; active: boolean | null }>
    const to = people.filter((p) => isOwnerProfile(p)).map((p) => p.id)
    if (to.length === 0) return
    const who = people.find((p) => p.id === a.userId)?.full_name || 'Someone'
    const title = 'Unusual AI app activity'
    const body = `${await appLabelOf(admin, a.clientId)}, connected by ${who}: ${a.detail}`.slice(0, 200)
    const { error } = await db.from('notifications').insert(to.map((id) => ({ recipient_user_id: id, actor_user_id: null, type: 'ai_connector_alert', title, body, link_url: LINK, data: { kind: a.kind, user_id: a.userId } })))
    if (error) console.error('[ai-connector] owner alert not saved', error.message)
    const { sendPushToUserBackground } = await import('@/lib/push-apns')
    for (const id of to) sendPushToUserBackground(id, title, body.slice(0, 120), { type: 'ai_connector_alert', url: LINK })
  } catch (e) {
    console.error('[ai-connector] owner alert failed', e instanceof Error ? e.message : e)
  }
}

/** Counts one logged call of a connection; over the hourly mark (calls, or refused calls) the owners hear about it. Never throws. */
export async function watchVolume(admin: SupabaseClient, e: { orgId: string; userId: string; clientId: string; refused: boolean }): Promise<void> {
  try {
    const rate = dbRateGate(admin)
    const who = `${e.userId}:${e.clientId}`
    const [calls, refusals] = await Promise.all([rate(`mcp:vol:${who}`, VOLUME_ALERT.callsPerHour, 3600), e.refused ? rate(`mcp:vol-refused:${who}`, VOLUME_ALERT.refusedPerHour, 3600) : Promise.resolve({ ok: true as const })])
    if (!calls.ok) await alertOwners(admin, { ...e, kind: 'volume', detail: `More than ${VOLUME_ALERT.callsPerHour} requests in an hour.` })
    if (!refusals.ok) await alertOwners(admin, { ...e, kind: 'refusals', detail: `More than ${VOLUME_ALERT.refusedPerHour} refused requests in an hour.` })
  } catch (err) {
    console.error('[ai-connector] volume watch failed', err instanceof Error ? err.message : err)
  }
}
