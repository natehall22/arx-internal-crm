/**
 * Who owes an invoice of a funding plan, and so whose name it carries. THE one answer for the payments list, the Bill To block, the
 * client portal, pay links, reminders, receipts and statements.
 *
 * A bank or investor that pays us directly is billed by its own name, and the client never sees that invoice. A bank that pays the client
 * (`pays` = client) leaves the client as the one who owes us. When a draw is paid short and the client was marked for the rest, the client
 * owes and sees ONLY that rest ("Rest of Draw 1"), never the draw, what was held or what the bank paid (`ClientRest`).
 *
 * Read from the invoice's own plan line, never from the feature switch: a switch turned off, or a plan that cannot be read, must not hand
 * the bank's draws to the client. Before migration 202612290100 (no column) there are none.
 *
 * A read that FAILS (`orNone`): a company whose saved settings read fine and have the plan off carries on as if there were no plan, so a
 * blip here never hides an invoice or stops a statement for a company that does not use it. Plan on, or settings unreadable = it throws,
 * and a reader that shows something to a client shows or sends nothing, never guessing that the client owes it.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { owingPayerId, paymentPayerOf } from '@/lib/funding/plan'
import { isMissingColumn, isMissingTable } from '@/lib/supabase/errors'
import { orgDb } from '@/lib/supabase/org-db'
import type { PaymentPayer } from '@/lib/types/job-payments'

type PayerRow = { id: string; kind: string; pays: string; name: string; loan_number: string | null; contact_name: string | null; contact_email: string | null; contact_phone: string | null }
/** The bank or investor an invoice is billed to instead of the client. */
export type OutsidePayer = { name: string; loanNumber: string | null; contactName: string | null; email: string | null; phone: string | null }
/** What the client owes of a draw paid short, and what of it the client has paid. */
export type ClientRest = { label: string; totalCents: number; paidCents: number }
type Owes = { own: PayerRow; now: PayerRow; rest: ClientRest | null; /** The client is marked for the rest, but no money from anybody else is on it. */ nobodyElsePaid?: true }

const CHUNK = 150
const chunks = (ids: readonly string[]): string[][] => {
  const all = Array.from(new Set(ids))
  return Array.from({ length: Math.ceil(all.length / CHUNK) }, (_, i) => all.slice(i * CHUNK, (i + 1) * CHUNK))
}
const isClient = (p: PayerRow) => paymentPayerOf(p) === 'homeowner'
const outsideOf = (p: PayerRow): OutsidePayer | null => (isClient(p) ? null : { name: p.name, loanNumber: p.loan_number, contactName: p.contact_name, email: p.contact_email, phone: p.contact_phone })

/** The plan is off for certain: settings and plan both read. Any doubt = false. */
async function planSurelyOff(orgId: string): Promise<boolean> {
  try {
    const state = await (await import('@/lib/org-features-server')).getOrgFeatureState(orgId)
    return !state.failed && !!state.entitled && state.features.fundingPlan === false
  } catch {
    return false
  }
}

async function orNone<T>(orgId: string, none: () => T, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (e) {
    if (!(await planSurelyOff(orgId))) throw e
    console.error('[funding plan] not read; this company has no plan, carried on without it', orgId, (e as Error).message)
    return none()
  }
}

const owesOfInvoices = (admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]) => orNone(orgId, () => new Map<string, Owes>(), () => readOwes(admin, orgId, invoiceIds))

