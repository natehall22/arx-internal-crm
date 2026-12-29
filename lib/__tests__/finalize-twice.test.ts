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
jest.setTimeout(20_000)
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
import { POST as jobDocForm } from '@/app/api/ops/jobs/[id]/documents/route'
import { POST as replaceForm } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/route'
import { POST as costForm } from '@/app/api/ops/jobs/[id]/cost-attachments/route'
import { POST as register } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/register/route'
import { generateCompletionCertificateDocument } from '@/lib/completion-certificate'
import { groupDocumentVersions } from '@/lib/files/drawings'
import { UPLOAD_REMOVED } from '@/lib/files/finalize-once'
import { finalizeJobPhotoUpload, finalizeVisitPhotoUpload } from '@/lib/job-photo-upload'

const ID = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const OLD = '00000000-0000-4000-8000-000000000003'
const json = (body: unknown) => new Request('http://x/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const PDF = new Uint8Array(Buffer.from('%PDF-1.7 paper'))
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])

let db: ReturnType<typeof createFakeDb>
let stored: Set<string>
/** Tables whose insert fails with this code; `lands` = the row is written that many ms later all the same (its answer was lost). */
let failInsert: Map<string, { code: string; lands?: number }>
/** Tables whose every read fails. */
let failRead: Set<string>
let slowInsert: number
/** The next "old version is replaced" write is made; then its answer is lost, or the database is unreachable from there on. */
let afterMark: 'answer lost' | 'database down' | null
let down: boolean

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
  failInsert = new Map(); failRead = new Set(); slowInsert = 0; afterMark = null; down = false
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
    for (const m of ['select', 'eq', 'neq', 'is', 'limit', 'order', 'in', 'insert', 'update', 'single', 'maybeSingle']) q[m] = () => q
    return q
  }
  mockState.client = {
    ...real,
    from: (t: string) => {
      if (down && t === 'documents') return no('')
      const b = real.from(t)
      const update = b.update as (v: Record<string, unknown>) => Record<string, unknown>
      b.update = (v: Record<string, unknown>) => {
        const q = update(v)
        if (t !== 'documents' || v.status !== 'superseded' || !afterMark) return q
        const how = afterMark
        afterMark = null
        const then = q.then as (ok: (x: unknown) => unknown) => Promise<unknown>
        q.then = (ok: (x: unknown) => unknown, bad?: (e: unknown) => unknown) => then((x) => { if (how === 'database down') down = true; return how === 'answer lost' ? { data: null, error: { message: 'fetch failed', code: '' } } : x }).then(ok, bad)
        return q
      }
      const insert = b.insert as (v: unknown) => Record<string, unknown>
      const select = b.select as (...a: unknown[]) => unknown
      b.insert = (v: unknown) => {
        const fail = failInsert.get(t)
        if (fail) {
          if (fail.lands != null) setTimeout(() => void (insert(v) as unknown as PromiseLike<unknown>).then(() => undefined), fail.lands)
          return no(fail.code)
        }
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
        createSignedUploadUrl: async () => ({ data: { token: 't' }, error: null }),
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

  const fails = (code: string, lands?: number) => failInsert.set(c.failTable ?? c.table, { code, lands })
  const listed = () => saved().filter((x) => !x.deleted_at)

  it('a save the database refuses leaves nothing listed; the upload goes unless a row still points to it', async () => {
    fails('23514')
    expect((await c.call()).status).toBe(500)
    expect(listed()).toEqual([])
    expect(stored.has(c.path)).toBe(!!c.failTable)
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
  })

  it.each(['57014', '55P03', '08006', '', 'PGRST003'])('error "%s" says nothing about the row: the file stays and the retry saves it', async (code) => {
    fails(code)
    expect((await c.call()).ok).toBe(false)
    expect(stored.has(c.path)).toBe(true)
    if (c.failTable) expect(listed()).toHaveLength(1)
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
    failInsert.clear()
    const again = await c.call()
    expect(again.ok).toBe(true)
    expect(c.id(await again.json())).toBe(ID)
    expect(listed()).toHaveLength(1)
  })

  it('the answer was lost and the row lands 50 ms later: the file is there, and a retry answers it', async () => {
    fails('', 50)
    await c.call()
    await new Promise((r) => setTimeout(r, 80))
    failInsert.clear()
    expect(stored.has(c.path)).toBe(true)
    expect(listed()).toHaveLength(1)
    const again = await c.call()
    expect(c.id(await again.json())).toBe(ID)
    if (c.name === 'new version') expect(tables().documents.filter((d) => d.status === 'active').map((d) => d.id)).toEqual([ID])
  })

  it('the save failed and nobody can say whether a row points to the file: it is kept', async () => {
    fails('23514')
    const from = (mockState.client as { from: (t: string) => Record<string, unknown> }).from
    // Reads of the table work until the insert has failed.
    ;(mockState.client as { from: unknown }).from = (t: string) => {
      const b = from(t)
      const insert = b.insert as (v: unknown) => unknown
      b.insert = (v: unknown) => { if (failInsert.has(t)) failRead.add(t); return insert(v) }
      return b
    }
    expect((await c.call()).ok).toBe(false)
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

  it('two different files at once: one wins, the other is refused; both files stay (a twin may still be saving the other)', async () => {
    const other = `o1/jobs/j1/documents/${OTHER}_b.pdf`
    put(path); put(other)
    twoMeet()
    const both = await Promise.all([call(), call(OTHER)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    const kept = tables().documents.filter((d) => d.status === 'active')
    expect(kept).toHaveLength(1)
    expect(Array.from(stored).sort()).toEqual([other, path].sort())
    expect(await both.find((r) => r.status === 409)!.json()).toEqual({ error: 'A newer version was just uploaded. Refresh to see it.' })
  })

  it('a statement timeout with the twin 100 ms behind: one current version, its file kept', async () => {
    put(path)
    failInsert.set('documents', { code: '57014', lands: 100 })
    const res = await call()
    expect(res.status).toBe(200)
    expect((await res.json()).document.id).toBe(ID)
    expect(stored.has(path)).toBe(true)
    expect(tables().documents.filter((d) => d.status === 'active').map((d) => d.id)).toEqual([ID])
  })

  it('the row lands after everyone stopped looking: the next call puts the old version back under it', async () => {
    put(path)
    failInsert.set('documents', { code: '', lands: 2600 })
    expect((await call()).status).toBe(503)
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
    await new Promise((r) => setTimeout(r, 900))
    failInsert.clear()
    expect((await call()).status).toBe(200)
    expect(tables().documents.filter((d) => d.status === 'active').map((d) => d.id)).toEqual([ID])
    expect(stored.has(path)).toBe(true)
  })

  it('the old version is taken but no newer one is there: "try again", never "a newer version"; a leftover child costs no file', async () => {
    put(path)
    tables().documents.push({ id: OTHER, org_id: 'o1', job_id: 'j1', category: 'misc', storage_path: 'o1/jobs/j1/documents/left.pdf', status: 'archived', deleted_at: '2026-12-01', parent_document_id: OLD })
    // Marked replaced by someone between this call's read and its own mark.
    mockState.meet = async () => { tables().documents.find((d) => d.id === OLD)!.status = 'superseded' }
    const res = await call()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/Try again/)
    expect(stored.has(path)).toBe(true)
  })

  it('an id already used for something else is refused and nothing changes', async () => {
    put(path)
    await jobDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'j1' } })
    expect((await call()).status).toBe(404)
    expect(stored.has(path)).toBe(true)
    expect(tables().documents.find((d) => d.id === OLD)!.status).toBe('active')
  })
})

describe('the old version was marked replaced and nothing was saved after it', () => {
  const path = (id: string) => `o1/jobs/j1/documents/${id}_a.pdf`
  const at = { params: { id: 'j1', documentId: OLD } }
  const finish = (id: string) => replace(json({ newDocumentId: id }), at)
  const old = () => tables().documents.find((d) => d.id === OLD)!
  const current = () => tables().documents.filter((d) => d.status === 'active').map((d) => d.id)
  /** What the web page does: always from the start, with a new id. */
  const newFile = async () => {
    const reg = await register(json({ filename: 'b.pdf' }), at)
    expect(reg.status).toBe(200)
    const { newDocumentId, storagePath } = await reg.json()
    put(storagePath)
    return newDocumentId as string
  }

  for (const how of ['answer lost', 'database down'] as const) {
    const breakIt = async () => {
      put(path(ID))
      afterMark = how
      expect((await finish(ID)).ok).toBe(false)
      down = false
      expect([old().status, current(), stored.has(path(ID))]).toEqual(['superseded', [], true])
    }
    it(`${how}: the same upload again saves it`, async () => {
      await breakIt()
      expect((await finish(ID)).status).toBe(200)
      expect(current()).toEqual([ID])
      expect(old().status).toBe('superseded')
    })
    it(`${how}: a new file from the start saves it`, async () => {
      await breakIt()
      const id = await newFile()
      expect((await finish(id)).status).toBe(200)
      expect(current()).toEqual([id])
      expect(tables().documents.find((d) => d.id === id)).toMatchObject({ parent_document_id: OLD, version: 2 })
    })
    it(`${how}: the one-request upload too`, async () => {
      await breakIt()
      const f = new FormData()
      f.set('file', new File([PDF.slice()], 'c.pdf', { type: 'application/pdf' }))
      expect((await replaceForm(new Request('http://x/api', { method: 'POST', body: f }), at)).status).toBe(200)
      expect(current()).toHaveLength(1)
      expect(old().status).toBe('superseded')
    })
  }

  it('two people start over at once: one current version at the end', async () => {
    old().status = 'superseded'
    const [a, b] = await Promise.all([newFile(), newFile()])
    twoMeet()
    const done = await Promise.all([finish(a), finish(b)])
    expect(done.map((x) => x.status).sort()).toEqual([200, 409])
    expect(current()).toHaveLength(1)
    expect(current()).not.toContain(OLD)
  })

  it.each([0, 300])('two uploads bring it back inside their own save (each save taking %i ms): one current version, the other in its history', async (ms) => {
    old().status = 'superseded'
    put(path(ID)); put(path(OTHER))
    slowInsert = ms
    const done = await Promise.all([finish(ID), finish(OTHER)])
    expect(done.some((x) => x.ok)).toBe(true)
    expect(current()).toHaveLength(1)
    expect(current()).not.toContain(OLD)
  })

  it('a save so slow that someone else brought the old one back and replaced it: still one current version', async () => {
    put(path(ID)); put(path(OTHER))
    slowInsert = 3000
    const slow = finish(ID)
    await new Promise((x) => setTimeout(x, 50))
    slowInsert = 0
    expect((await finish(OTHER)).status).toBe(200)
    expect(current()).toEqual([OTHER])
    await slow
    expect(current()).toHaveLength(1)
    const docs = tables().documents as never as Parameters<typeof groupDocumentVersions>[0]
    // One file in the list, the other two under its History.
    expect(groupDocumentVersions(docs).map((g) => g.history.length)).toEqual([2])
    // Sending either upload again answers it and changes nothing.
    for (const id of [ID, OTHER]) expect((await finish(id)).status).toBe(200)
    expect(current()).toHaveLength(1)
  })

  it('refused after someone else saved one: the old version does not come back beside it', async () => {
    put(path(ID))
    mockState.meet = async () => {}
    failInsert.set('documents', { code: '23514' })
    const from = (mockState.client as { from: (t: string) => Record<string, unknown> }).from
    ;(mockState.client as { from: unknown }).from = (t: string) => {
      const b = from(t)
      const insert = b.insert as (v: unknown) => unknown
      b.insert = (v: unknown) => { tables().documents.push({ ...old(), id: OTHER, status: 'active', storage_path: path(OTHER), parent_document_id: OLD, version: 2 }); return insert(v) }
      return b
    }
    expect((await finish(ID)).ok).toBe(false)
    expect(current()).toEqual([OTHER])
  })

  it('one that really was replaced stays replaced, even when its next version was replaced in turn', async () => {
    old().status = 'superseded'
    tables().documents.push({ ...old(), id: ID, status: 'superseded', version: 2, parent_document_id: OLD }, { ...old(), id: OTHER, status: 'active', version: 3, parent_document_id: ID })
    expect((await register(json({ filename: 'b.pdf' }), at)).status).toBe(404)
    expect(current()).toEqual([OTHER])
  })

  it('its next version was removed: it can be replaced again', async () => {
    old().status = 'superseded'
    tables().documents.push({ ...old(), id: OTHER, status: 'archived', version: 2, parent_document_id: OLD, deleted_at: '2026-12-01' })
    const id = await newFile()
    expect((await finish(id)).status).toBe(200)
    expect(current()).toEqual([id])
  })

  it('nobody brings back what they may not replace: a cost file (404), a protected file (403)', async () => {
    mockAs = mockSetter
    Object.assign(old(), { status: 'superseded', category: 'cost_attachment' })
    expect((await register(json({ filename: 'b.pdf' }), at)).status).toBe(404)
    Object.assign(old(), { category: 'misc', is_protected: true })
    expect((await register(json({ filename: 'b.pdf' }), at)).status).toBe(403)
    expect(old().status).toBe('superseded')
  })
})

it('a completion certificate whose save is unclear keeps its file; a refused one goes', async () => {
  const make = () => generateCompletionCertificateDocument(mockState.client as never, { orgId: 'o1', jobId: 'j1', uploadedBy: 'u1', force: true })
  failInsert.set('documents', { code: '57014' })
  await expect(make()).rejects.toThrow('boom')
  expect(stored.size).toBe(1)
  stored.clear()
  failInsert.set('documents', { code: '23514' })
  await expect(make()).rejects.toThrow('boom')
  expect(stored.size).toBe(0)
})

describe('a file taken off the list since', () => {
  const gone = { org_id: 'o1', status: 'archived', deleted_at: '2026-12-29' }
  it.each([
    ['job document', () => `o1/jobs/j1/documents/${ID}_a.pdf`, 'j1', () => jobDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'j1' } })],
    ['customer document', () => `o1/customers/c1/documents/${ID}_a.pdf`, null, () => customerDoc(json({ documentId: ID, category: 'misc' }), { params: { id: 'c1' } })],
    ['cost receipt', () => `o1/jobs/j1/costs/${OTHER}_a.pdf`, 'j1', () => cost(json({ attachmentId: OTHER, documentId: ID, job_cost_line_id: 'line1' }), { params: { id: 'j1' } })],
  ])('%s: 409 with the same words, nothing written, the file stays', async (_n, path, job_id, go) => {
    put(path())
    tables().documents.push({ ...gone, id: ID, job_id, customer_id: 'c1', category: 'misc', storage_path: path() })
    const res = await go()
    expect([res.status, await res.json()]).toEqual([409, { error: UPLOAD_REMOVED }])
    expect(stored.has(path())).toBe(true)
    expect(db.writes).toEqual([])
  })
})

