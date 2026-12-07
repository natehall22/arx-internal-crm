/**
 * A company's brand kit: the wording and artwork its documents carry that are the company's own (contract terms, the proposal's
 * warranty / Ways to Pay / insurance copy, the appointment card's words, the certificate's signer, the printed-document and report logos, the /whats-new
 * screenshots). Stored per company on `orgs.brand_kit` (jsonb, migration 202612070060), server-only like `original_brand` (a
 * guard trigger lets only the service role / a migration session write it). Every company is treated alike: what a company may
 * print is what its own kit holds. Nothing in the kit is ever another company's.
 *
 * ONE reader: `resolveBrandKit` (pure) / `loadBrandKit` (server). Logo paths are honoured only when they are the company's own
 * `org/<orgId>/logo-document.<ext>` / `logo-report.<ext>` object (a foreign path reads as none).
 *
 * DEPLOY ORDER fallback (delete with lib/brand-kit-original.ts once the seed is applied and verified): while the column is missing
 * or the original company (`orgs.original_brand`) has no kit stored yet, it gets its bundled kit (exactly today's output) and a
 * loud console.error. Every other company with no kit gets an empty kit (no built-in contracts, no copy, its uploaded logo).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import type { TermsSection } from '@/lib/contracts/terms'
import {
  ORIGINAL_CERTIFICATE_SIGNER,
  ORIGINAL_CONTRACT_TERMS,
  ORIGINAL_DOCUMENT_LOGO_FILE,
  ORIGINAL_PRINT_CARD,
  ORIGINAL_PROPOSAL_COPY,
  ORIGINAL_REPORT_LOGO_FILE,
  type ContractTermsSet,
  type PrintCardCopy,
  type ProposalCopy,
  type WaysToPayOption,
} from '@/lib/brand-kit-original'

export type { ContractTermsSet, PrintCardCopy, ProposalCopy } from '@/lib/brand-kit-original'

/** Where a kit logo comes from: the company's own storage object, or (deploy-order fallback only) a bundled file under /public. */
export type KitLogo = { storagePath: string } | { bundledFile: string }

export interface BrandKit {
  /** The built-in installation / contingency / repair terms. null = the company has none (no built-in contracts). */
  contractTerms: ContractTermsSet | null
  /** Proposal PDF promise copy. null = none (the PDF has no warranties block, no Ways to Pay page, no insurance line). */
  proposalCopy: ProposalCopy | null
  /** Appointment card words. null = the profile's words. */
  printCard: PrintCardCopy | null
  /** Name printed on the completion certificate's signature line. null = the line is left blank to sign by hand. */
  certificateSigner: string | null
  /** Logo on printed documents (completion certificate, appointment cards). null = the company's uploaded logo. */
  documentLogo: KitLogo | null
  /** Logo on the inspection report (dark cover). null = the company's uploaded logo (its dark variant when it has one). */
  reportLogo: KitLogo | null
  /** The /whats-new screenshots were taken in this company's account. */
  whatsNewShots: boolean
}

export const EMPTY_BRAND_KIT: Readonly<BrandKit> = Object.freeze({
  contractTerms: null,
  proposalCopy: null,
  printCard: null,
  certificateSigner: null,
  documentLogo: null,
  reportLogo: null,
  whatsNewShots: false,
})

/** The original company's bundled kit — the deploy-order fallback only (see the file comment). */
export function legacyOriginalBrandKit(): BrandKit {
  return {
    contractTerms: ORIGINAL_CONTRACT_TERMS,
    proposalCopy: ORIGINAL_PROPOSAL_COPY,
    printCard: ORIGINAL_PRINT_CARD,
    certificateSigner: ORIGINAL_CERTIFICATE_SIGNER,
    documentLogo: { bundledFile: ORIGINAL_DOCUMENT_LOGO_FILE },
    reportLogo: { bundledFile: ORIGINAL_REPORT_LOGO_FILE },
    whatsNewShots: true,
  }
}

const MAX_TEXT = 4000
const MAX_ITEMS = 60

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}
function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() && v.length <= MAX_TEXT ? v : null
}
/** Every entry a non-blank string, at least one, at most MAX_ITEMS; anything else = null (the whole list is refused). */
function texts(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_ITEMS) return null
  const out = v.map(text)
  return out.every((s): s is string => s !== null) ? out : null
}

function parseContractTerms(v: unknown): ContractTermsSet | null {
  const o = obj(v)
  if (!o || !Array.isArray(o.installation) || o.installation.length === 0 || o.installation.length > MAX_ITEMS) return null
  const installation: TermsSection[] = []
  for (const raw of o.installation) {
    const s = obj(raw)
    const title = text(s?.title)
    const content = texts(s?.content)
    if (!title || !content) return null
    installation.push({ title, content })
  }
  const contingency = texts(o.contingency)
  const repair = texts(o.repair)
  // All three or nothing: a half-set kit must not print one agreement with another company's (or no) terms.
  return contingency && repair ? { installation, contingency, repair } : null
}