async function readOwes(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, Owes>> {
  const out = new Map<string, Owes>()
  const db = orgDb(admin, orgId)
  for (const part of chunks(invoiceIds)) {
    const { data: invs, error } = await db.from('job_invoices').select('id, status, total_cents, funding_line_id').in('id', part).not('funding_line_id', 'is', null)
    if (isMissingColumn(error, 'funding_line_id')) return out
    if (error) throw new Error(`who pays an invoice: ${error.message}`)
    const links = ((invs ?? []) as Array<{ id: string; status: string; total_cents: number; funding_line_id: string | null }>).filter((l): l is typeof l & { funding_line_id: string } => !!l.funding_line_id)
    if (links.length === 0) continue
    const { data: lines, error: lineError } = await db.from('job_funding_lines').select('id, label, payer_id, short_payer_id').in('id', links.map((l) => l.funding_line_id))
    if (lineError) throw new Error(`who pays an invoice: ${lineError.message}`)
    const lineOf = new Map(((lines ?? []) as Array<{ id: string; label: string; payer_id: string; short_payer_id: string | null }>).map((l) => [l.id, l]))
    const payerIds = Array.from(lineOf.values()).flatMap((l) => [l.payer_id, ...(l.short_payer_id ? [l.short_payer_id] : [])])
    const { data: payers, error: payerError } = await db.from('job_funding_payers').select('id, kind, pays, name, loan_number, contact_name, contact_email, contact_phone').in('id', Array.from(new Set(payerIds)))
    if (payerError) throw new Error(`who pays an invoice: ${payerError.message}`)
    const rows = new Map(((payers ?? []) as PayerRow[]).map((p) => [p.id, p]))
    const short: Array<{ id: string; totalCents: number; label: string }> = []
    for (const l of links) {
      const line = lineOf.get(l.funding_line_id)
      const own = line && rows.get(line.payer_id)
      const now = line && rows.get(owingPayerId(line, l.status))
      if (!own || !now) throw new Error(`who pays an invoice: no payer for ${l.id}`)
      out.set(l.id, { own, now, rest: null })
      if (!isClient(own) && isClient(now)) short.push({ id: l.id, totalCents: l.total_cents, label: line.label })
    }
    if (short.length === 0) continue
    const client = await clientPaidCents(admin, short.map((x) => x.id))
    for (const x of short) {
      const paid = client.get(x.id) ?? { client: 0, others: 0 }
      const o = out.get(x.id)!
      const rest = x.totalCents - paid.others
      // The bank's money is not on it, or it paid all of it after all: nothing of this is the client's.
      if (paid.others <= 0 || rest <= 0) {
        o.now = o.own
        if (paid.others <= 0) o.nobodyElsePaid = true
      }
      else o.rest = { label: `Rest of ${x.label}`, totalCents: rest, paidCents: Math.max(0, paid.client) }
    }
  }
  return out
}

/** Money on each invoice, the client's apart from everybody else's (undone money already taken off). */
async function clientPaidCents(admin: SupabaseClient, invoiceIds: string[]): Promise<Map<string, { client: number; others: number }>> {
  // org-scope-ok: the invoice ids were just read company-scoped; invoice_payments hang off them
  const { data: apps, error } = await admin.from('invoice_payments').select('invoice_id, job_payment_id, applied_cents').in('invoice_id', invoiceIds)
  if (error) throw new Error(`who paid an invoice: ${error.message}`)
  const rows = (apps ?? []) as Array<{ invoice_id: string; job_payment_id: string; applied_cents: number }>
  const payerOf = new Map<string, string | null>()
  for (const part of chunks(rows.map((r) => r.job_payment_id))) {
    // org-scope-ok: payments on those invoices
    const { data, error: payError } = await admin.from('job_payments').select('id, payer').in('id', part)
    if (payError) throw new Error(`who paid an invoice: ${payError.message}`)
    for (const p of (data ?? []) as Array<{ id: string; payer: string | null }>) payerOf.set(p.id, p.payer)
  }
  const out = new Map<string, { client: number; others: number }>()
  for (const r of rows) {
    const t = out.get(r.invoice_id) ?? { client: 0, others: 0 }
    t[payerOf.get(r.job_payment_id) === 'homeowner' ? 'client' : 'others'] += Number(r.applied_cents) || 0
    out.set(r.invoice_id, t)
  }
  return out
}

/** Who pays each invoice that bills a line of a funding plan. Invoices off a plan are absent. */
export async function fundedInvoicePayers(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, PaymentPayer>> {
  return new Map(Array.from(await owesOfInvoices(admin, orgId, invoiceIds), ([id, o]) => [id, paymentPayerOf(o.now)] as const))
}

/** What a client may see of each plan invoice: `outside` = not theirs at all; `rest` = only the rest of a short draw. Every other invoice is absent. */
export async function clientViewOf(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, { outside: OutsidePayer } | { outside: null; rest: ClientRest }>> {
  const out = new Map<string, { outside: OutsidePayer } | { outside: null; rest: ClientRest }>()
  for (const [id, o] of Array.from(await owesOfInvoices(admin, orgId, invoiceIds))) {
    const outside = outsideOf(o.now)
    if (outside) out.set(id, { outside })
    else if (o.rest) out.set(id, { outside: null, rest: o.rest })
  }
  return out
}

/** The payer the paper names: `own` = who the draw was billed to (the office's copy), else who owes it now. */
export async function paperPayerOf(admin: SupabaseClient, orgId: string, invoiceId: string, own: boolean): Promise<{ outside: OutsidePayer | null; rest: ClientRest | null }> {
  const o = (await owesOfInvoices(admin, orgId, [invoiceId])).get(invoiceId)
  return o ? { outside: outsideOf(own ? o.own : o.now), rest: own ? null : o.rest } : { outside: null, rest: null }
}

/** The invoices of a list billed to a bank or an investor, not the client: who it is. Every other invoice is absent. */
export async function outsidePayers(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Map<string, OutsidePayer>> {
  const out = new Map<string, OutsidePayer>()
  for (const [id, v] of Array.from(await clientViewOf(admin, orgId, invoiceIds))) if (v.outside) out.set(id, v.outside)
  return out
}

export async function outsidePayerOf(admin: SupabaseClient, orgId: string, invoiceId: string): Promise<OutsidePayer | null> {
  return (await outsidePayers(admin, orgId, [invoiceId])).get(invoiceId) ?? null
}

/** What anybody but the client has paid on each invoice, undone money taken off. For the bank's own page: never the client's money. */
export async function paidByOthersCents(admin: SupabaseClient, invoiceIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const part of chunks(invoiceIds)) for (const [id, paid] of Array.from(await clientPaidCents(admin, part))) out.set(id, Math.max(0, paid.others))
  return out
}

/** Draws whose client is marked for the rest while nobody else's money is on them (the bank's payment was saved as the customer's). */
export async function nobodyElsePaid(admin: SupabaseClient, orgId: string, invoiceIds: readonly string[]): Promise<Set<string>> {
  return new Set(Array.from(await owesOfInvoices(admin, orgId, invoiceIds)).flatMap(([id, o]) => (o.nobodyElsePaid ? [id] : [])))
}

/** The words for a pay link asked for on such an invoice. */
export const billedToRefusal = (p: Pick<OutsidePayer, 'name'>): string => `This invoice is billed to ${p.name}, not the client, so it has no pay link.`

/** Jobs of a list where a bank or an investor pays us part of the price: what the job still owes is then not what the CLIENT owes. */
export const jobsPaidByOthers = (admin: SupabaseClient, orgId: string, jobIds: readonly string[]) => orNone(orgId, () => new Set<string>(), () => readPaidByOthers(admin, orgId, jobIds))

async function readPaidByOthers(admin: SupabaseClient, orgId: string, jobIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const part of chunks(jobIds)) {
    const { data, error } = await orgDb(admin, orgId).from('job_funding_payers').select('job_id, kind, pays').in('job_id', part).is('removed_at', null)
    if (isMissingTable(error)) return out
    if (error) throw new Error(`who pays on a job: ${error.message}`)
    for (const p of (data ?? []) as Array<{ job_id: string; kind: string; pays: string }>) if (paymentPayerOf(p) !== 'homeowner') out.add(p.job_id)
  }
  return out
}

/** The buyer's email addresses typed on this job's plan: the client's too, so a bank's invoice never goes there. */
export const buyerEmailsOf = (admin: SupabaseClient, orgId: string, jobId: string) => orNone(orgId, () => [] as string[], () => readBuyerEmails(admin, orgId, jobId))

async function readBuyerEmails(admin: SupabaseClient, orgId: string, jobId: string): Promise<string[]> {
  const { data, error } = await orgDb(admin, orgId).from('job_funding_payers').select('kind, contact_email').eq('job_id', jobId).is('removed_at', null)
  if (isMissingTable(error)) return []
  if (error) throw new Error(`who pays on a job: ${error.message}`)
  return ((data ?? []) as Array<{ kind: string; contact_email: string | null }>).flatMap((p) => (p.kind === 'buyer' && p.contact_email ? [p.contact_email] : []))
}

/**
 * Money came off this invoice, or it was voided: whoever was marked for the rest was marked for another amount, so the mark comes off and
 * the office is asked again. The marked person's own payment undone (`by`) changes nothing: they still owe it.
 *
 * The LAST step of a void, an undo or a refund, and it never throws: the money steps are done and must stay done. Tried twice, then logged.
 * Call it only when money really moved (a repeated undo must not take off a newer mark).
 */
export async function clearShortMark(admin: SupabaseClient, orgId: string, invoiceId: string, by: PaymentPayer | null): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await clearMark(admin, orgId, invoiceId, by)
    } catch (e) {
      if (attempt === 2) console.error('[funding plan] who owes the rest was not cleared', invoiceId, (e as Error).message)
    }
  }
}

