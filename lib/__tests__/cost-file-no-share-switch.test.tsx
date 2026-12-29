/** "Show to customer" is on ordinary files and never on a supplier's receipt or bill (job Files and Customer documents). */
import { render, screen, waitFor } from '@testing-library/react'

import CustomerDocumentsCard from '@/components/customer-file/CustomerDocumentsCard'
import JobFileWorkspaceCard from '@/components/ops/JobFileWorkspaceCard'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/' }))
jest.mock('@/lib/supabase/client', () => ({}))

const doc = (id: string, title: string, over = {}) => ({
  id, title, filename: `${id}.pdf`, category: 'misc', document_role: null, version: 1, status: 'active', is_protected: false, property_id: null,
  created_at: '2026-12-20T12:00:00Z', updated_at: '2026-12-20T12:00:00Z', shared_with_customer: false, ...over,
})
const DOCS = [doc('d1', 'Warranty'), doc('d2', 'Lumber receipt', { category: 'cost_attachment', cost_file: true, shared_with_customer: true })]

it('customer documents', () => {
  render(<CustomerDocumentsCard customerId="c1" initial={DOCS} canUpload properties={[]} portalOn />)
  expect(screen.getByText('Lumber receipt')).toBeInTheDocument()
  expect(screen.getAllByLabelText('Show to customer')).toHaveLength(1)
})

it('job files: the phone list and the table', async () => {
  global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/documents') ? { documents: DOCS, portal: { on: true, canShare: true } } : String(url).endsWith('/photos') ? { photos: [] } : { costLines: [], summary: { total: 0, lineCount: 0 } }) })) as never
  render(<JobFileWorkspaceCard jobId="j1" userRole="admin" />)
  await waitFor(() => expect(screen.getAllByText('Lumber receipt').length).toBe(2))
  const boxes = screen.getAllByLabelText('Show to customer')
  expect(boxes).toHaveLength(2) // the warranty, once in each layout
  for (const b of boxes) expect(b).not.toBeChecked()
  expect(screen.getByText('Never')).toBeInTheDocument()
})
