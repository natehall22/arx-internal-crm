/**
 * AI apps (OAuth clients). Two ways in, both ending as a row in `ai_oauth_clients`:
 *  - Dynamic Client Registration (RFC 7591) — what Claude uses;
 *  - Client ID Metadata Documents — the client_id is an https address we fetch (guarded against server-side request forgery).
 * Where an app may send the person back (redirect URI) is a short allow-list: the verified Claude / ChatGPT callbacks plus
 * addresses the company owner adds. An app that names any other address is refused at registration and again at sign-in.
 */
import { lookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'

import type { SupabaseClient } from '@supabase/supabase-js'

import { BUILTIN_REDIRECT_URIS, CHATGPT_CALLBACK_ID, CLIENT_PREFIX, REDIRECT_APP_LABELS } from '@/lib/ai-connector/config'
import { randomToken } from '@/lib/ai-connector/crypto'

export type AiClient = { client_id: string; client_name: string | null; redirect_uris: string[]; kind: 'dcr' | 'cimd'; metadata_url: string | null }

/** Parses a redirect address the way it must be stored: https, no fragment, no credentials. Null = unusable. */
export function normalizeRedirectUri(raw: unknown, allowLoopbackHttp = false): string | null {
  if (typeof raw !== 'string' || raw.length > 512) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.hash || u.username || u.password) return null
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (u.protocol === 'https:') return u.href === raw ? raw : u.href
  if (u.protocol === 'http:' && loopback && allowLoopbackHttp) return u.href
  return null
}

/** Exact match only — no prefixes, no wildcards, no case games. */
export function isAllowedRedirectUri(uri: string, extra: readonly string[] = []): boolean {
  return BUILTIN_REDIRECT_URIS.includes(uri) || CHATGPT_CALLBACK_ID.test(uri) || extra.includes(uri)
}

export function appLabelForRedirect(uris: readonly string[]): string | null {
  for (const r of REDIRECT_APP_LABELS) if (uris.every((u) => r.test(u))) return r.label
  return null
}

/** What an owner may add: validated, https (or localhost for a developer's own machine), at most 10. */
export function parseExtraRedirectUris(raw: unknown): { uris: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'Send a list of addresses' }
  if (raw.length > 10) return { error: 'At most 10 addresses' }
  const out: string[] = []
  for (const r of raw) {
    const n = normalizeRedirectUri(typeof r === 'string' ? r.trim() : r, true)
    if (!n) return { error: `Not a usable address: ${String(r).slice(0, 80)}` }
    if (!out.includes(n)) out.push(n)
  }
  return { uris: out }
}

export async function loadExtraRedirectUris(admin: SupabaseClient, orgId: string | null | undefined): Promise<string[]> {
  if (!orgId) return []
  const { data } = await admin.from('orgs').select('uris:settings->aiConnector->redirectUris').eq('id', orgId).maybeSingle()
  const raw = (data as { uris?: unknown } | null)?.uris
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is string => typeof x === 'string' && normalizeRedirectUri(x, true) !== null)
}

type Registration = { client_name: string | null; redirect_uris: string[] }

