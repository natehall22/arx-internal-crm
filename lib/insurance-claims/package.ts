/**
 * Depreciation recovery package: the documents a carrier needs to release the remaining payment (certificate of completion, the
 * final invoice, final photos), built into ONE email to the adjuster email stored on the claim.
 *
 * NEVER automatic: `previewPackage` shows exactly what would go (recipient, subject, text, attachments) with a fingerprint, and
 * `sendPackage` sends only the same fingerprint, from an explicit click. The wording is a plain transmittal: it states what is
 * attached and asks to be told when the payment is released. It argues no coverage point and gives no advice (public-adjuster
 * rules for NC / SC are on the pre-launch list in CLAUDE.md).
 */
import { pathInOrg } from '@/lib/files/storage-path-guard'
import { createHash } from 'crypto'
import { jsPDF } from 'jspdf'
import type { SupabaseClient } from '@supabase/supabase-js'

import { orgDb } from '@/lib/supabase/org-db'
import { isCostFile } from '@/lib/files/cost-files'
import { FILES_BUCKET } from '@/lib/files/storage'
import { generateCompletionCertificateDocument } from '@/lib/completion-certificate'
import { findOrgInvoice } from '@/lib/invoices'
import { loadInvoiceDocument, type InvoiceDocument } from '@/lib/invoice-document'
import { getCrmEmailFrom, getMailTransport, pickValidEmail } from '@/lib/setter-email'
import { assertNoSupportSend } from '@/lib/support/send-guard'
import { getOrgBrand } from '@/lib/org-brand'
import { escapeHtml } from '@/lib/html'
import { formatCents } from '@/lib/format'
import { ALL_FINAL_PHOTO_TAGS, REQUIRED_FINAL_PHOTO_TAGS, finalPhotoTagsFor } from '@/lib/final-photo-tags'
import { writeJobNote } from '@/lib/threads/job-notes'
import { loadClaimInvoices, loadClaimJob, loadClaimRow, loadClaimSettings } from '@/lib/insurance-claims/db'

export const PACKAGE_MAX_PHOTOS = 8
export const PACKAGE_MAX_BYTES = 15 * 1024 * 1024
const SENDING_LEASE_MS = 10 * 60_000

export type PackageAttachment = { kind: 'certificate' | 'invoice' | 'photo'; name: string }

export type PackagePreview = {
  to: string | null
  subject: string
  text: string
  attachments: PackageAttachment[]
  blockers: string[]
  warnings: string[]
  fingerprint: string
  alreadySentAt: string | null
  /** An earlier send started and never recorded a result: the email MAY have gone out. A second send needs the person's explicit OK. */
  mayHaveGone: boolean
  invoiceId: string | null
  photoIds: string[]
}

type PhotoRow = { id: string; storage_path: string | null; photo_tag: string | null; filename: string | null; mime_type: string | null }

/** Pure: the transmittal text. Plain facts only. */
export function buildPackageText(i: { companyName: string; claimNumber: string | null; customerName: string; address: string; jobNumber: string; attached: string[]; senderName: string | null }): { subject: string; text: string } {
  const claim = i.claimNumber ? `Claim ${i.claimNumber}` : `Job ${i.jobNumber}` // roofing-ok: insurance-gated
  const lines = [
    'Hello,',
    '',
    `Attached is the completion documentation for ${claim}, insured ${i.customerName}, property at ${i.address}:`,
    ...i.attached.map((a) => `- ${a}`),
    '',
    'Please let us know when the remaining payment on this claim is released, or if you need anything else from us.', // roofing-ok: insurance-gated
    '',
    'Thank you,',
    i.senderName ? `${i.senderName}, ${i.companyName}` : i.companyName,
  ]
  return { subject: `${claim} - completion documents - ${i.address}`.slice(0, 200), text: lines.join('\n') }
}

export function packageFingerprint(parts: { to: string | null; subject: string; text: string; certificate: boolean; invoiceId: string | null; invoiceTotal: number | null; photoIds: string[] }): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
}

