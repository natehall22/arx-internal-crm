/** @jest-environment node */
/**
 * Finalizing the same upload twice (one after the other, or two at once) answers the saved row and never removes its file; an insert that
 * really fails still removes its own upload. Real routes on an in-memory database; sign-in, the plan, access and storage are faked.
 */
import { createFakeDb } from '@/lib/test-helpers/fake-db'
import { FAKE_HEADS, clearFakeHeads } from '@/lib/test-helpers/storage-head-fake'

const mockState: { client: unknown; meet: (() => Promise<void>) | null } = { client: null, meet: null }
const mockProfile = { id: 'u1', org_id: 'o1', role: 'admin', custom_role_id: null, category_limit: null, is_super_admin: false }
const mockSetter = { ...mockProfile, id: 'u2', role: 'setter' }
let mockAs = mockProfile
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: mockAs.id }, profile: mockAs }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockState.client }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null, getOrgFeatures: async () => ({}) }))
jest.mock('@/lib/storage-head', () => {
  const { fakeStorageHead } = jest.requireActual('@/lib/test-helpers/storage-head-fake')
  return { ...fakeStorageHead, checkStoredUpload: async (...a: unknown[]) => { await mockState.meet?.(); return fakeStorageHead.checkStoredUpload(...a) } }
})
jest.mock('@/lib/inspection-report/server', () => ({ ...jest.requireActual('@/lib/inspection-report/server'), fetchReportForOrg: async () => ({ id: 'rep1' }), assertRepCanAccessReport: async () => ({ ok: true }) }))

import { POST as jobDoc } from '@/app/api/ops/jobs/[id]/documents/finalize/route'
import { POST as replace } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/finalize/route'
import { POST as cost } from '@/app/api/ops/jobs/[id]/cost-attachments/finalize/route'
import { POST as customerDoc } from '@/app/api/customers/[id]/documents/finalize/route'
import { POST as jobPhoto } from '@/app/api/ops/jobs/[id]/photos/finalize/route'
import { POST as reportPhoto } from '@/app/api/inspection-reports/[id]/photos/route'
import { finalizeJobPhotoUpload, finalizeVisitPhotoUpload } from '@/lib/job-photo-upload'

const ID = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const OLD = '00000000-0000-4000-8000-000000000003'
const json = (body: unknown) => new Request('http://x/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const PDF = new Uint8Array(Buffer.from('%PDF-1.7 paper'))
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])

let db: ReturnType<typeof createFakeDb>
let stored: Set<string>
/** Tables whose insert (or every read) fails. */
let failInsert: Set<string>
let failRead: Set<string>
let slowInsert: number

const tables = () => db.tables
const put = (path: string, head: Uint8Array = PDF) => { stored.add(path); FAKE_HEADS[path] = head }
/** Two calls both get as far as the file check before either saves. */
const twoMeet = () => {
  let n = 0
  let go = () => {}
  const both = new Promise<void>((r) => { go = r })
  mockState.meet = async () => { if (++n === 2) go(); await both }
}

beforeEach(() => {
  clearFakeHeads()
  mockAs = mockProfile
  mockState.meet = null
  failInsert = new Set(); failRead = new Set(); slowInsert = 0
  stored = new Set()
  db = createFakeDb({
    customers: [{ id: 'c1', org_id: 'o1', name: 'A' }],
    production_jobs: [{ id: 'j1', org_id: 'o1', customer_id: 'c1', status: 'scheduled' }],
    job_cost_lines: [{ id: 'line1', org_id: 'o1', job_id: 'j1' }],
    documents: [{ id: OLD, org_id: 'o1', job_id: 'j1', customer_id: 'c1', category: 'misc', title: 'Paper', filename: 'old.pdf', storage_path: 'o1/jobs/j1/documents/old.pdf', status: 'active', version: 1, is_protected: false, linked_record_type: null, linked_record_id: null, document_role: null, parent_document_id: null, deleted_at: null }],
    cost_attachments: [], photos: [], inspection_report_photos: [],
  })
  const real = db.client as unknown as { from: (t: string) => Record<string, unknown> }
  const no = (code: string) => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom', code } }).then(ok) }
    for (const m of ['select', 'eq', 'neq', 'is', 'limit', 'order', 'single', 'maybeSingle']) q[m] = () => q
    return q
  }
  mockState.client = {
    ...real,
    from: (t: string) => {
      const b = real.from(t)
      const insert = b.insert as (v: unknown) => Record<string, unknown>
      const select = b.select as (...a: unknown[]) => unknown
      b.insert = (v: unknown) => {
        if (failInsert.has(t)) return no('XX000')
        if (!slowInsert) return insert(v)
        return { select: () => ({ single: async () => { await new Promise((r) => setTimeout(r, slowInsert)); return (insert(v).select as () => { single: () => unknown })().single() } }) }
      }
      const plain = b.select
      b.select = (...a: unknown[]) => (failRead.has(t) && b.select !== plain ? no('XX001') : select(...a))
      return b
    },
    storage: {
      from: () => ({
        upload: async (p: string) => { stored.add(p); await mockState.meet?.(); return { error: null } },
        remove: async (ps: string[]) => { ps.forEach((p) => stored.delete(p)); return { error: null } },
        list: async (folder: string) => ({ data: Array.from(stored).filter((p) => p.startsWith(`${folder}/`)).map((p) => ({ name: p.slice(folder.length + 1), metadata: { size: 9, mimetype: 'application/pdf' } })), error: null }),
        createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://storage.test/${p}` }, error: null }),
      }),
    },
  }
})