/** RFC 7591 request body → what we store, or the RFC error to answer. */
export function validateRegistration(body: unknown, extra: readonly string[]): { ok: true; value: Registration } | { ok: false; error: 'invalid_redirect_uri' | 'invalid_client_metadata'; description: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  if (!b) return { ok: false, error: 'invalid_client_metadata', description: 'Send a JSON object' }
  const uris = b.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5) return { ok: false, error: 'invalid_redirect_uri', description: 'redirect_uris must list 1 to 5 addresses' }
  const clean: string[] = []
  for (const u of uris) {
    const n = normalizeRedirectUri(u, true)
    if (!n || !isAllowedRedirectUri(n, extra)) return { ok: false, error: 'invalid_redirect_uri', description: 'That redirect address is not allowed for this company' }
    if (!clean.includes(n)) clean.push(n)
  }
  const grants = b.grant_types
  // An app may list grants we don't offer (Claude's metadata document also lists jwt-bearer). That's fine: the token
  // endpoint only ever honours authorization_code / refresh_token. What we need is that it can use authorization_code.
  if (grants !== undefined && (!Array.isArray(grants) || !grants.every((g) => typeof g === 'string') || !grants.includes('authorization_code'))) {
    return { ok: false, error: 'invalid_client_metadata', description: 'The app must support the authorization_code grant' }
  }
  const types = b.response_types
  if (types !== undefined && (!Array.isArray(types) || !types.every((t) => t === 'code'))) {
    return { ok: false, error: 'invalid_client_metadata', description: 'Only response_type code is supported' }
  }
  const name = typeof b.client_name === 'string' ? b.client_name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80) : ''
  return { ok: true, value: { client_name: name || null, redirect_uris: clean } }
}

export async function registerClient(admin: SupabaseClient, reg: Registration): Promise<AiClient> {
  const client: AiClient = { client_id: randomToken(CLIENT_PREFIX, 16), client_name: reg.client_name, redirect_uris: reg.redirect_uris, kind: 'dcr', metadata_url: null }
  const { error } = await admin.from('ai_oauth_clients').insert(client)
  if (error) throw new Error(`register client: ${error.message}`)
  return client
}

/* ---- Client ID Metadata Documents ------------------------------------------------------------------------------- */

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^192\.0\.0\./, /^192\.0\.2\./, /^198\.1[89]\./, /^198\.51\.100\./, /^203\.0\.113\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^2(2[4-9]|[3-5]\d)\./]
export function isPublicIp(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) return !PRIVATE_V4.some((r) => r.test(ip))
  if (v === 6) {
    const l = ip.toLowerCase()
    if (l === '::' || l === '::1' || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb') || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('ff')) return false
    // Addresses that wrap an IPv4 address (mapped, NAT64, 6to4, Teredo, deprecated compatible) are judged by what they wrap — or refused.
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPublicIp(mapped[1])
    if (l.startsWith('::ffff:') || l.startsWith('64:ff9b:') || l.startsWith('2002:') || l.startsWith('2001:0:') || l.startsWith('2001::') || l.startsWith('::')) return false
    return true
  }
  return false
}

/**
 * What a fetch gives back: the answer; `{ refused }` when WE refused to fetch or keep it (unusable or private address,
 * a 200 over 5 KB): a bad document, never a fallback; or null when it could not be reached (network, timeout).
 */
export type MetadataFetchResult = { status: number; body: string } | { refused: string } | null
export type MetadataFetcher = (url: string, resolver?: Resolver) => Promise<MetadataFetchResult>

export type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>
const systemResolver: Resolver = (h) => lookup(h, { all: true })

/** Resolve ONCE and return the single address we will connect to — or null if the name is unusable or any answer is private. */
export async function resolvePublicAddress(hostname: string, resolver: Resolver = systemResolver): Promise<{ address: string; family: 4 | 6 } | null> {
  if (isIP(hostname) || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal') || !hostname.includes('.')) return null
  const addrs = await resolver(hostname).catch(() => [])
  if (addrs.length === 0 || !addrs.every((a) => isPublicIp(a.address))) return null
  const first = addrs[0]
  return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4 }
}

/** A `lookup` for the socket that ignores DNS and returns the address we already validated (stops DNS-rebinding between check and connect). */
export function pinnedLookup(pin: { address: string; family: 4 | 6 }) {
  return (_host: string, opts: { all?: boolean } | undefined, cb: (err: Error | null, address: unknown, family?: number) => void) => {
    if (opts && opts.all) cb(null, [{ address: pin.address, family: pin.family }])
    else cb(null, pin.address, pin.family)
  }
}

const FETCH_LIMIT_BYTES = 5120
const FETCH_TIMEOUT_MS = 5000

