/** @jest-environment node */
/**
 * Supplier cost files (documents.category 'cost_attachment') only reach people who may see job costs, and only people who may add a cost
 * may add one. The real routes with the real permission resolver on an in-memory database; only sign-in, the plan and storage are faked.
 */
import { FAKE_HEADS, clearFakeHeads } from '@/lib/test-helpers/storage-head-fake'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const mockState: { profile: Record<string, unknown>; client: unknown } = { profile: {}, client: null }
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: mockState.profile.id }, profile: mockState.profile }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockState.client }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => true, orgFeatureOffResponse: async () => null, getOrgFeatures: async () => ({}) }))
jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)

import { GET as listDocs, POST as postDoc } from '@/app/api/ops/jobs/[id]/documents/route'
import { POST as finalizeDoc } from '@/app/api/ops/jobs/[id]/documents/finalize/route'
import { GET as openDoc } from '@/app/api/ops/jobs/[id]/documents/[documentId]/download/route'
import { POST as replaceDoc } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/route'
import { POST as replaceRegister } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/register/route'
import { POST as replaceFinalize } from '@/app/api/ops/jobs/[id]/documents/[documentId]/replace/finalize/route'
import { POST as costPost } from '@/app/api/ops/jobs/[id]/cost-attachments/route'
import { POST as costRegister } from '@/app/api/ops/jobs/[id]/cost-attachments/register/route'
import { POST as costFinalize } from '@/app/api/ops/jobs/[id]/cost-attachments/finalize/route'
import { GET as customerDocs } from '@/app/api/customers/[id]/documents/route'
import { GET as openCustomerDoc } from '@/app/api/customers/[id]/documents/[documentId]/download/route'
import { GET as openPhoto } from '@/app/api/ops/jobs/[id]/photos/[photoId]/download/route'
import { loadCustomerVisitPhotos } from '@/lib/customer-visit-photos'
import { getExistingCompletionCertificate } from '@/lib/completion-certificate'
import { PATCH as share } from '@/app/api/portal-sharing/route'

const ORG = 'o1'
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const COST = U(1), MISC = U(2), RELABELED = U(3), OLD_COST = U(4), ORPHAN = U(5), CUST_DOC = U(6)
const NEW_DOC = U(7), NEW_ATT = U(8)

type Who = { id: string; org_id: string; role: string; custom_role_id: string | null; category_limit: string[] | null; is_super_admin: boolean }
const who = (id: string, role: string, over: Partial<Who> = {}): Who => ({ id, org_id: ORG, role, custom_role_id: null, category_limit: null, is_super_admin: false, ...over })

/** sees = opens cost files (whoever is shown a cost amount for the job); adds = attaches and replaces them (whoever works its orders and bills). */
const PEOPLE: Array<{ name: string; p: Who; sees: boolean; adds: boolean }> = [
  { name: 'setter', p: who('setter', 'setter'), sees: false, adds: false },
  { name: 'setter granted every money permission', p: who('setter-granted', 'setter'), sees: false, adds: false },
  { name: 'canvasser', p: who('canvasser', 'canvasser'), sees: false, adds: false },
  { name: 'inside sales', p: who('inside', 'inside_sales'), sees: false, adds: false },
  { name: 'field tech', p: who('tech', 'field_tech'), sees: false, adds: false },
  { name: 'closer who sold it', p: who('closer', 'closer'), sees: false, adds: false },
  { name: 'closer who sold it, with the job board', p: who('closer-board', 'closer'), sees: false, adds: false },
  { name: 'closer who sold it, given job costs by the owner', p: who('closer-costs', 'closer'), sees: true, adds: false },
  { name: 'sales manager', p: who('mgr', 'sales_manager'), sees: false, adds: false },
  { name: 'regional manager', p: who('regional', 'regional_manager'), sees: false, adds: false },
  { name: 'operations with money switched off', p: who('ops-off', 'operations'), sees: false, adds: false },
  { name: 'closer who sold it, given jobs and their orders to edit', p: who('closer-edit', 'closer'), sees: true, adds: true },
  { name: 'closer who sold it, with the job board and company financials', p: who('closer-fin', 'closer'), sees: false, adds: false },
  { name: 'office person who edits jobs (sees orders and vendor bills)', p: who('edits', 'custom', { custom_role_id: 'r-edits' }), sees: true, adds: true },
  { name: 'office person with money switched off', p: who('edits-off', 'custom', { custom_role_id: 'r-edits' }), sees: false, adds: false },
  { name: 'person with company financials (Job Profit Tracker)', p: who('profit', 'custom', { custom_role_id: 'r-profit' }), sees: true, adds: false },
  { name: 'person with only the job board', p: who('board', 'custom', { custom_role_id: 'r-board' }), sees: false, adds: false },
  { name: 'operations limited to roofing work', p: who('ops-roof', 'operations', { category_limit: ['roofing'] }), sees: true, adds: true },
  { name: 'office manager (records costs)', p: who('office', 'custom', { custom_role_id: 'r-office' }), sees: true, adds: true },
  { name: 'accounting', p: who('books', 'custom', { custom_role_id: 'r-books' }), sees: true, adds: true },
  { name: 'operations', p: who('ops', 'operations'), sees: true, adds: true },
  { name: 'admin', p: who('admin', 'admin'), sees: true, adds: true },
  { name: 'owner', p: who('owner', 'owner'), sees: true, adds: true },
]
const outsider = who('admin-b', 'admin', { org_id: 'o2' })

