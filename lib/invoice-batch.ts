/**
 * MASTER INVOICE (a "batch") — the pure rules, client-safe. A batch is ONE document over several of a customer's job
 * invoices (builders: one invoice for the week's finished houses). It holds NO money: every job keeps its own invoice, so
 * paid-in-full (lib/job-collection.ts), payroll eligibility, commission, job profit and QuickBooks read per-job rows exactly
 * as before. What the batch adds is presentation (this document, one email, one portal page) and a payment split (one
 * payment divided over the job invoices by the existing writers; lib/invoice-batch-db.ts).
 */
import { allocateCollection } from '@/lib/visit-collections'

/** The most jobs one master invoice takes (keeps the document, the email and the payment split small). */
export const MAX_BATCH_JOBS = 50

/** "B-0003". */
export function batchNumberFor(seq: number): string {
  return `B-${String(Math.max(1, Math.floor(seq))).padStart(4, '0')}`
}

/** The number after the highest "B-nnnn" already used (a company's own numbers only). */
export function nextBatchSeq(existing: ReadonlyArray<string>): number {
  let max = 0
  for (const n of existing) {
    const m = /^B-(\d+)$/.exec(n)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

/** One house on the master invoice. */
export type BatchLine = {
  invoiceId: string
  invoiceNumber: string
  jobId: string
  jobNumber: string
  address: string
  /** properties.lot / properties.community when those columns exist (feat/precision-lots); null otherwise. */
  lot: string | null
  community: string | null
  customerPo: string | null
  /** The job invoice's total (sales tax included): what this house owes on the master invoice. */
  amountCents: number
  paidCents: number
}

/** The development named in the header: only when every house (that has one) is in the SAME development. */
export function batchDevelopment(lines: ReadonlyArray<Pick<BatchLine, 'community'>>): string | null {
  const names = Array.from(new Set(lines.map((l) => (l.community ?? '').trim()).filter(Boolean)))
  const everyHouseHasOne = lines.every((l) => (l.community ?? '').trim())
  return names.length === 1 && everyHouseHasOne ? names[0] : null
}

/** "Lot 14 · 220 Oak Ln" — the lot first (it is what a builder reads), then the address. */
export function batchLineWhere(l: Pick<BatchLine, 'lot' | 'address' | 'community'>, showCommunity: boolean): string {
  const lot = (l.lot ?? '').trim()
  return [showCommunity ? (l.community ?? '').trim() : '', lot ? `Lot ${lot.replace(/^lot\s*/i, '')}` : '', (l.address ?? '').trim()].filter(Boolean).join(' · ')
}

export function batchTotals(lines: ReadonlyArray<Pick<BatchLine, 'amountCents' | 'paidCents'>>): { totalCents: number; paidCents: number; balanceCents: number } {
  const totalCents = lines.reduce((s, l) => s + l.amountCents, 0)
  const paidCents = lines.reduce((s, l) => s + Math.min(l.paidCents, l.amountCents), 0)
  return { totalCents, paidCents, balanceCents: totalCents - paidCents }
}

/** Pure: one payment over the batch's job invoices, oldest first (the order given), never more than each owes. */
export function splitBatchPayment(amountCents: number, invoices: Array<{ id: string; balanceCents: number }>): { parts: Array<{ invoiceId: string; cents: number }>; leftoverCents: number } {
  return allocateCollection(amountCents, invoices.map((i) => ({ id: i.id, number: '', balanceCents: i.balanceCents, jobId: null })))
}

export type BatchDocument = {
  batch: { id: string; number: string; sentAt: string | null; sentToEmail: string | null; publicNote: string | null; createdAt: string }
  lines: BatchLine[]
  totalCents: number
  paidCents: number
  balanceCents: number
  development: string | null
  /** Sales tax already inside the line amounts (sum of the job invoices' tax). */
  taxCents: number
  /** Latest due day among the houses (the master invoice is due when the last one is). */
  dueAt: string | null
  /** The day the last house was paid in full; null = not all paid, or not known. */
  paidOn?: string | null
  /** Every house's invoice is issued (nothing left as a draft). */
  issued: boolean
  billTo: { name: string; email: string | null }
  company: { legalName: string; address: string; phone: string; email: string }
}

/** The ONE reading of a typed PO number (job and invoice): trimmed, blank = none, up to 60 characters. */
export function normalizeCustomerPo(v: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (v == null) return { ok: true, value: null }
  if (typeof v !== 'string') return { ok: false, error: 'PO number must be text' }
  const t = v.trim().replace(/\s+/g, ' ')
  if (t.length > 60) return { ok: false, error: 'PO number is too long (60 characters at most)' }
  return { ok: true, value: t || null }
}

/** The developments among the jobs on offer, with how many houses each has (empty when none has one: no filter is shown). */
export function developmentOptions(jobs: ReadonlyArray<{ community: string | null }>): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const j of jobs) {
    const c = (j.community ?? '').trim()
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name))
}

/** '' = all developments; otherwise only that one's houses. */
export function filterByDevelopment<T extends { community: string | null }>(jobs: readonly T[], development: string): T[] {
  return development ? jobs.filter((j) => (j.community ?? '').trim() === development) : [...jobs]
}
