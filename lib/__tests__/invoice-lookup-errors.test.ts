/**
 * @jest-environment node
 */
// A refused job-invoice read (two keys to production_jobs made the unnamed embed ambiguous) read as "Invoice not found"
// everywhere. It now names the key, and a failed read throws instead of looking like a missing invoice.
import { findOrgInvoice } from '@/lib/invoices'
import { findPrintableInvoice } from '@/lib/invoice-document'

function client(answer: { data: unknown; error: unknown }, selects: string[] = []) {
  const chain: Record<string, unknown> = {}
  for (const m of ['from', 'eq', 'is']) chain[m] = () => chain
  chain.select = (s: string) => {
    selects.push(s)
    return chain
  }
  chain.maybeSingle = async () => answer
  return chain as never
}
const ambiguous = { data: null, error: { code: 'PGRST201', message: 'more than one relationship was found' } }
const ID = '11111111-1111-1111-1111-111111111111'

it('names the parent key and returns the invoice', async () => {
  const selects: string[] = []
  const row = { id: ID, job_id: 'j', status: 'sent', production_jobs: { org_id: 'o' } }
  await expect(findOrgInvoice(client({ data: row, error: null }, selects), ID, 'o')).resolves.toEqual({ id: ID, job_id: 'j', status: 'sent' })
  expect(selects[0]).toContain('production_jobs!job_invoices_job_id_fkey!inner')
})

it('throws on a failed read, by id and for printing', async () => {
  await expect(findOrgInvoice(client(ambiguous), ID, 'o')).rejects.toThrow('invoice lookup')
  await expect(findPrintableInvoice(client(ambiguous), 'o', ID)).rejects.toThrow('invoice lookup')
  await expect(findPrintableInvoice(client(ambiguous), 'o', 'INV-1')).rejects.toThrow('invoice lookup')
})