const grant = (user_id: string, name: string) => ({ user_id, permission: { name } })
const rolePerm = (role_id: string, name: string) => ({ role_id, permission: { name } })
const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id, org_id: ORG, job_id: 'j1', customer_id: 'c1', category: 'misc', title: null, filename: `${id}.pdf`, storage_path: `${ORG}/jobs/j1/documents/${id}_a.pdf`, status: 'active', version: 1,
  is_protected: false, parent_document_id: null, linked_record_type: null, linked_record_id: null, document_role: null, deleted_at: null, shared_with_customer: false, updated_at: '2026-12-20', created_at: '2026-12-20', ...over,
})

let db: ReturnType<typeof createFakeDb>
let removed: string[]
let stored: Record<string, true>

function world(soldBy: string) {
  db = createFakeDb({
    customers: [{ id: 'c1', org_id: ORG, name: 'Customer', category: 'roofing' }],
    production_jobs: [{ id: 'j1', org_id: ORG, customer_id: 'c1', project_id: null, salesperson_id: soldBy, job_type: 'roofing', status: 'scheduled' }],
    job_cost_lines: [{ id: 'line1', org_id: ORG, job_id: 'j1' }],
    custom_roles: [{ id: 'r-books', org_id: ORG, name: 'bookkeeper', display_name: 'Bookkeeper' }, { id: 'r-office', org_id: ORG, name: 'office_manager', display_name: 'Office Manager' }, { id: 'r-edits', org_id: ORG, name: 'office', display_name: 'Office' }, { id: 'r-profit', org_id: ORG, name: 'numbers', display_name: 'Numbers' }, { id: 'r-board', org_id: ORG, name: 'board', display_name: 'Board' }],
    role_permissions: [
      ...['money:record', 'reports:financials', 'jobs:view', 'jobs:financials:view', 'customers:view'].map((n) => rolePerm('r-books', n)),
      ...['money:record', 'jobs:view', 'jobs:edit', 'customers:view', 'customers:edit'].map((n) => rolePerm('r-office', n)),
      ...['jobs:view', 'jobs:edit', 'customers:view', 'customers:edit'].map((n) => rolePerm('r-edits', n)),
      ...['reports:financials', 'jobs:view', 'customers:view'].map((n) => rolePerm('r-profit', n)),
      rolePerm('r-board', 'jobs:view'),
    ],
    user_permissions: [
      ...['jobs:view', 'jobs:financials:view', 'money:record', 'admin:full'].map((n) => grant('setter-granted', n)),
      grant('closer-board', 'jobs:view'), grant('closer-costs', 'jobs:view'), grant('closer-costs', 'jobs:financials:view'),
      grant('closer-edit', 'jobs:view'), grant('closer-edit', 'jobs:edit'), grant('closer-fin', 'jobs:view'), grant('closer-fin', 'reports:financials'),
    ],
    permission_denials: [{ user_id: 'ops-off', permission_name: 'money:record' }, { user_id: 'edits-off', permission_name: 'money:record' }],
    documents: [
      doc(MISC),
      doc(COST, { category: 'cost_attachment', storage_path: `${ORG}/jobs/j1/costs/${COST}_abc.pdf` }),
      // Replaced: its new version was filed in the documents folder; the category is what says it is a cost.
      doc(OLD_COST, { category: 'cost_attachment', status: 'superseded' }),
      // Someone changed the label: the stored path still says what it is.
      doc(RELABELED, { category: 'misc', storage_path: `${ORG}/jobs/j1/costs/${RELABELED}_abc.pdf` }),
      doc(CUST_DOC, { job_id: null, storage_path: `${ORG}/customers/c1/documents/${CUST_DOC}_a.pdf` }),
      // Its job was deleted (documents.job_id goes null): it is now among the customer's own documents.
      doc(ORPHAN, { job_id: null, category: 'cost_attachment', storage_path: `${ORG}/jobs/gone/costs/${ORPHAN}_abc.pdf` }),
    ],
    cost_attachments: [],
  })
  removed = []
  stored = {}
  Object.assign(db.client as object, {
    storage: {
      from: () => ({
        upload: async (p: string) => { stored[p] = true; return { error: null } },
        remove: async (ps: string[]) => { removed.push(...ps); return { error: null } },
        list: async (folder: string) => ({ data: Object.keys(stored).filter((p) => p.startsWith(`${folder}/`)).map((p) => ({ name: p.slice(folder.length + 1), metadata: { size: 9, mimetype: 'application/pdf' } })), error: null }),
        createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://storage.test/${p}` }, error: null }),
        createSignedUploadUrl: async () => ({ data: { token: 't' }, error: null }),
      }),
    },
  })
  mockState.client = db.client
}
const as = (p: Who) => { world(p.id); mockState.profile = p }
const put = (path: string) => { stored[path] = true; FAKE_HEADS[path] = new Uint8Array(Buffer.from('%PDF-1.7 bill')) }

