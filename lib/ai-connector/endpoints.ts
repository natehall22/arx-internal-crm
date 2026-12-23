/** The OAuth endpoints as plain functions (token, register, revoke, consent) so tests call them directly; routes are one-liners. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { waitUntil } from '@vercel/functions'

import { writeAudit } from '@/lib/ai-connector/audit'
import { authorizeRedirect, checkAuthorizeRequest } from '@/lib/ai-connector/authorize'
import { chatConsentScopes } from '@/lib/ai-connector/change-risk'
import { loadChatApproveOn } from '@/lib/ai-connector/chat-approve'
import { loadClient, loadExtraRedirectUris, registerClient, validateRegistration, type MetadataFetcher } from '@/lib/ai-connector/clients'
import { AI_CONNECTOR_FEATURE, AI_WRITES_FEATURE, RATE_LIMITS, UNUSED_CLIENT_DAYS, WRITE_SCOPE } from '@/lib/ai-connector/config'
import { sendAiAppConnectedEmail } from '@/lib/ai-connector/connected-email'
import { randomToken, signConsentTicket, verifyConsentTicket } from '@/lib/ai-connector/crypto'
import { createAuthCode, exchangeCode, refreshTokens, revokeByToken, revokeGrant, type OAuthFailure } from '@/lib/ai-connector/store'
import { corsHeaders, mcpResource, requestOrigin } from '@/lib/ai-connector/urls'
import { fenceAllowsOrg, type CompanyFence } from '@/lib/company-host'
import { isOrgFeatureOn } from '@/lib/org-features-server'
import { dbOnceGate, dbRateGate, pruneUnusedClients, type OnceGate, type RateGate } from '@/lib/ai-connector/rate-limit'
import { clientIpFromRequest } from '@/lib/public-estimate-rate-limit'

export type EndpointDeps = {
  admin: SupabaseClient
  fence: () => Promise<CompanyFence>
  featureOn?: (orgId: string) => Promise<boolean>
  /** The company's "AI can make changes" switch. */
  writesOn?: (orgId: string) => Promise<boolean>
  /** The company's "Approve in the AI chat" switch. */
  chatOn?: (admin: SupabaseClient, orgId: string) => Promise<boolean>
  fetcher?: MetadataFetcher
  now?: number
  /** Counters (default: the database, so limits hold across instances). */
  rate?: RateGate
  once?: OnceGate
  /** Tells the person a new app was connected (tests pass their own; nothing real is sent). */
  connectedEmail?: typeof sendAiAppConnectedEmail
}

const rateOf = (d: EndpointDeps): RateGate => d.rate ?? dbRateGate(d.admin, d.now)
const onceOf = (d: EndpointDeps): OnceGate => d.once ?? dbOnceGate(d.admin, d.now ? () => d.now as number : undefined)
const tooMany = (r: { retryAfterSec: number }, error = 'slow_down') => oauthError(error, 'Too many requests', 429, { 'retry-after': String(r.retryAfterSec) })

const featureOn = (d: EndpointDeps, orgId: string) => (d.featureOn ?? ((o: string) => isOrgFeatureOn(o, AI_CONNECTOR_FEATURE)))(orgId)

const oauthError = (error: string, description: string, status = 400, extra: Record<string, string> = {}) =>
  Response.json({ error, error_description: description }, { status, headers: corsHeaders({ pragma: 'no-cache', ...extra }) })

async function readParams(request: Request): Promise<Record<string, string> | null> {
  const type = request.headers.get('content-type') ?? ''
  const text = await request.text()
  if (text.length > 8192) return null
  try {
    if (type.includes('application/json')) {
      const j = JSON.parse(text) as Record<string, unknown>
      return Object.fromEntries(Object.entries(j).filter(([, v]) => typeof v === 'string')) as Record<string, string>
    }
    return Object.fromEntries(new URLSearchParams(text))
  } catch {
    return null
  }
}

/** The company this address is for (null = the open/legacy single-company address). */
async function fenceOrg(d: EndpointDeps): Promise<{ orgId: string | null } | { error: 'lookup' | 'closed' }> {
  const f = await d.fence()
  if (f.kind === 'org') return { orgId: f.orgId }
  if (f.kind === 'open') return { orgId: null }
  return { error: f.reason === 'lookup_error' ? 'lookup' : 'closed' }
}