function parseProposalCopy(v: unknown): ProposalCopy | null {
  const o = obj(v)
  if (!o) return null
  const warranties = o.warranties === undefined ? [] : texts(o.warranties) ?? []
  let waysToPay: ProposalCopy['waysToPay'] = null
  const w = obj(o.waysToPay)
  if (w && Array.isArray(w.options) && w.options.length > 0 && w.options.length <= 8) {
    const options: WaysToPayOption[] = []
    for (const raw of w.options) {
      const p = obj(raw)
      const id = text(p?.id)
      const headline = text(p?.headline)
      const body = text(p?.body)
      if (!id || !headline || !body) {
        options.length = 0
        break
      }
      options.push({ id, headline, body })
    }
    const [title, subtitle, closing, closingSubtext, disclaimer] = [w.title, w.subtitle, w.closing, w.closingSubtext, w.disclaimer].map(text)
    if (options.length && title && subtitle && closing && closingSubtext && disclaimer) waysToPay = { title, subtitle, options, closing, closingSubtext, disclaimer }
  }
  const insuranceNote = text(o.insuranceNote) ?? ''
  return warranties.length || waysToPay || insuranceNote ? { warranties, waysToPay, insuranceNote } : null
}

function parsePrintCard(v: unknown): PrintCardCopy | null {
  const o = obj(v)
  if (!o) return null
  const out: PrintCardCopy = {}
  const tagline = text(o.cardTagline)
  const role = text(o.cardRole)
  if (tagline) out.cardTagline = tagline
  if (role) out.cardRole = role
  const m = obj(o.sampleMarketer)
  const name = text(m?.name)
  const phone = text(m?.phone)
  if (name && phone) out.sampleMarketer = { name, phone }
  return Object.keys(out).length ? out : null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The company's own `org/<orgId>/<name>.<ext>` object only (query string ignored); anything else = null. */
function ownKitLogo(orgId: string, v: unknown, name: 'logo-document' | 'logo-report'): KitLogo | null {
  if (typeof v !== 'string' || !UUID_RE.test(orgId)) return null
  const path = v.split('?')[0].replace(/^\/+/, '')
  const parts = path.split('/')
  if (parts.length !== 3 || parts[0] !== 'org' || parts[1].toLowerCase() !== orgId.toLowerCase()) return null
  return new RegExp(`^${name}\\.[A-Za-z0-9]+$`).test(parts[2]) ? { storagePath: path } : null
}

/** Pure: a stored `orgs.brand_kit` value → a validated kit (anything malformed reads as not set). */
export function parseBrandKit(stored: unknown, orgId: string): BrandKit {
  const o = obj(stored)
  if (!o) return { ...EMPTY_BRAND_KIT }
  return {
    contractTerms: parseContractTerms(o.contractTerms),
    proposalCopy: parseProposalCopy(o.proposalCopy),
    printCard: parsePrintCard(o.printCard),
    certificateSigner: text(o.certificateSigner) && String(o.certificateSigner).length <= 120 ? String(o.certificateSigner) : null,
    documentLogo: ownKitLogo(orgId, o.documentLogo, 'logo-document'),
    reportLogo: ownKitLogo(orgId, o.reportLogo, 'logo-report'),
    whatsNewShots: o.whatsNewShots === true,
  }
}

/** A document that would be stored or sent cannot be made right: the brand kit is unreadable or its logo failed to load. → 503. */
export class BrandKitUnavailableError extends Error {
  readonly status = 503
  constructor(message = "Could not load your company's document settings. Try again in a moment.") {
    super(message)
    this.name = 'BrandKitUnavailableError'
  }
}

export interface BrandKitRow {
  brand_kit?: unknown
  original_brand?: boolean | null
}

export interface BrandKitResult {
  kit: BrandKit
  /** false: the org row could not be read (the empty kit was used). */
  ok: boolean
  /** true: the deploy-order fallback is in effect (original company, no kit stored yet). */
  legacy: boolean
}

/**
 * A kit counts as stored when `brand_kit` is an object carrying a numeric `version` (the only writers — the seed and later a
 * platform screen — always set it). The light reader below detects it by that one key, so both readers agree.
 */
function storedKit(v: unknown): Record<string, unknown> | null {
  const o = obj(v)
  return o && typeof o.version === 'number' ? o : null
}

/** Pure: the kit for an org row (null row → empty). The only place `original_brand` still matters for documents (deploy order). */
export function resolveBrandKit(row: BrandKitRow | null | undefined, orgId: string): { kit: BrandKit; legacy: boolean } {
  const stored = storedKit(row?.brand_kit)
  if (stored) return { kit: parseBrandKit(stored, orgId), legacy: false }
  if (row?.original_brand === true) return { kit: legacyOriginalBrandKit(), legacy: true }
  return { kit: { ...EMPTY_BRAND_KIT }, legacy: false }
}

function isMissingBrandKitColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && error.code === '42703' && /brand_kit/.test(error.message ?? '')
}

