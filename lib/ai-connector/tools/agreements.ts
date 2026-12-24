import { wrapUntrusted } from '@/lib/ai-connector/untrusted'
import type { ToolContext } from '@/lib/ai-connector/tools/types'
import type { ContractUploadRow, SignedAgreementRow } from '@/lib/contracts/signed-agreements'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { filesObjectHref } from '@/lib/files/files-object'
import { resolveSignedDocBarred } from '@/lib/sales-doc-access'
import { ymdInZone } from '@/lib/service-plans'

/** Tool description sentence: an empty or missing list is NOT proof the customer has no agreement. */
export const AGREEMENTS_NOTE =
  'Signed agreements are listed when you have access to them; when none are listed, the person may not have access, so never conclude the customer has no agreement. approved_quotes lists quotes the customer approved online: each is a sale with its own PDF, but not a signed agreement.'

/**
 * May this person see signed agreements? The same gate the CRM applies before opening a signed contract PDF or a contract
 * upload (`GET /api/files/object` → `resolveSignedDocBarred`): field roles and people barred from sales docs get nothing.
 * Fails closed.
 */
export async function mayListAgreements(ctx: ToolContext): Promise<boolean> {
  return !(await resolveSignedDocBarred(ctx.admin, ctx.profile))
}

/** Only a plain word (installation / repair / contingency …); anything else is not echoed. */
function agreementType(v: unknown): string | null {
  return typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : null
}

/**
 * The staff link to a stored PDF: the CRM's own read route (`/api/files/object`, which re-checks the signed-in person and
 * hands out a 10-minute link), absolute on the company's address. Never a storage URL, a long-lived signed URL or a
 * signing token; a value that is not a `files` object gives no link.
 */
function staffPdfLink(ctx: ToolContext, ...stored: Array<string | null | undefined>): string | null {
  for (const s of stored) {
    const href = filesObjectHref(s)
    if (href) return ctx.origin ? `${ctx.origin}${href}` : href
  }
  return null
}

/**
 * What the AI is given. Customer- or staff-typed text (names, emails, rep name, file name) is fenced. Dates are the
 * company's calendar day. `project_cost` only when `withMoney` (the tool's own job-money rule).
 */
export async function agreementsForAi(
  ctx: ToolContext,
  agreements: SignedAgreementRow[],
  uploads: ContractUploadRow[],
  opts: { withMoney: boolean }
) {
  const tz = await loadOrgTimeZone(ctx.admin, ctx.orgId)
  const day = (iso: string | null | undefined) => {
    if (!iso) return null
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? null : ymdInZone(d, tz)
  }
  const done = agreements.filter((a) => a.status === 'completed')
  const shape = (a: SignedAgreementRow) => ({
    id: a.id,
    deal_id: a.opportunity_id ?? null,
    agreement_type: agreementType(a.agreement_type),
    status: 'completed',
    customer_signed_date: day(a.customer_signed_at),
    signer_printed_name: wrapUntrusted(a.customer_print_name, 200),
    signer_email: wrapUntrusted(a.customer_email, 254),
    rep_name: wrapUntrusted(a.rep_name, 200),
    pdf_link: staffPdfLink(ctx, a.pdf_storage_path, a.pdf_url),
    ...(opts.withMoney ? { project_cost: a.project_cost == null || a.project_cost === '' ? null : Number(a.project_cost) } : {}),
  })
  // A quote the customer approved online is a sale, but not a signed agreement: it is listed apart and never says "signed".
  const quotes = done.filter((a) => a.quote_approval_id).map((a) => {
    const { agreement_type: _type, status: _status, customer_signed_date, signer_printed_name, signer_email, ...rest } = shape(a)
    return { ...rest, approved_date: customer_signed_date, approved_by_name: signer_printed_name, approved_by_email: signer_email }
  })
  return {
    signed_agreements: done.filter((a) => !a.quote_approval_id).map(shape),
    ...(quotes.length > 0 ? { approved_quotes: quotes } : {}),
    uploaded_agreements: uploads.map((u) => ({
      id: u.id,
      deal_id: u.opportunity_id ?? null,
      name: wrapUntrusted(u.file_name, 200),
      uploaded_date: day(u.created_at),
      pdf_link: staffPdfLink(ctx, u.storage_path),
    })),
  }
}
