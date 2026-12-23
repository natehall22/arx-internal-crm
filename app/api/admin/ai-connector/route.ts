import { NextResponse } from 'next/server'

import { requireAuthApi } from '@/lib/auth'
import { listAudit, writeAudit } from '@/lib/ai-connector/audit'
import { loadExtraRedirectUris, parseExtraRedirectUris } from '@/lib/ai-connector/clients'
import { AI_CONNECTOR_FEATURE, AI_WRITES_FEATURE, BUILTIN_REDIRECT_URIS, WRITE_SCOPE } from '@/lib/ai-connector/config'
import { listAppliedChanges } from '@/lib/ai-connector/changes-list'
import { CHAT_APPROVE_TOOLS, CHAT_APPROVE_WORDS } from '@/lib/ai-connector/change-risk'
import { loadChatApproveOn } from '@/lib/ai-connector/chat-approve'
import { listGrants, revokeAllForUser, revokeGrant } from '@/lib/ai-connector/store'
import { loadConnectCard } from '@/lib/ai-connector/connect-card'
import { crossSiteWrite } from '@/lib/online-payments/access'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { mergeOrgSettings } from '@/lib/org-settings'
import { createServiceClient } from '@/lib/supabase/service'
import { isSuperAdmin } from '@/lib/super-admin'
import { orgDb } from '@/lib/supabase/org-db'

export const dynamic = 'force-dynamic'

type Owner = { userId: string; orgId: string }

async function owner(): Promise<Owner | NextResponse> {
  try {
    const { profile } = await requireAuthApi()
    if (!isSuperAdmin(profile)) return NextResponse.json({ error: 'Only an owner can manage the AI connector' }, { status: 403 })
    return { userId: profile.id, orgId: profile.org_id }
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

/** GET — owners: is it on, who is connected, the app addresses allowed, and the audit log. (The on/off switch itself is Settings → Features.) */
export async function GET(request: Request) {
  const o = await owner()
  if (o instanceof NextResponse) return o
  const admin = createServiceClient()
  const [enabled, writesEnabled, grants, audit, extra, changes, connectCard, chatApprove] = await Promise.all([
    isOrgFeatureOn(o.orgId, AI_CONNECTOR_FEATURE),
    isOrgFeatureOn(o.orgId, AI_WRITES_FEATURE),
    listGrants(admin, o.orgId),
    listAudit(admin, o.orgId, { limit: 100 }),
    loadExtraRedirectUris(admin, o.orgId),
    listAppliedChanges(admin, o.orgId, 100),
    loadConnectCard(request, o.orgId).catch(() => null),
    loadChatApproveOn(admin, o.orgId),
  ])
  const ids = Array.from(new Set([...grants.map((g) => g.user_id), ...audit.map((a) => a.user_id).filter((x): x is string => !!x), ...changes.map((c) => c.user_id)]))
  const names = new Map<string, string>()
  if (ids.length) {
    const { data } = await orgDb(admin, o.orgId).from('users').select('id, full_name').in('id', ids)
    for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) names.set(u.id, u.full_name ?? 'Unknown')
  }
  return NextResponse.json({
    enabled,
    connectCard,
    writesEnabled,
    builtinRedirectUris: BUILTIN_REDIRECT_URIS,
    extraRedirectUris: extra,
    chatApprove,
    chatApproveList: CHAT_APPROVE_TOOLS.map((t) => CHAT_APPROVE_WORDS[t]),
    connections: grants.map((g) => ({ id: g.id, userId: g.user_id, person: names.get(g.user_id) ?? 'Unknown', app: g.app_label ?? g.client_name ?? 'An app', canWrite: g.scopes.includes(WRITE_SCOPE), connectedAt: g.created_at, lastUsedAt: g.last_used_at })),
    changes: changes.map((c) => ({ id: c.id, when: c.finished_at ?? c.created_at, person: names.get(c.user_id) ?? 'Unknown', tool: c.tool, summary: c.result?.summary ?? '', links: c.result?.links ?? [], failed: c.status === 'failed', stuck: c.stuck, saving: c.status === 'applying' && !c.stuck })),
    audit: audit.map((a) => ({ id: a.id, when: a.created_at, person: a.user_id ? names.get(a.user_id) ?? 'Unknown' : null, tool: a.tool, result: a.result, records: a.record_ids.length, detail: a.detail })),
  })
}

/**
 * PATCH { redirectUris } — extra app addresses this company allows (owners).
 * PATCH { chatApprove: boolean } — may people approve the short chat list (CHAT_APPROVE_TOOLS) in their AI app (owners;
 * default OFF). Which changes are on that list is fixed in code, never a company setting.
 */
export async function PATCH(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const o = await owner()
  if (o instanceof NextResponse) return o
  const body = (await request.json().catch(() => null)) as { redirectUris?: unknown; chatApprove?: unknown } | null
  if (body && 'chatApprove' in body) {
    if (typeof body.chatApprove !== 'boolean') return NextResponse.json({ error: 'Choose on or off.' }, { status: 400 })
    const admin = createServiceClient()
    const { error } = await mergeOrgSettings(admin, o.orgId, { chatApprove: body.chatApprove }, { path: ['aiConnector'] })
    if (error) return NextResponse.json({ error }, { status: 400 })
    await writeAudit(admin, { orgId: o.orgId, userId: o.userId, clientId: null, tool: 'settings.chat_approve', result: 'ok', detail: body.chatApprove ? 'on' : 'off' }).catch(() => undefined)
    return NextResponse.json({ success: true, chatApprove: body.chatApprove })
  }
  const parsed = parseExtraRedirectUris(body?.redirectUris)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const admin = createServiceClient()
  const { error } = await mergeOrgSettings(admin, o.orgId, { redirectUris: parsed.uris }, { path: ['aiConnector'] })
  if (error) return NextResponse.json({ error }, { status: 400 })
  await writeAudit(admin, { orgId: o.orgId, userId: o.userId, clientId: null, tool: 'settings.redirect_uris', result: 'ok', detail: `${parsed.uris.length} address(es)` }).catch(() => undefined)
  return NextResponse.json({ success: true, extraRedirectUris: parsed.uris })
}

/** POST { grantId } or { userId } — disconnect one connection, or everything a person has connected (owners). */
export async function POST(request: Request) {
  if (crossSiteWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const o = await owner()
  if (o instanceof NextResponse) return o
  const body = (await request.json().catch(() => null)) as { grantId?: unknown; userId?: unknown } | null
  const admin = createServiceClient()
  let count = 0
  if (typeof body?.grantId === 'string') count = (await revokeGrant(admin, o.orgId, body.grantId, 'owner_revoked')) ? 1 : 0
  else if (typeof body?.userId === 'string') count = await revokeAllForUser(admin, o.orgId, body.userId, 'owner_revoked')
  else return NextResponse.json({ error: 'Choose a connection or a person' }, { status: 400 })
  if (count === 0) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await writeAudit(admin, { orgId: o.orgId, userId: o.userId, clientId: null, tool: 'oauth.revoke', result: 'ok', detail: 'by an owner', recordIds: typeof body.grantId === 'string' ? [body.grantId] : [] }).catch(() => undefined)
  return NextResponse.json({ success: true, revoked: count })
}
