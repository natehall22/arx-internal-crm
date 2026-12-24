/** @jest-environment node */
/**
 * A filed signed copy opens (2026-12-24): signed PDFs and certificates are in bucket `files`, uploads and photos in `project-files`.
 * The fake storage below holds each object in its real bucket only, so signing from the wrong one is a 404 as it is live.
 */
const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const signed = `org/${ORG}/signing/requests/r1_signed.pdf`
const upload = `${ORG}/customers/c1/documents/d2_notes.pdf`
const stored: Record<string, string[]> = { files: [signed, `org/${OTHER}/signing/requests/x_signed.pdf`], 'project-files': [upload] }
const asked: string[] = []
const mockAdmin = { storage: { from: (bucket: string) => ({ createSignedUrl: async (p: string) => { asked.push(`${bucket}:${p}`); return stored[bucket]?.includes(p) ? { data: { signedUrl: `https://storage.test/${bucket}/${p}` }, error: null } : { data: null, error: { message: 'Object not found' } } } }) } }
const mockAccess = { value: { read: true, documents: true } as object | null }
const mockDoc = { value: null as { id: string; storage_path: string } | null }
jest.mock('@/lib/threads/api', () => ({ threadAuth: async () => ({ admin: mockAdmin, viewer: { orgId: '11111111-1111-4111-8111-111111111111' } }) }))
jest.mock('@/lib/customer-file/customer-access', () => ({ resolveCustomerAccess: async () => mockAccess.value }))
jest.mock('@/lib/customer-documents', () => ({ findCustomerDocument: async () => mockDoc.value }))
jest.mock('@/lib/portal/api', () => ({ PORTAL_NO_STORE: {}, portalJson: (b: unknown, status: number) => Response.json(b, { status }), requirePortalApi: async () => ({ admin: mockAdmin, session: { orgId: '11111111-1111-4111-8111-111111111111', customerId: 'c1' } }) }))
const mockPortalFile = { value: null as { storagePath: string; filename: string } | null }
jest.mock('@/lib/portal/data', () => ({ findPortalFile: async () => mockPortalFile.value }))

import { GET as download } from '@/app/api/customers/[id]/documents/[documentId]/download/route'
import { GET as jobDownload } from '@/app/api/ops/jobs/[id]/documents/[documentId]/download/route'
import { GET as portal } from '@/app/api/portal/files/[kind]/[id]/route'
import { storedDocumentBucket } from '@/lib/files/stored-document'

const mockJobDoc = { value: null as object | null }
const mockChain: Record<string, unknown> = { single: async () => ({ data: mockJobDoc.value }) }
for (const m of ['select', 'eq', 'is']) mockChain[m] = () => mockChain
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: { org_id: '11111111-1111-4111-8111-111111111111' } }) }))
jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ ...mockAdmin, from: () => mockChain }) }))
const openJobDoc = (path: string) => { mockJobDoc.value = { id: 'd', storage_path: path }; return jobDownload(new Request('http://x'), { params: { id: 'j1', documentId: 'd' } }) }

const open = (path: string) => { mockDoc.value = { id: 'd', storage_path: path }; return download(new Request('http://x'), { params: { id: 'c1', documentId: 'd' } }) }
beforeEach(() => { asked.length = 0; mockAccess.value = { read: true, documents: true } })

it('which bucket', () => {
  for (const p of ['signing/requests/a.pdf', 'signing/contract/a.pdf', 'signing/change-order/a.pdf', 'contracts/a.pdf', 'change-orders/p/a.pdf', 'quotes/a.pdf']) expect(storedDocumentBucket(ORG, `org/${ORG}/${p}`)).toBe('files')
  for (const p of [upload, `${ORG}/jobs/j/photos/a.jpg`, `${ORG}/visits/v/photos/a.jpg`, `${ORG}/imports/a.pdf`]) expect(storedDocumentBucket(ORG, p)).toBe('project-files')
  for (const p of [
    `org/${OTHER}/signing/requests/a.pdf`, `org/${OTHER}/contracts/a.pdf`, `org/${ORG}x/contracts/a.pdf`, `ORG/${OTHER}/contracts/a.pdf`,
    `org/${ORG}/signing/requests/../../../${OTHER}/contracts/a.pdf`, `org/${ORG}/contracts/%2e%2e/a.pdf`, `org/${ORG}/contracts/./a.pdf`, `org/${ORG}/contracts//a.pdf`, `org/${ORG}/contracts/`, `/org/${ORG}/contracts/a.pdf`,
    `org/${ORG}/signing/uploads/a.pdf`, `org/${ORG}/signing/quote/photo.jpg`, `org/${ORG}/logo.png`, `org/${ORG}/contractsx/a.pdf`, `https://x.test/org/${ORG}/contracts/a.pdf`, '',
  ]) expect(storedDocumentBucket(ORG, p)).toBeNull()
  expect(storedDocumentBucket('', 'org//contracts/a.pdf')).toBeNull()
  // Another company's ordinary upload: staff can edit storage_path on their own rows.
  for (const p of [`${OTHER}/customers/c/documents/d.pdf`, `${ORG}x/customers/a.pdf`, `${ORG}/`, 'customers/a.pdf']) expect(storedDocumentBucket(ORG, p)).toBeNull()
})

it('staff: a filed signed copy and an ordinary upload both open, each from its own bucket', async () => {
  const a = await open(signed)
  expect([a.status, a.headers.get('location')]).toEqual([302, `https://storage.test/files/${signed}`])
  const b = await open(upload)
  expect([b.status, b.headers.get('location')]).toEqual([302, `https://storage.test/project-files/${upload}`])
})

it('staff: another company\'s path is a 404 and storage is never asked; permission is checked first', async () => {
  expect((await open(stored.files[1])).status).toBe(404)
  expect((await open(`${OTHER}/customers/c1/documents/d2.pdf`)).status).toBe(404)
  mockAccess.value = { read: true, documents: false }
  expect((await open(signed)).status).toBe(404)
  mockAccess.value = null
  expect((await open(signed)).status).toBe(404)
  expect(asked).toEqual([])
})

it('the customer\'s account page opens both too, never another company\'s', async () => {
  const get = (storagePath: string) => { mockPortalFile.value = { storagePath, filename: 'a' }; return portal(new Request('http://x'), { params: { kind: 'document', id: 'd' } }) }
  expect((await get(signed)).headers.get('location')).toBe(`https://storage.test/files/${signed}`)
  expect((await get(upload)).headers.get('location')).toBe(`https://storage.test/project-files/${upload}`)
  expect((await get(stored.files[1])).status).toBe(404)
})

it('the job page opens both, never another company\'s', async () => {
  expect((await openJobDoc(signed)).headers.get('location')).toBe(`https://storage.test/files/${signed}`)
  expect((await openJobDoc(upload)).headers.get('location')).toBe(`https://storage.test/project-files/${upload}`)
  asked.length = 0
  expect((await openJobDoc(`${OTHER}/customers/c1/documents/d2.pdf`)).status).toBe(404)
  expect(asked).toEqual([])
})
