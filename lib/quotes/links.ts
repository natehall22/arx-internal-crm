/**
 * The customer's quote link (`/q/<token>`): a random 256-bit token, only its SHA-256 stored (`quote_links.token_hash`), so a
 * database read never yields a working link. Expiring, revocable, one live link per proposal (making a new one revokes the
 * older ones, so a forwarded old link stops working). Token hashing and shape checks are the payment link's own helpers
 * (lib/online-payments/links.ts) — one way to hash and validate a customer token.
 */
import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgAppUrl } from '@/lib/company-links'
import { fenceAllowsOrg } from '@/lib/company-host'
import { getRequestHostFence } from '@/lib/company-host-server'
import { hashLinkToken, isWellFormedLinkToken } from '@/lib/online-payments/links'
import { openSigningToken, sealSigningToken } from '@/lib/signing-tokens'
import { orgDb } from '@/lib/supabase/org-db'

export type QuoteLinkRow = {
  id: string
  org_id: string
  proposal_id: string
  expires_at: string
  revoked_at: string | null
  first_opened_at: string | null
}

export async function createQuoteLink(
  admin: SupabaseClient,
  orgId: string,
  proposalId: string,
  createdBy: string | null,
  days: number,
  now: Date = new Date(),
  opts: { keepToken?: boolean; expiresAt?: string } = {}
): Promise<{ id: string; url: string; expiresAt: string }> {
  const token = randomBytes(32).toString('base64url')
  // `expiresAt` (the door soft wash): the link ends with the sale's 24-hour hold instead of after `days`.
  const expiresAt = opts.expiresAt ?? new Date(now.getTime() + days * 86_400_000).toISOString()
  // keepToken (the door soft wash): the token is also kept SEALED (the portal link's column) so a retry of the same sale can hand the
  // rep the SAME link (`reopenQuoteLink`) instead of making a new one that would kill the link already open on the customer's screen.
  const sealed = opts.keepToken ? sealSigningToken(token) : null
  if (opts.keepToken && !sealed) throw new Error('Could not make the link: no secret to keep it')
  // The older links stop working first, so there is never a moment with two live ones.
  await orgDb(admin, orgId).from('quote_links').update({ revoked_at: now.toISOString() }).eq('proposal_id', proposalId).is('revoked_at', null)
  const { data, error } = await orgDb(admin, orgId)
    .from('quote_links')
    .insert({ proposal_id: proposalId, token_hash: hashLinkToken(token), created_by: createdBy, expires_at: expiresAt, ...(sealed ? { portal_token_enc: sealed } : {}) })
    .select('id')
    .single()
  if (error || !data) throw new Error(`Could not make the link: ${error?.message ?? 'unknown'}`)
  const base = await orgAppUrl(orgId)
  return { id: (data as { id: string }).id, url: `${base}/q/${token}`, expiresAt }
}

/**
 * The live kept link (made with `keepToken`) for this quote by this person, or null. Never makes, rotates or revokes anything.
 * A read error throws (the caller must not then make a second link blind).
 */
export async function reopenQuoteLink(admin: SupabaseClient, orgId: string, proposalId: string, createdBy: string, now: Date = new Date()): Promise<{ id: string; url: string; expiresAt: string } | null> {
  const { data, error } = await orgDb(admin, orgId)
    .from('quote_links')
    .select('id, portal_token_enc, expires_at')
    .eq('proposal_id', proposalId)
    .eq('created_by', createdBy)
    .is('revoked_at', null)
    .not('portal_token_enc', 'is', null)
    .gt('expires_at', now.toISOString())
    .or(NOT_PORTAL_LINK)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(`quote link: ${error.message}`)
  const row = ((data ?? []) as Array<{ id: string; portal_token_enc: string | null; expires_at: string }>)[0]
  const token = openSigningToken(row?.portal_token_enc)
  if (!row || !token) return null
  return { id: row.id, url: `${await orgAppUrl(orgId)}/q/${token}`, expiresAt: row.expires_at }
}