const job = { params: { id: 'j1' } }
const at = (documentId: string) => ({ params: { id: 'j1', documentId } })
const json = (body: unknown, method = 'POST') => new Request('http://x/api', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const form = (fields: Record<string, string>) => {
  const f = new FormData()
  f.set('file', new File(['%PDF-1.7'], 'bill.pdf', { type: 'application/pdf' }))
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  return new Request('http://x/api', { method: 'POST', body: f })
}
const get = () => new Request('http://x/api')
const ids = async (res: Response) => ((await res.json()).documents as Array<{ id: string }>).map((d) => d.id).sort()

beforeEach(() => clearFakeHeads())

describe.each(PEOPLE)('$name', ({ p, sees, adds }) => {
  beforeEach(() => as(p))
  const refused = sees ? 403 : 404

  it('the job file list', async () => {
    const res = await listDocs(get(), job)
    expect(res.status).toBe(200)
    expect(await ids(res)).toEqual(sees ? [COST, MISC, RELABELED, OLD_COST].sort() : [MISC])
  })

  it('opening one: every other file still opens', async () => {
    expect((await openDoc(get(), at(MISC))).status).toBe(307)
    for (const id of [COST, OLD_COST, RELABELED]) {
      const res = await openDoc(get(), at(id))
      expect(res.status).toBe(sees ? 307 : 404)
      // The very answer a made-up id gets.
      if (!sees) expect(await res.json()).toEqual(await (await openDoc(get(), at(U(99)))).json())
    }
  })

  it('attaching to a cost line: all three routes', async () => {
    expect((await costPost(form({ job_cost_line_id: 'line1' }), job)).status).toBe(adds ? 200 : 403)
    expect((await costRegister(json({ filename: 'bill.pdf', job_cost_line_id: 'line1' }), job)).status).toBe(adds ? 200 : 403)
    put(`${ORG}/jobs/j1/costs/${NEW_ATT}_bill.pdf`)
    expect((await costFinalize(json({ attachmentId: NEW_ATT, documentId: NEW_DOC, job_cost_line_id: 'line1' }), job)).status).toBe(adds ? 200 : 403)
    expect(db.tables.cost_attachments).toHaveLength(adds ? 2 : 0)
    if (!adds) { expect(db.writes).toEqual([]); expect(removed).toEqual([]) }
  })

  it('the general upload cannot file one either; ordinary files still upload', async () => {
    expect((await postDoc(form({ category: 'cost_attachment' }), job)).status).toBe(adds ? 200 : 403)
    put(`${ORG}/jobs/j1/documents/${NEW_DOC}_bill.pdf`)
    expect((await finalizeDoc(json({ documentId: NEW_DOC, category: 'cost_attachment' }), job)).status).toBe(adds ? 200 : 403)
    if (!adds) expect(db.writes).toEqual([])
    expect((await postDoc(form({ category: 'misc' }), job)).status).toBe(200)
  })

  it('replacing one: all three routes, and the new version is still a cost file', async () => {
    const want = adds ? 200 : refused
    expect((await replaceRegister(json({ filename: 'b.pdf' }), at(COST))).status).toBe(want)
    expect((await replaceDoc(form({ category: 'misc' }), at(COST))).status).toBe(want)
    put(`${ORG}/jobs/j1/documents/${NEW_DOC}_b.pdf`)
    expect((await replaceFinalize(json({ newDocumentId: NEW_DOC, category: 'misc' }), at(RELABELED))).status).toBe(want)
    if (!adds) return expect(db.writes).toEqual([])
    for (const id of [COST, RELABELED]) expect(db.tables.documents.find((d) => d.parent_document_id === id)!.category).toBe('cost_attachment')
    expect((await replaceDoc(form({}), at(MISC))).status).toBe(200)
  })

  it('nobody can show one to the customer; whoever sees costs can turn an old yes off; other files are shared as before', async () => {
    const mark = (id: string) => db.tables.documents.find((d) => d.id === id)!.shared_with_customer
    const may = sees && !p.role.startsWith('closer')
    for (const id of [COST, RELABELED, ORPHAN]) {
      const res = await share(json({ id, shared: true }, 'PATCH'))
      expect([404, 409]).toContain(res.status)
      if (may && id !== ORPHAN) expect([res.status, (await res.json()).error]).toEqual([409, 'A supplier receipt or bill is never shown to a customer.'])
      expect(mark(id)).toBe(false)
    }
    db.tables.documents.find((d) => d.id === COST)!.shared_with_customer = true
    expect((await share(json({ id: COST, shared: false }, 'PATCH'))).status).toBe(may ? 200 : 404)
    expect(mark(COST)).toBe(!may)
    const other = await share(json({ id: MISC, shared: true }, 'PATCH'))
    expect(mark(MISC)).toBe(other.status === 200)
    if (may) expect(other.status).toBe(200)
  })

  it('a deleted job’s cost file among the customer’s documents', async () => {
    const list = await customerDocs(get(), { params: { id: 'c1' } })
    const open = await openCustomerDoc(get(), { params: { id: 'c1', documentId: ORPHAN } })
    // No one job says whose it is: never a closer, nor a person limited to some work.
    const all = sees && p.role !== 'closer' && !p.category_limit
    if (list.status !== 200) return expect([list.status, open.status]).toEqual([404, 404]) // no customer documents for this role at all
    expect(await ids(list)).toEqual(all ? [ORPHAN, CUST_DOC].sort() : [CUST_DOC])
    expect(open.status).toBe(all ? 302 : 404)
    expect((await openCustomerDoc(get(), { params: { id: 'c1', documentId: CUST_DOC } })).status).toBe(302)
  })
})

describe('another company', () => {
  beforeEach(() => as(outsider))
  it('an admin elsewhere reaches nothing on this job', async () => {
    expect((await listDocs(get(), job)).status).toBe(404)
    for (const id of [COST, MISC]) expect((await openDoc(get(), at(id))).status).toBe(404)
    expect((await costPost(form({ job_cost_line_id: 'line1' }), job)).status).toBe(404)
    expect((await costRegister(json({ filename: 'b.pdf', job_cost_line_id: 'line1' }), job)).status).toBe(404)
    expect((await costFinalize(json({ attachmentId: NEW_ATT, documentId: NEW_DOC, job_cost_line_id: 'line1' }), job)).status).toBe(404)
    expect((await replaceDoc(form({}), at(COST))).status).toBe(404)
    expect((await share(json({ id: COST, shared: true }, 'PATCH'))).status).toBe(404)
    expect(db.writes).toEqual([])
  })
})

it('a closer given costs reaches only their own jobs', async () => {
  world('someone-else')
  mockState.profile = who('closer-costs', 'closer')
  expect((await openDoc(get(), at(COST))).status).toBe(404)
  expect((await listDocs(get(), job)).status).toBe(404)
  expect((await costRegister(json({ filename: 'b.pdf', job_cost_line_id: 'line1' }), job)).status).toBe(404)
})

it('a photo row pointed at a cost file opens nothing, for anyone; a real photo opens', async () => {
  as(PEOPLE.find((x) => x.name === 'owner')!.p)
  const photo = (id: string, storage_path: string, over = {}) => ({ id, org_id: ORG, job_id: 'j1', work_order_id: null, storage_path, deleted_at: null, ...over })
  const costPath = `${ORG}/jobs/j1/costs/${COST}_abc.pdf`
  db.tables.photos = [photo('p-real', `${ORG}/jobs/j1/photos/p-real_a.jpg`), photo('p-cost', costPath), photo('p-orig', `${ORG}/jobs/j1/photos/p-orig_a.jpg`, { original_path: costPath })]
  const open = async (photoId: string, q = '') => (await openPhoto(new Request(`http://x/api${q}`), { params: { id: 'j1', photoId } })).status
  expect(await open('p-real')).toBe(307)
  expect(await open('p-cost')).toBe(404)
  expect(await open('p-orig', '?original=1')).toBe(404)
  db.tables.photos = [photo('v-cost', costPath, { job_id: null, work_order_id: 'v1' }), photo('v-real', `${ORG}/visits/v1/photos/a.jpg`, { job_id: null, work_order_id: 'v1' })]
  expect((await loadCustomerVisitPhotos(db.client, ORG, ['v1'])).map((x) => x.id)).toEqual(['v-real'])
})

it('the job file list says which files have no "Show to customer", and never sends the stored path', async () => {
  as(PEOPLE.find((x) => x.name === 'owner')!.p)
  const rows = (await (await listDocs(get(), job)).json()).documents as Array<Record<string, unknown>>
  expect(rows.filter((r) => r.cost_file).map((r) => r.id).sort()).toEqual([COST, RELABELED, OLD_COST].sort())
  for (const r of rows) expect('storage_path' in r).toBe(false)
  const mine = (await (await customerDocs(get(), { params: { id: 'c1' } })).json()).documents as Array<Record<string, unknown>>
  expect(mine.filter((r) => r.cost_file).map((r) => r.id)).toEqual([ORPHAN])
})

it('a new version of a cost file shared before the rule is not marked shared; an ordinary file keeps its mark', async () => {
  as(PEOPLE.find((x) => x.name === 'owner')!.p)
  for (const id of [COST, MISC]) {
    db.tables.documents.find((d) => d.id === id)!.shared_with_customer = true
    expect((await replaceDoc(form({}), at(id))).status).toBe(200)
  }
  const next = (id: string) => db.tables.documents.find((d) => d.parent_document_id === id)!.shared_with_customer
  expect([next(COST) === true, next(MISC)]).toEqual([false, true])
})

it('a photo row whose file is a cost file cannot be shown to the customer either', async () => {
  as(PEOPLE.find((x) => x.name === 'owner')!.p)
  const photo = (id: string, storage_path: string) => ({ id, org_id: ORG, job_id: 'j1', storage_path, deleted_at: null, shared_with_customer: false })
  db.tables.photos = [photo(U(50), `${ORG}/jobs/j1/costs/${COST}_abc.jpg`), photo(U(51), `${ORG}/jobs/j1/photos/a.jpg`)]
  expect((await share(json({ photoId: U(50), shared: true }, 'PATCH'))).status).toBe(409)
  expect((await share(json({ photoId: U(50), shared: false }, 'PATCH'))).status).toBe(200)
  expect((await share(json({ photoId: U(51), shared: true }, 'PATCH'))).status).toBe(200)
  expect(db.tables.photos.map((x) => x.shared_with_customer)).toEqual([false, true])
})

it('a cost file labelled as the completion certificate is not what gets emailed', async () => {
  as(PEOPLE.find((x) => x.name === 'owner')!.p)
  const label = (id: string) => { db.tables.documents.find((d) => d.id === id)!.category = 'completion_certificate' }
  label(RELABELED)
  expect(await getExistingCompletionCertificate(db.client, { orgId: ORG, jobId: 'j1' })).toBeNull()
  // The real one is found even when the mislabelled receipt is newer.
  db.tables.documents.find((d) => d.id === RELABELED)!.updated_at = '2026-12-28'
  label(MISC)
  expect(await getExistingCompletionCertificate(db.client, { orgId: ORG, jobId: 'j1' })).toMatchObject({ id: MISC })
})

it('hidden cost files do not use up the 50-row list', async () => {
  as(PEOPLE.find((x) => x.name === 'closer who sold it')!.p)
  for (let i = 0; i < 60; i++) db.tables.documents.push(doc(U(1000 + i), { category: 'cost_attachment', updated_at: '2026-12-28' }))
  expect(await ids(await listDocs(get(), job))).toEqual([MISC])
})

it('unreadable permissions hide, never show', async () => {
  as(PEOPLE.find((x) => x.name === 'operations')!.p)
  const real = db.client as unknown as { from: (t: string) => unknown }
  mockState.client = { ...real, from: (t: string) => { if (t === 'permission_denials') throw new Error('down'); return real.from(t) } }
  expect((await openDoc(get(), at(COST))).status).toBe(500)
  expect((await listDocs(get(), job)).status).toBe(500)
})