/** A compact invoice PDF from the one invoice model (lib/invoice-document.ts). */
export function buildInvoicePdfBuffer(doc: InvoiceDocument): Buffer {
  const pdf = new jsPDF({ unit: 'pt', format: 'letter' })
  const w = pdf.internal.pageSize.getWidth()
  const margin = 48
  let y = margin
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(16)
  pdf.text(doc.company.legalName || 'Invoice', margin, y)
  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(10)
  y += 16
  for (const l of [doc.company.address, doc.company.phone, doc.company.email].filter(Boolean)) {
    pdf.text(l, margin, y)
    y += 12
  }
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(18)
  pdf.text(`Invoice ${doc.invoice.invoice_number}`, w - margin, margin, { align: 'right' })
  y += 18
  pdf.setFontSize(10)
  pdf.text('Bill to', margin, y)
  pdf.setFont('helvetica', 'normal')
  y += 13
  for (const l of [doc.billTo.name, ...(doc.billTo.reference ?? []), doc.billTo.address].filter(Boolean)) {
    pdf.text(pdf.splitTextToSize(l, w - 2 * margin), margin, y)
    y += 13
  }
  y += 10
  pdf.setFont('helvetica', 'bold')
  pdf.text('Description', margin, y)
  pdf.text('Qty', w - margin - 150, y, { align: 'right' })
  pdf.text('Price', w - margin - 80, y, { align: 'right' })
  pdf.text('Amount', w - margin, y, { align: 'right' })
  y += 6
  pdf.line(margin, y, w - margin, y)
  y += 14
  pdf.setFont('helvetica', 'normal')
  const row = (a: string, q: string, p: string, t: string) => {
    const lines = pdf.splitTextToSize(a, w - 2 * margin - 190) as string[]
    if (y + lines.length * 13 > pdf.internal.pageSize.getHeight() - margin) {
      pdf.addPage()
      y = margin
    }
    pdf.text(lines, margin, y)
    pdf.text(q, w - margin - 150, y, { align: 'right' })
    pdf.text(p, w - margin - 80, y, { align: 'right' })
    pdf.text(t, w - margin, y, { align: 'right' })
    y += lines.length * 13 + 4
  }
  for (const it of doc.items) row(it.description, String(it.qty), formatCents(it.unit_price_cents), formatCents(it.line_total_cents))
  y += 6
  pdf.line(margin, y, w - margin, y)
  y += 16
  const total = (label: string, cents: number, bold = false) => {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal')
    pdf.text(label, w - margin - 90, y, { align: 'right' })
    pdf.text(formatCents(cents), w - margin, y, { align: 'right' })
    y += 15
  }
  total('Subtotal', doc.invoice.subtotal_cents)
  for (const t of doc.taxRows) total(t.label, t.amountCents)
  total('Total', doc.invoice.total_cents, true)
  if (doc.appliedCents > 0) total('Paid', doc.appliedCents)
  total('Balance due', doc.balanceCents, true)
  return Buffer.from(pdf.output('arraybuffer'))
}

