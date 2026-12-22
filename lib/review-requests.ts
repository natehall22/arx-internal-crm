import crypto from 'crypto'

import type { DocumentBrand } from '@/lib/org-brand'

/**
 * Post-job Google review requests. Shared server-side helpers for composing the
 * message, minting/validating the tracked-link token, and gating on job status.
 *
 * NOTE: server-only (imports `crypto`). Do NOT import this from client components —
 * the review card receives the composed message/link/phone from the API instead.
 */

/**
 * The refusal when a company has no usable `google_review_url`. There is NO fallback link: a company's customers are only
 * ever sent to that company's own Google page.
 */
export const REVIEW_LINK_MISSING_MESSAGE = 'Add your Google review link in Settings first.'
export const REVIEW_LINK_MISSING_CODE = 'no_review_link'

/** `{company}` is the company's casual name from the org brand (only this default uses it). */
export const DEFAULT_REVIEW_MESSAGE_TEMPLATE =
  "Hi {first_name}, it's {rep_first_name} with {company}! It was a pleasure working with you, and thank you for choosing us. When you get a quick minute, would you mind sharing your experience on Google? It means the world to me and the team: {link}"

// Production job statuses where a review request is appropriate (job is done).
export const REVIEW_ELIGIBLE_STATUSES = ['complete', 'collected'] as const

export function isReviewEligibleStatus(status: string | null | undefined): boolean {
  return !!status && (REVIEW_ELIGIBLE_STATUSES as readonly string[]).includes(status)
}

// Hosts the /api/r/<token> redirect is willing to send a customer to. This keeps the
// tracked redirect from ever becoming an open redirect even if an admin fat-fingers
// `google_review_url` in settings.
const ALLOWED_REVIEW_HOSTS = [
  'g.page',
  'google.com',
  'goo.gl',
]

/**
 * Returns `raw` (the company's stored `google_review_url`) only if it is an https URL on an allowed Google host, otherwise
 * null: there is no review link. Never returns anything derived from request input.
 */
export function resolveReviewRedirectUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  const allowed = ALLOWED_REVIEW_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
  return allowed ? url.toString() : null
}

/** URL-safe, unguessable token for the tracked review link. */
export function generateReviewToken(): string {
  return crypto.randomBytes(18).toString('base64url')
}

function replaceAllSafe(input: string, find: string, replacement: string): string {
  return input.split(find).join(replacement)
}

function firstNameOf(full: string | null | undefined, fallback: string): string {
  if (!full || typeof full !== 'string') return fallback
  const token = full.trim().split(/\s+/)[0]
  return token || fallback
}

export function composeReviewMessage(opts: {
  template?: string | null
  customerName?: string | null
  repName?: string | null
  link: string
  /** The sending company (org brand): casual name in the default text, short name in "the … team". */
  company: Pick<DocumentBrand, 'casualName' | 'shortName'>
}): string {
  const template = opts.template && opts.template.trim() ? opts.template : DEFAULT_REVIEW_MESSAGE_TEMPLATE
  const customerFirst = firstNameOf(opts.customerName, 'there')
  const team = `the ${opts.company.shortName} team`
  const repFirst = opts.repName ? firstNameOf(opts.repName, team) : team
  // {company} first, so a name that happens to contain a placeholder is never expanded.
  let out = replaceAllSafe(template, '{company}', opts.company.casualName)
  out = replaceAllSafe(out, '{first_name}', customerFirst)
  out = replaceAllSafe(out, '{rep_first_name}', repFirst)
  out = replaceAllSafe(out, '{link}', opts.link)
  return out
}

/**
 * Absolute tracked link the customer taps, e.g. https://app.example.com/api/r/<token>.
 * Lives under /api so it stays public (auth middleware excludes /api) and does NOT
 * collide with /r/<token>, which is the public inspection-report share page.
 */
export function buildTrackedReviewLink(baseUrl: string, token: string): string {
  const base = (baseUrl || '').replace(/\/+$/, '')
  return `${base}/api/r/${token}`
}
