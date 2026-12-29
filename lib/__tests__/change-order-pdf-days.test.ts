/** @jest-environment node */
/** Added days print only when filled in; a change order without them is the very same document as before. */
import { createHash } from 'crypto'

import { generateChangeOrderPdf } from '@/lib/contracts/generateChangeOrderPdf'
import type { DocumentBrand } from '@/lib/org-brand'

const brand = { name: 'Test Homes', legalNameUpper: 'TEST HOMES', addressLine: '1 Main', phone: '555', email: 'a@b.test' } as unknown as DocumentBrand
const data = { coNumber: 'CO-001', date: '2026-12-28T15:00:00Z', customerName: 'Hart', projectAddress: '1 Oak', originalAmount: 100, updatedTotal: 200, updatedRemaining: 200, description: 'Deck', customerPrintName: 'Hart', customerSignature: '', repName: 'Rep', repSignature: '', originalContractDate: null }
const body = async (extra: object) => (await generateChangeOrderPdf({ ...data, ...extra }, brand)).toString('latin1').replace(/\/(CreationDate|ID)[^\n]*/g, '')

/** Every piece of text and line on the page with its place, rounded so a patch release of the PDF library does not change it. */
const drawn = (pdf: string) => pdf.slice(pdf.indexOf('stream') + 6, pdf.indexOf('endstream')).trim().replace(/-?\d+\.\d*/g, (n) => String(Math.round(Number(n) * 100) / 100))
/** What main (before added days existed) draws for this very change order. Made by running main's generator, never this one. */
const MAIN = 'c091e5553990da0250e867eceff01edb1563f5b1f6e5ac857c96ec91d7eb0f47'

it('no days: draws exactly what main drew before added days existed', async () => {
  for (const extra of [{}, { addedDays: null }, { addedDays: 0 }]) expect(createHash('sha256').update(drawn(await body(extra)), 'latin1').digest('hex')).toBe(MAIN)
  expect(createHash('sha256').update(drawn(await body({ addedDays: 5 })), 'latin1').digest('hex')).not.toBe(MAIN)
})

it('no days: byte for byte the same with the field left out, null or 0', async () => {
  const plain = await body({})
  expect(plain).not.toContain('Work Days Added')
  expect(await body({ addedDays: null })).toBe(plain)
  expect(await body({ addedDays: 0 })).toBe(plain)
})
it('days: printed once', async () => {
  const doc = await body({ addedDays: 5 })
  expect(doc.match(/Work Days Added/g)).toHaveLength(1)
})