it('the cost line refuses the link, but the receipt was saved by an earlier try: it stays listed', async () => {
  const path = `o1/jobs/j1/costs/${OTHER}_a.pdf`
  put(path)
  tables().documents.push({ id: ID, org_id: 'o1', job_id: 'j1', category: 'cost_attachment', storage_path: path, status: 'active', deleted_at: null })
  failInsert.set('cost_attachments', { code: '23503' })
  expect((await cost(json({ attachmentId: OTHER, documentId: ID, job_cost_line_id: 'line1' }), { params: { id: 'j1' } })).status).toBe(500)
  expect(tables().documents.find((d) => d.id === ID)).toMatchObject({ status: 'active', deleted_at: null })
  expect(stored.has(path)).toBe(true)
})

describe('the older one-request uploads keep the same rule', () => {
  const form = (fields: Record<string, string> = {}) => {
    const f = new FormData()
    f.set('file', new File([PDF.slice()], 'a.pdf', { type: 'application/pdf' }))
    for (const [k, v] of Object.entries(fields)) f.set(k, v)
    return new Request('http://x/api', { method: 'POST', body: f })
  }
  const WAYS: Array<[string, string, () => Promise<Response>]> = [
    ['job document', 'documents', () => jobDocForm(form(), { params: { id: 'j1' } })],
    ['new version', 'documents', () => replaceForm(form(), { params: { id: 'j1', documentId: OLD } })],
    ['cost receipt', 'documents', () => costForm(form({ job_cost_line_id: 'line1' }), { params: { id: 'j1' } })],
    ['cost receipt, its link', 'cost_attachments', () => costForm(form({ job_cost_line_id: 'line1' }), { params: { id: 'j1' } })],
  ]
  it.each(WAYS)('%s: refused = cleaned up; unclear = the file stays', async (_n, table, go) => {
    failInsert.set(table, { code: '23514' })
    expect((await go()).ok).toBe(false)
    expect(stored.size).toBe(table === 'documents' ? 0 : 1)
    expect(tables().documents.filter((d) => !d.deleted_at).map((d) => [d.id, d.status])).toEqual([[OLD, 'active']])
    stored.clear()
    failInsert.set(table, { code: '57014' })
    expect((await go()).ok).toBe(false)
    expect(stored.size).toBe(1)
    failInsert.clear()
    expect((await go()).ok).toBe(true)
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
