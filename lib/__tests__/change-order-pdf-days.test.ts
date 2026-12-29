/** @jest-environment node */
/** Added days print only when filled in; a change order without them is the very same document as before. */
import { generateChangeOrderPdf } from '@/lib/contracts/generateChangeOrderPdf'
import type { DocumentBrand } from '@/lib/org-brand'

const brand = { name: 'Test Homes', legalNameUpper: 'TEST HOMES', addressLine: '1 Main', phone: '555', email: 'a@b.test' } as unknown as DocumentBrand
const data = { coNumber: 'CO-001', date: '2026-12-28T15:00:00Z', customerName: 'Hart', projectAddress: '1 Oak', originalAmount: 100, updatedTotal: 200, updatedRemaining: 200, description: 'Deck', customerPrintName: 'Hart', customerSignature: '', repName: 'Rep', repSignature: '', originalContractDate: null }
const body = async (extra: object) => (await generateChangeOrderPdf({ ...data, ...extra }, brand)).toString('latin1').replace(/\/(CreationDate|ID)[^\n]*/g, '')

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