/** `select` + `original_brand`; before the migration (no brand_kit column) only `original_brand`. null = no such org. */
async function readKitRow(client: SupabaseClient, orgId: string, kitSelect: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await client.from('orgs').select(`${kitSelect}, original_brand`).eq('id', orgId).maybeSingle()
  if (!error) return (data as Record<string, unknown> | null) ?? null
  if (!isMissingBrandKitColumn(error)) throw error
  const fallback = await client.from('orgs').select('original_brand').eq('id', orgId).maybeSingle()
  if (fallback.error) throw fallback.error
  return (fallback.data as Record<string, unknown> | null) ?? null
}

let legacyLogged = false
/** The deploy-order fallback is said once per process (it is read on nearly every page until the seed is applied). */
function logLegacyOnce() {
  if (legacyLogged) return
  legacyLogged = true
  console.error(
    'loadBrandKit: the original company has no orgs.brand_kit yet — apply migration 202612070060 and the seed supabase/data-fixes/2026-12-07_brand_kit_original_company.sql. Using its bundled kit.'
  )
}
/** Tests only. */
export function resetBrandKitLogForTests() {
  legacyLogged = false
}

/** Read with one retry; null = unreadable (logged). `undefined` = no such org. */
async function readWithRetry(client: SupabaseClient, orgId: string, kitSelect: string, who: string): Promise<Record<string, unknown> | null | undefined> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await readKitRow(client, orgId, kitSelect)) ?? undefined
    } catch (e) {
      lastError = e
    }
  }
  console.error(`${who}: org row not readable after retry`, orgId, lastError)
  return null
}

/**
 * Load an org's whole brand kit. Never throws: a failed read is retried once, then the empty kit with `ok: false`. Anything that
 * STORES or SENDS a document refuses on `ok: false` (a failed read must never print a document without the company's own words);
 * only screens may degrade.
 */
export async function loadBrandKit(client: SupabaseClient, orgId: string | null | undefined): Promise<BrandKitResult> {
  if (!orgId) return { kit: { ...EMPTY_BRAND_KIT }, ok: false, legacy: false }
  const row = await readWithRetry(client, orgId, 'brand_kit', 'loadBrandKit')
  if (!row) return { kit: { ...EMPTY_BRAND_KIT }, ok: false, legacy: false }
  const r = resolveBrandKit(row as BrandKitRow, orgId)
  if (r.legacy) logLegacyOnce()
  return { ...r, ok: true }
}

export interface BrandKitSummary {
  ok: boolean
  legacy: boolean
  /**
   * The kit holds valid contract terms — the SAME parser as loadBrandKit (all three agreements, every entry valid), so the two
   * readers always agree. Read only when asked (`withContractTerms`); otherwise false.
   */
  hasContractTerms: boolean
  documentLogo: KitLogo | null
  reportLogo: KitLogo | null
}

/**
 * The light read for per-page callers: the kit version and the logo paths, plus — only with `withContractTerms`
 * (effective-permissions, once per page load) — `brand_kit->contractTerms` alone, run through the full parser. The logo route
 * never reads the terms. Same stored-kit rule and fallback as `loadBrandKit`.
 */
export async function loadBrandKitSummary(
  client: SupabaseClient,
  orgId: string | null | undefined,
  opts: { withContractTerms?: boolean } = {}
): Promise<BrandKitSummary> {
  const none: BrandKitSummary = { ok: false, legacy: false, hasContractTerms: false, documentLogo: null, reportLogo: null }
  if (!orgId) return none
  const row = await readWithRetry(
    client,
    orgId,
    `kit_version:brand_kit->version, kit_document_logo:brand_kit->documentLogo, kit_report_logo:brand_kit->reportLogo${opts.withContractTerms ? ', kit_contract_terms:brand_kit->contractTerms' : ''}`,
    'loadBrandKitSummary'
  )
  if (row === null) return none // unreadable
  if (row === undefined) return { ...none, ok: true } // no such company: nothing (the logo route then answers 404)
  if (typeof row.kit_version === 'number') {
    const parsed = parseBrandKit({ contractTerms: row.kit_contract_terms, documentLogo: row.kit_document_logo, reportLogo: row.kit_report_logo }, orgId)
    return {
      ok: true,
      legacy: false,
      hasContractTerms: opts.withContractTerms === true && parsed.contractTerms !== null,
      documentLogo: parsed.documentLogo,
      reportLogo: parsed.reportLogo,
    }
  }
  if (row.original_brand === true) {
    logLegacyOnce()
    const legacy = legacyOriginalBrandKit()
    return { ok: true, legacy: true, hasContractTerms: opts.withContractTerms === true, documentLogo: legacy.documentLogo, reportLogo: legacy.reportLogo }
  }
  return { ...none, ok: true }
}