const reportForm = () => {
  const f = new FormData()
  f.set('id', ID)
  f.set('file', new File([JPG], 'a.jpg', { type: 'image/jpeg' }))
  return new Request('http://x/api', { method: 'POST', body: f })
}

type Case = { name: string; table: string; path: string; head?: Uint8Array; call: () => Promise<Response>; id: (b: any) => string; failTable?: string }
const CASES: Case[] = [
  { name: 'job document', table: 'documents', path: `o1/jobs/j1/documents/${ID}_a.pdf`, call: () => jobDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'j1' } }), id: (b) => b.document.id },
  { name: 'new version', table: 'documents', path: `o1/jobs/j1/documents/${ID}_a.pdf`, call: () => replace(json({ newDocumentId: ID }), { params: { id: 'j1', documentId: OLD } }), id: (b) => b.document.id },
  { name: 'cost receipt', table: 'documents', path: `o1/jobs/j1/costs/${OTHER}_a.pdf`, call: () => cost(json({ attachmentId: OTHER, documentId: ID, job_cost_line_id: 'line1' }), { params: { id: 'j1' } }), id: (b) => b.attachment.document_id },
  { name: 'cost receipt, its link failing', failTable: 'cost_attachments', table: 'documents', path: `o1/jobs/j1/costs/${OTHER}_a.pdf`, call: () => cost(json({ attachmentId: OTHER, documentId: ID, job_cost_line_id: 'line1' }), { params: { id: 'j1' } }), id: (b) => b.document.id },
  { name: 'customer document', table: 'documents', path: `o1/customers/c1/documents/${ID}_a.pdf`, call: () => customerDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'c1' } }), id: (b) => b.id },
  { name: 'job photo', table: 'photos', path: `o1/jobs/j1/photos/${ID}_a.jpg`, head: JPG, call: () => jobPhoto(json({ photoId: ID }), { params: { id: 'j1' } }), id: (b) => b.photo.id },
  { name: 'report photo', table: 'inspection_report_photos', path: `o1/rep1/photos/${ID}.jpg`, head: JPG, call: () => reportPhoto(reportForm() as never, { params: { id: 'rep1' } }), id: (b) => b.photo.id },
]

describe.each(CASES)('$name', (c) => {
  const saved = () => tables()[c.table].filter((r) => r.storage_path === c.path)
  beforeEach(() => put(c.path, c.head))

  it('twice in a row: the same saved row, one row, the file stays', async () => {
    const first = await c.call()
    const second = await c.call()
    expect([first.ok, second.ok]).toEqual([true, true])
    expect([c.id(await first.json()), c.id(await second.json())]).toEqual([ID, ID])
    expect(saved()).toHaveLength(1)
    expect(stored.has(c.path)).toBe(true)
  })

  it('two at once: both answer the same row and the file stays', async () => {
    twoMeet()
    const both = await Promise.all([c.call(), c.call()])
    expect(both.map((r) => r.ok)).toEqual([true, true])
    expect(await Promise.all(both.map(async (r) => c.id(await r.json())))).toEqual([ID, ID])
    expect(saved()).toHaveLength(1)
    expect(stored.has(c.path)).toBe(true)
  })

  it('a save that really fails removes its own upload and leaves nothing listed', async () => {
    failInsert.add(c.failTable ?? c.table)
    const res = await c.call()
    expect(res.status).toBe(500)
    expect(stored.has(c.path)).toBe(false)
    expect(saved().filter((r) => !r.deleted_at)).toEqual([])
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
  })

  it('the save failed and nobody can say whether a row points to the file: it is kept', async () => {
    failInsert.add(c.failTable ?? c.table)
    const from = (mockState.client as { from: (t: string) => Record<string, unknown> }).from
    // Reads of the table work until the insert has failed.
    ;(mockState.client as { from: unknown }).from = (t: string) => {
      const b = from(t)
      const insert = b.insert as (v: unknown) => unknown
      b.insert = (v: unknown) => { if (failInsert.has(t)) failRead.add(t); return insert(v) }
      return b
    }
    const res = await c.call()
    expect(res.status).toBe(500)
    expect(failRead.size).toBe(1)
    expect(stored.has(c.path)).toBe(true)
  })
})