/** A person may hold a grant only while: active in the company, the company address allows them, the switch is on. */
async function principalUsable(d: EndpointDeps, orgId: string, userId: string): Promise<boolean> {
  const f = await d.fence()
  if (!fenceAllowsOrg(f, orgId)) return false
  const { data } = await d.admin.from('users').select('id, active').eq('id', userId).eq('org_id', orgId).maybeSingle()
  const u = data as { active?: boolean | null } | null
  if (!u || u.active === false) return false
  return featureOn(d, orgId)
}

/** Sign-in events in the audit log (never blocks the answer; the tool-call log is the one that fails closed). */
async function auditEvent(d: EndpointDeps, who: { orgId: string; userId: string | null; clientId: string | null } | null, tool: string, result: 'ok' | 'denied', detail: string) {
  if (!who) return
  await writeAudit(d.admin, { orgId: who.orgId, userId: who.userId, clientId: who.clientId, tool, result, detail }).catch(() => undefined)
}

const JWT_BEARER_ASSERTION = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'

/**
 * Which app a token request claims to be. We are a public-client server (metadata says token_endpoint_auth_methods_supported
 * ['none']), so a client assertion (private_key_jwt, RFC 7523) is NOT verified and grants nothing: the code is still bound to
 * the client_id + redirect_uri it was issued for and needs the PKCE verifier, and a refresh key is bound to its client_id.
 * An ignored assertion is therefore exactly as strong as 'none' + PKCE. We only read its iss/sub to find the client_id when
 * the app sent no client_id parameter, and refuse a request whose assertion names a different app than its client_id.
 */
export function tokenClientId(p: Record<string, string>): { ok: true; clientId: string | undefined } | { ok: false; description: string } {
  if (p.client_assertion === undefined && p.client_assertion_type === undefined) return { ok: true, clientId: p.client_id }
  if (p.client_assertion_type !== JWT_BEARER_ASSERTION || !p.client_assertion) return { ok: false, description: 'Unsupported client assertion' }
  const parts = p.client_assertion.split('.')
  let claims: Record<string, unknown> | null = null
  if (parts.length === 3) {
    try {
      const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown
      if (c && typeof c === 'object' && !Array.isArray(c)) claims = c as Record<string, unknown>
    } catch {
      claims = null
    }
  }
  const iss = claims && typeof claims.iss === 'string' ? claims.iss : null
  if (!iss || claims?.sub !== iss) return { ok: false, description: 'Client assertion must name the client in iss and sub' }
  if (p.client_id !== undefined && p.client_id !== iss) return { ok: false, description: 'Client assertion is for another client' }
  return { ok: true, clientId: iss }
}

