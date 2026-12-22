/**
 * The super's sign-off on a job checklist item, as one letter page (server side, jsPDF like the other company documents). Company brand
 * only (lib/org-brand.ts), never the product name. Filed on the job and on the customer (the builder) by lib/job-checklist-db.ts
 * saveJobSignoff. It records who signed, for what, and when (company time zone); nothing about legal effect. Loaded with
 * `await import()` only when a sign-off is saved (jsPDF stays out of every other importer).
 */
import { jsPDF } from 'jspdf'

export type JobSignoffPdfInput = {
  companyName: string
  jobNumber: string | null
  address: string | null
  /** The checklist item ("Super sign-off"). */
  item: string
  /** The name the super typed. */
  name: string
  /** When it was signed, already in the company zone ("Tue, Dec 22 at 3:14 PM"). */
  when: string
  /** The crew whose phone it was signed on. */
  crew: string
  /** PNG data URL from the signature pad (checked by the route: lib/signing-input.ts cleanSignatureImage). */
  signature: string
}

const INK: [number, number, number] = [31, 41, 55]

export function buildJobSignoffPdf(d: JobSignoffPdfInput): Uint8Array {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const left = 56
  let y = 72
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text(d.companyName || 'Sign-off', left, y)
  y += 34
  doc.setFontSize(15)
  doc.text(`Sign-off: ${d.item}`, left, y)
  y += 28
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(12)
  const rows: Array<[string, string]> = [
    ['Job', d.jobNumber || '—'],
    ['Address', d.address || '—'],
    ['Signed by', d.name],
    ['Signed', d.when],
    ['Taken on', `${d.crew} crew phone`],
  ]
  for (const [k, v] of rows) {
    doc.setFont('helvetica', 'bold')
    doc.text(`${k}:`, left, y)
    doc.setFont('helvetica', 'normal')
    const lines = doc.splitTextToSize(v, 400) as string[]
    doc.text(lines, left + 90, y)
    y += 18 * Math.max(1, lines.length)
  }
  y += 18
  doc.setDrawColor(...INK)
  doc.rect(left, y, 300, 110)
  try {
    doc.addImage(d.signature, 'PNG', left + 6, y + 6, 288, 98)
  } catch {
    doc.text('(signature image could not be drawn)', left + 10, y + 56)
  }
  y += 128
  doc.setFontSize(11)
  doc.text(d.name, left, y)
  return new Uint8Array(doc.output('arraybuffer'))
}