describe('a new version', () => {
  const path = `o1/jobs/j1/documents/${ID}_a.pdf`
  const call = (id = ID) => replace(json({ newDocumentId: id }), { params: { id: 'j1', documentId: OLD } })

  it('the second tap waits while the first is between its two saves', async () => {
    put(path)
    twoMeet()
    slowInsert = 400
    const both = await Promise.all([call(), call()])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(stored.has(path)).toBe(true)
    expect(tables().documents.filter((d) => d.status === 'active').map((d) => d.id)).toEqual([ID])
  })

  it('two different files at once: one wins, the other is refused and only its own upload goes', async () => {
    const other = `o1/jobs/j1/documents/${OTHER}_b.pdf`
    put(path); put(other)
    twoMeet()
    const both = await Promise.all([call(), call(OTHER)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    const kept = tables().documents.filter((d) => d.status === 'active')
    expect(kept).toHaveLength(1)
    expect(Array.from(stored)).toEqual([kept[0].storage_path])
  })

  it('an id already used for something else is refused and nothing changes', async () => {
    put(path)
    await jobDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'j1' } })
    expect((await call()).status).toBe(404)
    expect(stored.has(path)).toBe(true)
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
  })
})

it('a saved cost file is not handed to someone who may not see costs, and stays', async () => {
  const path = `o1/jobs/j1/documents/${ID}_bill.pdf`
  put(path)
  tables().documents.push({ id: ID, org_id: 'o1', job_id: 'j1', category: 'cost_attachment', storage_path: path, status: 'active', deleted_at: null, parent_document_id: OLD })
  mockAs = mockSetter
  const a = await jobDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'j1' } })
  const b = await replace(json({ newDocumentId: ID }), { params: { id: 'j1', documentId: OLD } })
  expect([a.status, b.status]).toEqual([400, 404])
  expect(JSON.stringify([await a.json(), await b.json()])).not.toContain('bill')
  expect(stored.has(path)).toBe(true)
})

it('a crew link naming an office PDF already on the job does not remove it (crews may add pictures only)', async () => {
  const path = `o1/jobs/j1/photos/${ID}_plan.pdf`
  put(path)
  tables().photos.push({ id: ID, org_id: 'o1', job_id: 'j1', storage_path: path })
  const r = await finalizeJobPhotoUpload(mockState.client as never, { orgId: 'o1', jobId: 'j1', photoId: ID, photoTag: 'front', mimeType: null, fileSize: null, uploadedBy: null })
  expect(r).toMatchObject({ photo: { id: ID } })
  expect(stored.has(path)).toBe(true)
})

it('a visit photo twice: one row, the file stays', async () => {
  const path = `o1/visits/v1/photos/${ID}_a.jpg`
  put(path, JPG)
  const go = () => finalizeVisitPhotoUpload(mockState.client as never, { orgId: 'o1', visitId: 'v1', photoId: ID, photoTag: 'visit', mimeType: null, fileSize: null, uploadedBy: null })
  twoMeet()
  for (const r of [...(await Promise.all([go(), go()])), await go()]) expect(r).toMatchObject({ photo: { id: ID } })
  expect(tables().photos).toHaveLength(1)
  expect(stored.has(path)).toBe(true)
})

it('a cost receipt whose first try died before the link: the retry finishes it', async () => {
  const path = `o1/jobs/j1/costs/${OTHER}_a.pdf`
  put(path)
  tables().documents.push({ id: ID, org_id: 'o1', job_id: 'j1', category: 'cost_attachment', storage_path: path, status: 'active', deleted_at: null })
  const res = await cost(json({ attachmentId: OTHER, documentId: ID, job_cost_line_id: 'line1' }), { params: { id: 'j1' } })
  expect(res.status).toBe(200)
  expect(tables().cost_attachments).toMatchObject([{ id: OTHER, document_id: ID }])
  expect(stored.has(path)).toBe(true)
})