export async function handleToken(request: Request, d: EndpointDeps): Promise<Response> {
  const rate = rateOf(d)
  // Loose backstop by address only (shared by every user of an AI app); the real limit is per app, below.
  const byIp = await rate(`oauth:token:ip:${clientIpFromRequest(request)}`, RATE_LIMITS.tokenPerIpPerMinute, 60)
  if (!byIp.ok) return tooMany(byIp)
  const p = await readParams(request)
  if (!p) return oauthError('invalid_request', 'Send a form-encoded body')
  // Redirect addresses the owners added matter at the token step too, so read the company's list for this address.
  const f = await fenceOrg(d)
  if ('error' in f) return oauthError('temporarily_unavailable', 'Try again shortly', f.error === 'lookup' ? 503 : 404)
  const claimed = tokenClientId(p)
  if (!claimed.ok) return oauthError('invalid_client', claimed.description, 401)
  const extra = await loadExtraRedirectUris(d.admin, f.orgId)
  // The per-app limit first; and only an app already on file is looked at: a sign-in stored it, so a caller-named address is never fetched here.
  const byClient = await rate(`oauth:token:client:${String(claimed.clientId ?? '').slice(0, 200)}`, RATE_LIMITS.clientTokenPerMinute, 60)
  if (!byClient.ok) return tooMany(byClient)
  const client = await loadClient(d.admin, claimed.clientId, extra, d.fetcher, { knownOnly: true })
  if (!client) return oauthError('invalid_client', 'Unknown client', 401)
  const resource = p.resource ? p.resource : null
  // The resource, when sent, must be THIS address's MCP endpoint.
  if (resource !== null && resource !== mcpResource(requestOrigin(request))) return oauthError('invalid_target', 'resource must be this MCP server address')

  let outcome: { ok: true; tokens: unknown; grant: { id: string; orgId: string; userId: string } } | ({ ok: false } & OAuthFailure)
  if (p.grant_type === 'authorization_code') {
    if (!p.code || !p.redirect_uri || !p.code_verifier) return oauthError('invalid_request', 'code, redirect_uri and code_verifier are required')
    outcome = await exchangeCode(d.admin, { code: p.code, clientId: client.client_id, redirectUri: p.redirect_uri, codeVerifier: p.code_verifier, resource }, d.now)
  } else if (p.grant_type === 'refresh_token') {
    if (!p.refresh_token) return oauthError('invalid_request', 'refresh_token is required')
    outcome = await refreshTokens(d.admin, { refreshToken: p.refresh_token, clientId: client.client_id, resource }, d.now)
  } else {
    return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token')
  }
  if (!outcome.ok) {
    await auditEvent(d, outcome.audit ?? null, `oauth.${p.grant_type === 'refresh_token' ? 'refresh' : 'token'}_refused`, 'denied', outcome.description)
    return oauthError(outcome.error, outcome.description)
  }
  // A key for another company's address, a person who was turned off, or a switch turned off: no tokens, grant revoked.
  if (!(await principalUsable(d, outcome.grant.orgId, outcome.grant.userId))) {
    await revokeGrant(d.admin, outcome.grant.orgId, outcome.grant.id, 'principal_unusable', d.now)
    await auditEvent(d, { orgId: outcome.grant.orgId, userId: outcome.grant.userId, clientId: client.client_id }, 'oauth.revoked', 'denied', 'principal_unusable')
    return oauthError('invalid_grant', 'This connection is no longer allowed')
  }
  await auditEvent(d, { orgId: outcome.grant.orgId, userId: outcome.grant.userId, clientId: client.client_id }, p.grant_type === 'refresh_token' ? 'oauth.refresh' : 'oauth.token_issued', 'ok', outcome.grant.id)
  if (p.grant_type === 'authorization_code') {
    const { orgId, userId } = outcome.grant
    const scopes = String((outcome.tokens as { scope?: string }).scope ?? '').split(' ')
    waitUntil((d.connectedEmail ?? sendAiAppConnectedEmail)(d.admin, { orgId, userId, clientId: client.client_id, scopes }).catch(() => false))
  }
  return Response.json(outcome.tokens, { headers: corsHeaders({ pragma: 'no-cache' }) })
}

export async function handleRegister(request: Request, d: EndpointDeps): Promise<Response> {
  const rate = rateOf(d)
  const ip = clientIpFromRequest(request)
  // Registration is anonymous, so it is capped per address per minute and per day, and for everyone per day.
  for (const [key, limit, secs] of [
    [`oauth:register:ip:${ip}`, RATE_LIMITS.registerPerIpPerMinute, 60],
    [`oauth:register:ip-day:${ip}`, RATE_LIMITS.registerPerIpPerDay, 86_400],
    ['oauth:register:global-day', RATE_LIMITS.registerGlobalPerDay, 86_400],
  ] as const) {
    const r = await rate(key, limit, secs)
    if (!r.ok) return tooMany(r, 'temporarily_unavailable')
  }
  const f = await fenceOrg(d)
  if ('error' in f) return oauthError('temporarily_unavailable', 'Try again shortly', f.error === 'lookup' ? 503 : 404)
  if (f.orgId && !(await featureOn(d, f.orgId))) return oauthError('access_denied', 'The AI connector is not turned on for this company', 403)
  const p = await readJson(request)
  const reg = validateRegistration(p, await loadExtraRedirectUris(d.admin, f.orgId))
  if (!reg.ok) return oauthError(reg.error, reg.description)
  const client = await registerClient(d.admin, reg.value)
  if (Math.random() < 0.05) void pruneUnusedClients(d.admin, UNUSED_CLIENT_DAYS)
  return Response.json(
    { client_id: client.client_id, client_name: client.client_name, redirect_uris: client.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor((d.now ?? Date.now()) / 1000) },
    { status: 201, headers: corsHeaders({ pragma: 'no-cache' }) }
  )
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.length > 8192) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** RFC 7009: always 200, whether or not the key was known; only the app the key was issued to can revoke it. */
export async function handleRevoke(request: Request, d: EndpointDeps): Promise<Response> {
  const p = await readParams(request)
  // Same client rule as the token endpoint: a client assertion (not verified) may name the app when client_id is absent.
  const claimed = p ? tokenClientId(p) : null
  if (p?.token && claimed?.ok && claimed.clientId) await revokeByToken(d.admin, p.token, claimed.clientId, d.now)
  return new Response(null, { status: 200, headers: corsHeaders() })
}