async function loadPackageContext(admin: SupabaseClient, orgId: string, jobId: string) {
  const job = await loadClaimJob(admin, orgId, jobId)
  if (!job || job.job_source !== 'insurance') return null
  const { row } = await loadClaimRow(admin, orgId, jobId)
  const { data: cust } = job.customer_id ? await orgDb(admin, orgId).from('customers').select('name').eq('id', job.customer_id).maybeSingle() : { data: null }
  const invoices = await loadClaimInvoices(admin, orgId, jobId).catch(() => [])
  const finalInv = invoices.find((i) => i.kind === 'final' && i.status !== 'void') ?? null
  const { data: ph } = await orgDb(admin, orgId)
    .from('photos')
    .select('id, storage_path, photo_tag, filename, mime_type')
    .eq('job_id', jobId)
    .in('photo_tag', ALL_FINAL_PHOTO_TAGS.map((t) => t.value).filter((v) => v !== 'cleanup'))
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    // High enough that no real job is cut before the ranking below picks what goes.
    .limit(500)
  // The four angles, then the roof shots and "Other", then other trades' shots: those never push a roof photo out.
  const roofTags = finalPhotoTagsFor('roofing', { roofing: true }).map((t) => t.value)
  const rank = (t: string | null) => { const i = (REQUIRED_FINAL_PHOTO_TAGS as readonly string[]).indexOf(t ?? ''); return i !== -1 ? i : roofTags.includes(t ?? '') ? 10 : 20 }
  const photos = ((ph ?? []) as PhotoRow[])
    .filter((p) => p.storage_path && !isCostFile(p) && (!p.mime_type || p.mime_type.startsWith('image/')))
    .sort((a, b) => rank(a.photo_tag) - rank(b.photo_tag))
    .slice(0, PACKAGE_MAX_PHOTOS)
  const settings = await loadClaimSettings(admin, orgId)
  return { job, claim: row, settings, customerName: (cust as { name?: string | null } | null)?.name || 'Customer', finalInv, photos }
}

type PackageContext = NonNullable<Awaited<ReturnType<typeof loadPackageContext>>>

/** A previous attempt took the lease and never recorded a send: it may have gone out. */
function mayHaveGone(claim: PackageContext['claim']): boolean {
  return !!claim?.package_sending_at && !claim.package_sent_at && Date.now() - new Date(claim.package_sending_at).getTime() >= SENDING_LEASE_MS
}

/** Pure: everything the person reviews, and the send uses, built from ONE read of the claim. */
export function buildPreview(c: PackageContext, brandName: string, senderName: string | null): PackagePreview {
  const to = pickValidEmail(c.claim?.adjuster_email) ?? null
  const done = c.job.status === 'complete' || c.job.status === 'collected'
  const blockers: string[] = []
  const warnings: string[] = []
  if (!c.settings.packageEnabled) blockers.push('The depreciation package is turned off in Settings.')
  if (!c.claim) blockers.push('Save the adjuster’s email on the claim first.') // roofing-ok: insurance-gated
  if (!to) blockers.push('Add the adjuster’s email on the claim first.') // roofing-ok: insurance-gated
  if (!done) blockers.push('The job must be marked complete first (the certificate of completion needs it).')
  if (!c.finalInv) warnings.push('No final invoice has been made for this claim yet, so none is attached.') // roofing-ok: insurance-gated
  if (c.photos.length === 0) warnings.push('This job has no final photos, so none are attached.')
  const maybe = mayHaveGone(c.claim)
  if (maybe) warnings.push('An earlier send did not finish and may have gone out. Check with the adjuster before sending again.') // roofing-ok: insurance-gated
  const attachments: PackageAttachment[] = []
  if (done) attachments.push({ kind: 'certificate', name: 'Certificate of completion' })
  if (c.finalInv) attachments.push({ kind: 'invoice', name: `Invoice ${c.finalInv.number}` })
  for (const p of c.photos) attachments.push({ kind: 'photo', name: p.filename || 'Photo' })
  const { subject, text } = buildPackageText({ companyName: brandName, claimNumber: c.job.claim_number, customerName: c.customerName, address: c.job.address_text || 'the property', jobNumber: c.job.job_number ?? '', attached: attachments.map((a) => a.name), senderName })
  return {
    to,
    subject,
    text,
    attachments,
    blockers,
    warnings,
    fingerprint: packageFingerprint({ to, subject, text, certificate: done, invoiceId: c.finalInv?.id ?? null, invoiceTotal: c.finalInv?.totalCents ?? null, photoIds: c.photos.map((p) => p.id) }),
    alreadySentAt: c.claim?.package_sent_at ?? null,
    mayHaveGone: maybe,
    invoiceId: c.finalInv?.id ?? null,
    photoIds: c.photos.map((p) => p.id),
  }
}