/**
 * The real fetcher: https only, port 443, the name is resolved once, every answer must be public, and the connection is
 * pinned to that checked address (the certificate is still checked against the name). No redirects are followed
 * (a redirect is a failure), 5 s total, 5 KB.
 */
export const guardedFetchMetadata: MetadataFetcher = async (url, resolver: Resolver = systemResolver) => {
  const u = new URL(url)
  const why = (reason: string, extra: Record<string, unknown> = {}): null => {
    console.warn('[ai-connector] client metadata fetch failed', { host: u.hostname, reason, ...extra })
    return null
  }
  if (u.protocol !== 'https:' || (u.port && u.port !== '443') || u.username || u.password) return { refused: 'bad_address' }
  const pin = await resolvePublicAddress(u.hostname, resolver)
  if (!pin) return { refused: 'dns_refused' }
  return new Promise((resolve) => {
    let settled = false
    const done = (v: MetadataFetchResult, reason?: string, extra?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      if (!v && reason) why(reason, extra)
      resolve(v)
    }
    const req = httpsRequest(
      { protocol: 'https:', hostname: u.hostname, port: 443, path: `${u.pathname}${u.search}`, method: 'GET', headers: { accept: 'application/json', 'user-agent': 'crm-ai-connector' }, lookup: pinnedLookup(pin) as never, timeout: FETCH_TIMEOUT_MS },
      (res) => {
        const status = res.statusCode ?? 0
        // Redirects are never followed: a 3xx could point at a private address.
        if (status >= 300 && status < 400) {
          res.destroy()
          return done(null, 'redirect', { status })
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > FETCH_LIMIT_BYTES) {
            res.destroy()
            // A refusal page (e.g. a bot-protection 403) is often bigger than 5 KB: keep its status so the log shows it.
            return status === 200 ? done({ refused: 'too_large' }) : done({ status, body: '' })
          }
          chunks.push(c)
        })
        res.on('end', () => done({ status, body: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', (e: NodeJS.ErrnoException) => done(null, 'read_error', { status, code: e.code ?? null }))
      }
    )
    req.on('timeout', () => {
      req.destroy()
      done(null, 'timeout')
    })
    req.on('error', (e: NodeJS.ErrnoException) => done(null, 'connect_error', { code: e.code ?? null }))
    setTimeout(() => {
      req.destroy()
      done(null, 'timeout')
    }, FETCH_TIMEOUT_MS + 1000).unref?.()
    req.end()
  })
}

export function isMetadataClientId(clientId: string): boolean {
  if (!clientId.startsWith('https://') || clientId.length > 512) return false
  try {
    const u = new URL(clientId)
    return u.pathname.length > 1 && !u.hash && !u.username && !u.password
  } catch {
    return false
  }
}

/**
 * We are a public-client server (PKCE, no client secrets, token_endpoint_auth_methods_supported ['none']). A document is
 * usable when the app CAN be a public client: its preferred method is 'none', OR its supported list includes 'none'.
 * ChatGPT's document (2026-12) prefers private_key_jwt but lists ["none","private_key_jwt"]; a document that names
 * only secret / key methods is refused.
 */
export function supportsPublicClient(doc: Record<string, unknown>): boolean {
  const method = doc.token_endpoint_auth_method
  const supported = doc.token_endpoint_auth_methods_supported
  if (method === 'none') return true
  if (Array.isArray(supported)) return supported.includes('none')
  return method === undefined
}

/** Statuses that say "could not get the document right now" (outage, bot block, rate limit), not "the document is bad". */
const isUnreachableStatus = (status: number) => status >= 500 || status === 403 || status === 408 || status === 429

type MetadataResult = { ok: true; client: AiClient } | { ok: false; unreachable: boolean }

/** Fetch + validate, telling apart "could not fetch" (unreachable) from "fetched and refused". */
async function checkClientMetadata(clientId: string, extra: readonly string[], fetcher: MetadataFetcher): Promise<MetadataResult> {
  // One line per refusal (address, status, reason; never the body) so a live "This app is not registered" can be traced.
  const refuse = (reason: string, status?: number, unreachable = false): MetadataResult => {
    console.warn('[ai-connector] client metadata document refused', { clientId, status: status ?? null, reason })
    return { ok: false, unreachable }
  }
  const res = await fetcher(clientId)
  if (!res) return refuse('no_response', undefined, true)
  if ('refused' in res) return refuse(res.refused)
  if (res.status !== 200) return refuse('http_status', res.status, isUnreachableStatus(res.status))
  let doc: Record<string, unknown>
  try {
    doc = JSON.parse(res.body) as Record<string, unknown>
  } catch {
    return refuse('not_json', res.status)
  }
  if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return refuse('client_id_mismatch', res.status)
  if (!supportsPublicClient(doc)) return refuse('no_public_client_auth', res.status)
  const reg = validateRegistration({ redirect_uris: doc.redirect_uris, client_name: doc.client_name, grant_types: doc.grant_types, response_types: doc.response_types }, extra)
  if (!reg.ok) return refuse(reg.error, res.status)
  return { ok: true, client: { client_id: clientId, client_name: reg.value.client_name, redirect_uris: reg.value.redirect_uris, kind: 'cimd', metadata_url: clientId } }
}

/** Fetch + validate a metadata document. The document's own client_id must equal the address it was fetched from. */
export async function fetchClientMetadata(clientId: string, extra: readonly string[], fetcher: MetadataFetcher = guardedFetchMetadata): Promise<AiClient | null> {
  if (!isMetadataClientId(clientId)) return null
  const r = await checkClientMetadata(clientId, extra, fetcher)
  return r.ok ? r.client : null
}

/** How long a stored, once-validated metadata-document app keeps working while its document cannot be fetched. */
export const CIMD_STALE_FALLBACK_MS = 30 * 24 * 3_600_000

/** The client for a sign-in / token request. A metadata-document client is refreshed when we last saw it over an hour ago. */
export async function loadClient(admin: SupabaseClient, clientId: unknown, extra: readonly string[], fetcher?: MetadataFetcher, opts: { knownOnly?: boolean } = {}): Promise<AiClient | null> {
  if (typeof clientId !== 'string' || !clientId || clientId.length > 512) return null
  const { data } = await admin.from('ai_oauth_clients').select('client_id, client_name, redirect_uris, kind, metadata_url, last_seen_at').eq('client_id', clientId).maybeSingle()
  const row = data as (AiClient & { last_seen_at: string }) | null
  if (row && (row.kind === 'dcr' || Date.now() - new Date(row.last_seen_at).getTime() < 3_600_000)) return row
  // `knownOnly`: never fetch an address nobody has signed in with (the token step; the sign-in page is where an app is first read).
  if (!row && opts.knownOnly) return null
  if (!isMetadataClientId(clientId)) return null
  const checked = await checkClientMetadata(clientId, extra, fetcher ?? guardedFetchMetadata)
  if (!checked.ok) {
    // The document could not be FETCHED (outage, timeout, bot block): keep the stored row we validated within the last
    // 30 days. last_seen_at is not bumped, so the 30 days count from the last good fetch. A document that was fetched
    // and REFUSED never falls back. Redirect URIs are still re-checked against the allow-list at sign-in.
    const age = row && row.kind === 'cimd' ? Date.now() - new Date(row.last_seen_at).getTime() : Infinity
    if (checked.unreachable && row && age < CIMD_STALE_FALLBACK_MS) {
      console.warn('[ai-connector] client metadata unreachable, using stored app', { clientId, lastValidatedAt: row.last_seen_at })
      return row
    }
    return null
  }
  const fresh = checked.client
  const { error } = await admin.from('ai_oauth_clients').upsert({ ...fresh, last_seen_at: new Date().toISOString() }, { onConflict: 'client_id' })
  if (error) throw new Error(`save client: ${error.message}`)
  return fresh
}