/* ---- consent (the person at the screen) ---------------------------------------------------------------------------- */

export const CONSENT_TTL_MS = 10 * 60 * 1000

/** What the consent page signs: exactly the request the person saw. */
export function makeConsentTicket(params: Record<string, string | null>, userId: string, now = Date.now()): string {
  // `nonce` makes the approval single-use: it is claimed when the person allows, so one approval mints one code.
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== null)) as Record<string, string>
  return signConsentTicket({ ...clean, nonce: randomToken('aon_', 16) }, userId, now + CONSENT_TTL_MS)
}

export async function handleConsent(
  request: Request,
  d: EndpointDeps,
  who: { userId: string; orgId: string }
): Promise<Response> {
  const body = (await readJson(request)) as { ticket?: unknown; decision?: unknown; allowWrites?: unknown; allowChat?: unknown } | null
  const params = verifyConsentTicket(body?.ticket, who.userId, d.now)
  if (!params) return Response.json({ error: 'This approval expired. Start again from your AI app.' }, { status: 400 })
  if (!(await principalUsable(d, who.orgId, who.userId))) return Response.json({ error: 'The AI connector is not turned on for you.' }, { status: 403 })

  const origin = requestOrigin(request)
  const check = await checkAuthorizeRequest(d.admin, params, { issuer: origin, resource: mcpResource(origin), orgId: who.orgId, fetcher: d.fetcher })
  if (!check.ok) return 'redirectTo' in check ? Response.json({ redirect: check.redirectTo }) : Response.json({ error: check.fatal }, { status: 400 })

  const audit = (tool: string) => writeAudit(d.admin, { orgId: who.orgId, userId: who.userId, clientId: check.client.client_id, tool, result: 'ok', detail: check.scopes.join(' ') })
  if (body?.decision !== 'allow') {
    await audit('oauth.deny').catch(() => undefined)
    return Response.json({ redirect: authorizeRedirect(check.params.redirect_uri, origin, { error: 'access_denied', error_description: 'The person declined', state: check.params.state }) })
  }
  const nonce = params.nonce
  if (!nonce || !(await onceOf(d)(`consent:${nonce}`, CONSENT_TTL_MS / 1000 + 60))) {
    return Response.json({ error: 'This approval was already used. Start again from your AI app.' }, { status: 400 })
  }
  // `crm:write` is granted only when the app asked for it, the company's switch is on right now, AND the person ticked it.
  const wantsWrites = check.scopes.includes(WRITE_SCOPE)
  const writesOk = wantsWrites && body?.allowWrites === true && (await (d.writesOn ?? ((o: string) => isOrgFeatureOn(o, AI_WRITES_FEATURE)))(who.orgId))
  // Approving in the chat is a second, separate yes: its own tick, only with changes allowed and the company's switch on right now.
  const chatOk = writesOk && body?.allowChat === true && (await (d.chatOn ?? loadChatApproveOn)(d.admin, who.orgId))
  const scopes = [...(writesOk ? check.scopes : check.scopes.filter((s) => s !== WRITE_SCOPE)), ...(chatOk ? chatConsentScopes() : [])]
  const code = await createAuthCode(d.admin, { clientId: check.client.client_id, orgId: who.orgId, userId: who.userId, redirectUri: check.params.redirect_uri, codeChallenge: check.params.code_challenge, resource: check.resource, scopes }, d.now)
  await writeAudit(d.admin, { orgId: who.orgId, userId: who.userId, clientId: check.client.client_id, tool: 'oauth.allow', result: 'ok', detail: scopes.join(' ') })
  return Response.json({ redirect: authorizeRedirect(check.params.redirect_uri, origin, { code, state: check.params.state }) })
}