export async function previewPackage(admin: SupabaseClient, orgId: string, jobId: string, senderName: string | null): Promise<PackagePreview | null> {
  const c = await loadPackageContext(admin, orgId, jobId)
  if (!c) return null
  return buildPreview(c, (await getOrgBrand(admin, orgId)).name, senderName)
}

export type SendPackageResult = { ok: true; to: string; warning?: string } | { ok: false; status: number; error: string }

/**
 * Send the package. Needs the fingerprint of the preview the person saw (the documents changed since = 409, look again), and
 * `resend: true` to send a second time, or after an earlier send that never recorded a result (it may have gone out).
 * One in-flight send per claim: a conditional claim on package_sending_at. The email text, the fingerprint and the attachments all
 * come from ONE read taken after that claim.
 */
export async function sendPackage(
  admin: SupabaseClient,
  orgId: string,
  actor: { id: string; full_name?: string | null },
  jobId: string,
  input: { fingerprint: string; resend: boolean }
): Promise<SendPackageResult> {
  if (!process.env.SMTP_HOST) return { ok: false, status: 503, error: 'Email is not set up' }
  const settings = await loadClaimSettings(admin, orgId)
  if (!settings.packageEnabled) return { ok: false, status: 403, error: 'The depreciation package is turned off in Settings.' }
  const first = await loadClaimRow(admin, orgId, jobId)
  if (!first.row) return { ok: false, status: 409, error: 'Save the adjuster’s email on the claim first.' } // roofing-ok: insurance-gated
  await assertNoSupportSend('insurance depreciation package', { jobId }) // roofing-ok: insurance-gated

  const db = orgDb(admin, orgId)
  const now = new Date()
  const stale = new Date(now.getTime() - SENDING_LEASE_MS).toISOString()
  const priorLease = first.row.package_sending_at ?? null
  const { data: claimed } = await db.from('job_insurance_claims').update({ package_sending_at: now.toISOString() }).eq('job_id', jobId).or(`package_sending_at.is.null,package_sending_at.lt.${stale}`).select('id')
  if (!claimed || claimed.length === 0) return { ok: false, status: 409, error: 'This package is already being sent.' }
  // Before the email goes: give the lease back as it was (a stale one stays stale, so "may have gone out" is never forgotten).
  const release = () => db.from('job_insurance_claims').update({ package_sending_at: priorLease }).eq('job_id', jobId)
  let sentMail = false
  try {
    // ONE read, after the claim. The preview, the text, the fingerprint and the attachments below are all this read.
    const c = await loadPackageContext(admin, orgId, jobId)
    if (!c) throw new PackageRefusal(404, 'Job not found')
    const brand = await getOrgBrand(admin, orgId)
    const p = buildPreview(c, brand.name, actor.full_name ?? null)
    if (p.blockers.length > 0 || !p.to) throw new PackageRefusal(409, p.blockers[0] ?? 'Cannot send yet')
    if (p.fingerprint !== input.fingerprint) throw new PackageRefusal(409, 'The documents changed since you looked. Review the package again.')
    const mayHave = !!priorLease && !first.row.package_sent_at && new Date(priorLease).getTime() <= now.getTime() - SENDING_LEASE_MS
    if ((p.alreadySentAt || mayHave) && !input.resend) {
      throw new PackageRefusal(409, mayHave ? 'An earlier send did not finish and may have gone out. Check with the adjuster, then confirm to send it again.' : 'This package was already sent. Confirm to send it again.') // roofing-ok: insurance-gated
    }

    const attachments: { filename: string; content: Buffer; contentType: string }[] = []
    let bytes = 0
    const add = (a: { filename: string; content: Buffer; contentType: string }) => {
      if (bytes + a.content.length > PACKAGE_MAX_BYTES) return false
      bytes += a.content.length
      attachments.push(a)
      return true
    }
    const { document } = await generateCompletionCertificateDocument(admin, { orgId, jobId, uploadedBy: actor.id, force: false })
    if (!pathInOrg(document.storage_path, orgId)) throw new Error('Could not load the certificate of completion')
    const cert = await admin.storage.from(FILES_BUCKET).download(document.storage_path)
    if (cert.error || !cert.data) throw new Error('Could not load the certificate of completion')
    if (!add({ filename: document.filename, content: Buffer.from(await cert.data.arrayBuffer()), contentType: 'application/pdf' })) throw new Error('The certificate is too large to email')
    if (c.finalInv) {
      const inv = await findOrgInvoice(admin, c.finalInv.id, orgId)
      if (inv) {
        const { data: full } = await admin.from('job_invoices').select('*').eq('id', c.finalInv.id).eq('job_id', jobId).maybeSingle()
        if (full) add({ filename: `invoice-${c.finalInv.number}.pdf`, content: buildInvoicePdfBuffer(await loadInvoiceDocument(admin, orgId, full as never, { office: true })), contentType: 'application/pdf' })
      }
    }
    let skipped = 0
    for (const ph of c.photos) {
      if (!pathInOrg(ph.storage_path, orgId)) { skipped++; continue }
      const f = await admin.storage.from(FILES_BUCKET).download(ph.storage_path as string)
      if (f.error || !f.data) { skipped++; continue }
      const ext = /\.(png|webp|jpe?g)$/i.exec(ph.filename || '')?.[1] ?? 'jpg'
      if (!add({ filename: (ph.filename || `photo-${ph.id.slice(0, 6)}.${ext}`).replace(/[^\w. -]/g, '_'), content: Buffer.from(await f.data.arrayBuffer()), contentType: ph.mime_type || 'image/jpeg' })) skipped++
    }
    const from = await getCrmEmailFrom(orgId)
    if (!from) throw new Error('Company email is not set up')
    const text = p.text + (skipped > 0 ? `\n\n(${skipped} photo${skipped === 1 ? '' : 's'} left out to keep the email a reasonable size; more are available on request.)` : '')
    // One Message-ID per package (the customer_messages pattern): the first send always has the same id, a confirmed resend its own.
    const host = (/@([^>\s]+)>?\s*$/.exec(from)?.[1] ?? 'mail.invalid').toLowerCase()
    const messageId = `<claim-package-${first.row.id}${input.resend ? `-${now.getTime()}` : ''}@${host}>` // roofing-ok: insurance-gated
    sentMail = true // from here on a failure may still have delivered: the lease is kept, never released
    await getMailTransport(orgId).sendMail({
      from,
      replyTo: brand.email || undefined,
      messageId,
      to: p.to,
      subject: p.subject,
      text,
      html: `<div style="font-family: Arial, sans-serif; max-width: 640px; color: #111827; white-space: pre-line;">${escapeHtml(text)}</div>`,
      attachments,
    })
    const record = { package_sent_at: new Date().toISOString(), package_sent_by: actor.id, package_sent_to: p.to, package_sending_at: null, package_followup_at: null }
    let recorded = await db.from('job_insurance_claims').update(record).eq('job_id', jobId)
    if (recorded.error) recorded = await db.from('job_insurance_claims').update(record).eq('job_id', jobId)
    await writeJobNote(admin, { orgId, jobId, userId: actor.id, kind: 'system', body: `Depreciation package emailed to the carrier (${p.to}): ${p.attachments.map((a) => a.name).join(', ')}.` }).catch(() => null)
    if (recorded.error) {
      console.error('insurance package: sent but the record failed', recorded.error)
      return { ok: true, to: p.to, warning: 'The email went out, but it could not be recorded on the claim. Do not send it again; tell the office.' } // roofing-ok: insurance-gated
    }
    return { ok: true, to: p.to }
  } catch (e) {
    if (!sentMail) await release()
    if (e instanceof PackageRefusal) return { ok: false, status: e.status, error: e.message }
    console.error('insurance package send failed', e)
    return { ok: false, status: 500, error: sentMail ? 'The email may or may not have gone out. Check with the adjuster before sending it again.' : e instanceof Error ? e.message : 'Could not send the package' } // roofing-ok: insurance-gated
  }
}

class PackageRefusal extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}