/** The live link for a token (not revoked, not expired), or null. */
export async function resolveQuoteLink(admin: SupabaseClient, token: unknown, now: Date = new Date()): Promise<QuoteLinkRow | null> {
  if (!isWellFormedLinkToken(token)) return null
  // org-scope-ok: lookup by a secret token's hash — the row it finds names its own company
  const { data } = await admin
    .from('quote_links')
    .select('id, org_id, proposal_id, expires_at, revoked_at, first_opened_at')
    .eq('token_hash', hashLinkToken(token))
    .maybeSingle()
  const row = data as QuoteLinkRow | null
  if (!row || row.revoked_at || Date.parse(row.expires_at) <= now.getTime()) return null
  return row
}

/** The live link for this request, or null: bad token, expired, revoked, or opened on another company's address. */
export async function resolvePublicQuoteLink(admin: SupabaseClient, token: unknown): Promise<QuoteLinkRow | null> {
  const link = await resolveQuoteLink(admin, token)
  if (!link) return null
  return fenceAllowsOrg(await getRequestHostFence(), link.org_id) ? link : null
}

export async function touchQuoteLink(admin: SupabaseClient, link: QuoteLinkRow, now: Date = new Date()): Promise<void> {
  const patch: Record<string, string> = { last_opened_at: now.toISOString() }
  if (!link.first_opened_at) patch.first_opened_at = now.toISOString()
  await orgDb(admin, link.org_id).from('quote_links').update(patch).eq('id', link.id)
}

export async function revokeQuoteLinks(admin: SupabaseClient, orgId: string, proposalId: string, now: Date = new Date()): Promise<void> {
  await orgDb(admin, orgId).from('quote_links').update({ revoked_at: now.toISOString() }).eq('proposal_id', proposalId).is('revoked_at', null)
}

/** Marks a link row made for the customer portal's "open quote" button (never the emailed link). */
export const PORTAL_LINK_MARK = 'portal'
/** Filter for staff-facing reads of the emailed link: portal rows are not "the link that was sent". */
export const NOT_PORTAL_LINK = `sent_to.is.null,sent_to.neq.${PORTAL_LINK_MARK}`

/**
 * The portal's link to one open quote: the live portal row's own token is reused (kept sealed in `portal_token_enc`), else ONE is
 * made. It never revokes the emailed link and never touches its "opened" history, and it ends when the emailed link does
 * (`expiresAt` = the quote's own expiry, passed in). Null when no token can be sealed (no secret configured) — the caller says
 * "please contact us" instead of minting a link nobody can reuse.
 */
export async function portalQuoteLink(
  admin: SupabaseClient,
  orgId: string,
  proposalId: string,
  expiresAt: string,
  now: Date = new Date()
): Promise<{ url: string } | null> {
  const db = orgDb(admin, orgId)
  const base = await orgAppUrl(orgId)
  const { data: rows } = await db
    .from('quote_links')
    .select('portal_token_enc, expires_at')
    .eq('proposal_id', proposalId)
    .eq('sent_to', PORTAL_LINK_MARK)
    .is('revoked_at', null)
    .gt('expires_at', now.toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
  const have = ((rows ?? []) as { portal_token_enc: string | null }[])[0]
  const reuse = openSigningToken(have?.portal_token_enc)
  if (reuse) return { url: `${base}/q/${reuse}` }
  const token = randomBytes(32).toString('base64url')
  const sealed = sealSigningToken(token)
  if (!sealed) return null
  const { error } = await db
    .from('quote_links')
    .insert({ proposal_id: proposalId, token_hash: hashLinkToken(token), created_by: null, expires_at: expiresAt, sent_to: PORTAL_LINK_MARK, portal_token_enc: sealed })
  if (error) throw new Error(`Could not make the link: ${error.message}`)
  return { url: `${base}/q/${token}` }
}