async function clearMark(admin: SupabaseClient, orgId: string, invoiceId: string, by: PaymentPayer | null): Promise<void> {
  const db = orgDb(admin, orgId)
  const { data: inv, error } = await db.from('job_invoices').select('job_id, status, funding_line_id').eq('id', invoiceId).maybeSingle()
  if (isMissingColumn(error, 'funding_line_id')) return
  if (error) throw new Error(`who owes the rest: ${error.message}`)
  const i = inv as { job_id: string | null; status: string; funding_line_id: string | null } | null
  if (!i?.job_id || !i.funding_line_id) return
  const { data: line, error: lineError } = await db.from('job_funding_lines').select('id, short_payer_id').eq('id', i.funding_line_id).is('removed_at', null).maybeSingle()
  if (lineError) throw new Error(`who owes the rest: ${lineError.message}`)
  const marked = (line as { short_payer_id: string | null } | null)?.short_payer_id
  if (!marked) return
  if (i.status === 'void') {
    // A void tapped again after a copy took its place: that copy's own mark stays.
    const { data: live, error: liveError } = await db.from('job_invoices').select('id').eq('funding_line_id', i.funding_line_id).neq('status', 'void').limit(1)
    if (liveError) throw new Error(`who owes the rest: ${liveError.message}`)
    if ((live ?? []).length > 0) return
  }
  if (by) {
    const { data: p, error: payerError } = await db.from('job_funding_payers').select('kind, pays').eq('id', marked).maybeSingle()
    if (payerError) throw new Error(`who owes the rest: ${payerError.message}`)
    if (p && paymentPayerOf(p as { kind: string; pays: string }) === by) return
  }
  const { error: clearError } = await admin.rpc('funding_mark_short', { p_org: orgId, p_job: i.job_id, p_user: null, p_line: i.funding_line_id, p_payer: null })
  // A cancelled job takes no plan change; the status rule already gives the invoice back to its own payer once it is void.
  if (clearError && clearError.message !== 'job_cancelled') throw new Error(`who owes the rest: ${clearError.message}`)
}
