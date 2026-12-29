/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { createFakeDb } from '@/lib/test-helpers/fake-db'
import {
  CREW_DRAWING_CATEGORIES,
  DRAWING_CATEGORIES,
  JOB_DOCUMENT_CATEGORIES,
  documentCategoryLabel,
  groupDocumentVersions,
  hasNoNewerVersion,
  isDrawingCategory,
  loadCurrentCrewDrawings,
  parseRevisionNote,
  revisionVersionNote,
  signCrewDrawing,
} from '@/lib/files/drawings'
import { createReplacementDocumentVersion, loadReplaceSource, type DocumentRowForVersioning } from '@/lib/files/documents'
import { documentImageMayShrink } from '@/lib/photo-shrink'

// ---- a small world: two companies, the same-looking job in each -------------------------------------------------------
const ORG_A = 'org-a'
const ORG_B = 'org-b'
const doc = (o: Record<string, unknown>) => ({ deleted_at: null, version: 1, version_note: null, parent_document_id: null, filename: 'f.pdf', title: null, storage_path: `${o.org_id}/jobs/${o.job_id}/documents/${o.id}_f.pdf`, updated_at: '2026-12-20T10:00:00Z', ...o })

function world() {
  const db = createFakeDb({
    production_jobs: [
      { id: 'job-1', org_id: ORG_A, status: 'scheduled', cancelled_at: null, assigned_sub_id: 'sub-a' },
      { id: 'job-done', org_id: ORG_A, status: 'complete', cancelled_at: null, assigned_sub_id: 'sub-a' },
      { id: 'job-b', org_id: ORG_B, status: 'scheduled', cancelled_at: null, assigned_sub_id: 'sub-a' },
    ],
    documents: [
      doc({ id: 'd-old', org_id: ORG_A, job_id: 'job-1', category: 'drawings', status: 'superseded', version: 1, title: 'House plans' }),
      doc({ id: 'd-cur', org_id: ORG_A, job_id: 'job-1', category: 'drawings', status: 'active', version: 2, parent_document_id: 'd-old', title: 'House plans', version_note: 'Rev 2026-12-20 · Owner approved extra $4,000' }),
      doc({ id: 'd-permit', org_id: ORG_A, job_id: 'job-1', category: 'permit_set', status: 'active', title: 'Stamped set' }),
      doc({ id: 'd-asbuilt', org_id: ORG_A, job_id: 'job-1', category: 'as_built', status: 'active' }),
      doc({ id: 'd-misc', org_id: ORG_A, job_id: 'job-1', category: 'misc', status: 'active' }),
      doc({ id: 'd-gone', org_id: ORG_A, job_id: 'job-1', category: 'drawings', status: 'active', deleted_at: '2026-12-19T00:00:00Z' }),
      doc({ id: 'd-done', org_id: ORG_A, job_id: 'job-done', category: 'drawings', status: 'active' }),
      doc({ id: 'd-b', org_id: ORG_B, job_id: 'job-1', category: 'drawings', status: 'active', title: 'Other company' }),
      doc({ id: 'd-b2', org_id: ORG_B, job_id: 'job-b', category: 'drawings', status: 'active' }),
    ],
  })
  const signed: string[] = []
  Object.assign(db.client as object, {
    storage: { from: () => ({ createSignedUrl: async (p: string) => (signed.push(p), { data: { signedUrl: `https://signed/${p}` }, error: null }) }) },
  })
  return { db, signed }
}

describe('Drawings: categories', () => {
  it('adds Drawings, Permit set and As-built to the one job category list, with labels', () => {
    const values = JOB_DOCUMENT_CATEGORIES.map((c) => c.value)
    expect(values).toEqual(expect.arrayContaining(['drawings', 'permit_set', 'as_built', 'misc', 'contract', 'change_order', 'permit', 'invoice', 'warranty']))
    expect(documentCategoryLabel('drawings')).toBe('Drawings')
    expect(documentCategoryLabel('permit_set')).toBe('Permit set')
    expect(documentCategoryLabel('as_built')).toBe('As-built')
    expect(documentCategoryLabel('something_else')).toBe('something_else')
    expect(DRAWING_CATEGORIES.every(isDrawingCategory)).toBe(true)
    expect(isDrawingCategory('misc')).toBe(false)
  })
  it('never calls them "Plans"', () => {
    expect(JOB_DOCUMENT_CATEGORIES.some((c) => /plan/i.test(c.label))).toBe(false)
  })
  it('crews get Drawings and Permit set only (as-builts stay with the office)', () => {
    expect([...CREW_DRAWING_CATEGORIES]).toEqual(['drawings', 'permit_set'])
  })
  it('never shrinks a drawing picture (full size for every drawing category)', () => {
    for (const c of DRAWING_CATEGORIES) expect(documentImageMayShrink(c, null, false)).toBe(false)
    expect(documentImageMayShrink('misc', null, false)).toBe(true)
  })
})

describe('Drawings: revision date + note', () => {
  it('stores and reads back date and note', () => {
    const v = revisionVersionNote({ date: '2026-12-20', note: '  Rev B,   garage moved 2 ft ' })
    expect(v).toBe('Rev 2026-12-20 · Rev B, garage moved 2 ft')
    expect(parseRevisionNote(v)).toEqual({ date: '2026-12-20', note: 'Rev B, garage moved 2 ft' })
    expect(parseRevisionNote(revisionVersionNote({ date: '2026-12-20' }))).toEqual({ date: '2026-12-20', note: null })
  })
  it('drops a bad date, keeps the note; nothing = null', () => {
    expect(revisionVersionNote({ date: '12/20/2026', note: 'x' })).toBe('x')
    expect(revisionVersionNote({ date: '2026-13-45', note: '' })).toBeNull()
    expect(revisionVersionNote({})).toBeNull()
    expect(parseRevisionNote('an old free-text note')).toEqual({ date: null, note: 'an old free-text note' })
  })
  it('caps the note', () => {
    expect((revisionVersionNote({ note: 'a'.repeat(500) }) ?? '').length).toBe(200)
  })
})

describe('Drawings: current version shows, older ones under History', () => {
  const rows = [
    { id: 'v3', status: 'active', version: 3, parent_document_id: 'v2' },
    { id: 'v1', status: 'superseded', version: 1, parent_document_id: null },
    { id: 'v2', status: 'superseded', version: 2, parent_document_id: 'v1' },
    { id: 'other', status: 'active', version: 1, parent_document_id: null },
    { id: 'orphan', status: 'superseded', version: 1, parent_document_id: null },
  ]
  it('lists each current document once with its history newest first', () => {
    const g = groupDocumentVersions(rows)
    expect(g.map((x) => x.current.id)).toEqual(['v3', 'other', 'orphan'])
    expect(g[0].history.map((h) => h.id)).toEqual(['v2', 'v1'])
    expect(g[1].history).toEqual([])
  })
  it('a replaced one with nothing after it can be replaced (its new version was never saved); any other replaced one cannot', () => {
    expect(rows.filter((d) => hasNoNewerVersion(d, rows)).map((d) => d.id)).toEqual(['orphan'])
  })
  it('never loses a row and never loops on a bad chain', () => {
    const loop = [
      { id: 'a', status: 'active', version: 2, parent_document_id: 'b' },
      { id: 'b', status: 'superseded', version: 1, parent_document_id: 'a' },
    ]
    const g = groupDocumentVersions(loop)
    expect(g).toHaveLength(1)
    expect(g[0].history.map((h) => h.id)).toEqual(['b'])
    const all = groupDocumentVersions(rows).flatMap((x) => [x.current.id, ...x.history.map((h) => h.id)])
    expect(all.sort()).toEqual(rows.map((r) => r.id).sort())
  })
})

describe('Drawings: a new version of a shared file stays shared (bug fix)', () => {
  const prev: DocumentRowForVersioning = {
    id: 'd1', org_id: ORG_A, job_id: 'job-1', customer_id: 'c1', linked_record_type: null, linked_record_id: null, document_role: null,
    category: 'drawings', title: 'House plans', description: null, is_protected: false, version: 2, shared_with_customer: true,
  }
  it('carries the share tick to the new version', () => {
    const out = createReplacementDocumentVersion({ previous: prev, storagePath: 'p', filename: 'f.pdf', uploadedBy: 'u1' })
    expect(out.newDocumentInsert).toMatchObject({ shared_with_customer: true, version: 3, parent_document_id: 'd1', category: 'drawings' })
    expect(out.previousDocumentUpdate).toEqual({ status: 'superseded' })
  })
  it('an unshared file stays unshared, and the insert never names the column (works before the portal migration)', () => {
    const out = createReplacementDocumentVersion({ previous: { ...prev, shared_with_customer: false }, storagePath: 'p', filename: 'f.pdf', uploadedBy: 'u1' })
    expect('shared_with_customer' in out.newDocumentInsert).toBe(false)
    const out2 = createReplacementDocumentVersion({ previous: { ...prev, shared_with_customer: undefined }, storagePath: 'p', filename: 'f.pdf', uploadedBy: 'u1' })
    expect('shared_with_customer' in out2.newDocumentInsert).toBe(false)
  })
  it('the replace routes read the share tick (loadReplaceSource), only from the active version of this job and company', async () => {
    const db = createFakeDb({
      documents: [
        { id: 'd1', org_id: ORG_A, job_id: 'job-1', status: 'active', deleted_at: null, shared_with_customer: true, version: 1 },
        { id: 'd0', org_id: ORG_A, job_id: 'job-1', status: 'superseded', deleted_at: null, shared_with_customer: true, version: 1 },
        { id: 'dB', org_id: ORG_B, job_id: 'job-1', status: 'active', deleted_at: null, shared_with_customer: true, version: 1 },
      ],
    })
    const c = db.client as never
    expect((await loadReplaceSource(c, { orgId: ORG_A, jobId: 'job-1', documentId: 'd1' }))?.shared_with_customer).toBe(true)
    expect(await loadReplaceSource(c, { orgId: ORG_A, jobId: 'job-1', documentId: 'd0' })).toBeNull()
    expect(await loadReplaceSource(c, { orgId: ORG_A, jobId: 'job-1', documentId: 'dB' })).toBeNull()
    expect(await loadReplaceSource(c, { orgId: ORG_A, jobId: 'job-2', documentId: 'd1' })).toBeNull()
  })
  it('before the portal migration (no column) it reads again without the tick', async () => {
    const calls: string[] = []
    const chain = (cols: string) => {
      const api: Record<string, unknown> = {}
      for (const m of ['eq', 'is']) api[m] = () => api
      api.maybeSingle = async () =>
        cols.includes('shared_with_customer') ? { data: null, error: { code: '42703', message: 'column does not exist' } } : { data: { id: 'd1', version: 1 }, error: null }
      return api
    }
    const client = { from: () => ({ select: (cols: string) => (calls.push(cols), chain(cols)) }) }
    const row = await loadReplaceSource(client, { orgId: ORG_A, jobId: 'job-1', documentId: 'd1' })
    expect(row).toEqual({ id: 'd1', version: 1 })
    expect(calls).toHaveLength(2)
  })
  it('any other read error fails the replace (never a silent unshare)', async () => {
    const calls: string[] = []
    const chain = () => {
      const api: Record<string, unknown> = {}
      for (const m of ['eq', 'is']) api[m] = () => api
      api.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'statement timeout' } })
      return api
    }
    const client = { from: () => ({ select: (cols: string) => (calls.push(cols), chain()) }) }
    await expect(loadReplaceSource(client, { orgId: ORG_A, jobId: 'job-1', documentId: 'd1' })).rejects.toThrow('statement timeout')
    expect(calls).toHaveLength(1)
  })
  it('both replace routes use replaceDoor (loadReplaceSource) and a conditional supersede', () => {
    for (const f of ['app/api/ops/jobs/[id]/documents/[documentId]/replace/route.ts', 'app/api/ops/jobs/[id]/documents/[documentId]/replace/finalize/route.ts']) {
      const src = readFileSync(path.join(process.cwd(), f), 'utf8')
      expect(src).toContain('replaceDoor(')
      expect(src).toContain('saveNewVersion(')
      expect(src).not.toMatch(/\.update\(/)
    }
    expect(readFileSync(path.join(process.cwd(), 'lib/files/replace-version.ts'), 'utf8')).toMatch(/\.update\(\{ status: 'superseded' \}\)[\s\S]{0,60}\.eq\('status', 'active'\)\.select\('id'\)/)
  })
})

describe('Drawings: crews and trade partners see only current drawings of their own job and company', () => {
  it('lists the current Drawings and Permit set of the job, nothing older, removed, as-built, misc or from another company', async () => {
    const { db } = world()
    const out = await loadCurrentCrewDrawings(db.client, ORG_A, ['job-1'])
    expect(Object.keys(out)).toEqual(['job-1'])
    expect(out['job-1'].map((d) => d.id).sort()).toEqual(['d-cur', 'd-permit'])
  })
  it('a supplier cost file relabeled as a drawing is neither listed nor opened, and no path is sent', async () => {
    const { db, signed } = world()
    db.tables.documents.push(doc({ id: 'd-bill', org_id: ORG_A, job_id: 'job-1', category: 'drawings', status: 'active', storage_path: `${ORG_A}/jobs/job-1/costs/x_bill.pdf` }))
    const out = await loadCurrentCrewDrawings(db.client, ORG_A, ['job-1'])
    expect(out['job-1'].map((d) => d.id).sort()).toEqual(['d-cur', 'd-permit'])
    expect(JSON.stringify(out)).not.toContain('storage_path')
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-bill')).toBeNull()
    expect(signed).toEqual([])
  })
  it('a finished or cancelled job lists no drawings (crew day page and sub page alike)', async () => {
    const { db } = world()
    const out = await loadCurrentCrewDrawings(db.client, ORG_A, ['job-1', 'job-done'])
    expect(Object.keys(out)).toEqual(['job-1'])
    expect(await loadCurrentCrewDrawings(db.client, ORG_A, ['job-done'])).toEqual({})
  })
  it('a field role sees no money: only title, category, version and revision date (the office note is never sent)', async () => {
    const { db } = world()
    const out = await loadCurrentCrewDrawings(db.client, ORG_A, ['job-1'])
    const cur = out['job-1'].find((d) => d.id === 'd-cur')!
    expect(Object.keys(cur).sort()).toEqual(['category', 'categoryLabel', 'id', 'revisionDate', 'title', 'version'])
    expect(cur).toMatchObject({ title: 'House plans', version: 2, revisionDate: '2026-12-20', categoryLabel: 'Drawings' })
    expect(JSON.stringify(out)).not.toMatch(/\$|4,000|approved/)
  })
  it('opens a current drawing of this job and company', async () => {
    const { db, signed } = world()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-cur')).toMatch(/^https:\/\/signed\//)
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-permit')).not.toBeNull()
    expect(signed).toHaveLength(2)
  })
  it('refuses an older version, an as-built, a removed file, another job, a finished job and another company', async () => {
    const { db, signed } = world()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-old')).toBeNull()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-asbuilt')).toBeNull()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-misc')).toBeNull()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-gone')).toBeNull()
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-b')).toBeNull() // same job id, other company
    expect(await signCrewDrawing(db.client, ORG_A, 'job-b', 'd-b2')).toBeNull() // other company's job
    expect(await signCrewDrawing(db.client, ORG_A, 'job-done', 'd-done')).toBeNull()
    expect(signed).toHaveLength(0)
  })
  it('never signs a row whose storage_path points at another company (or escapes its folder)', async () => {
    const { db, signed } = world()
    const rows = (db as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables.documents
    const cur = rows.find((r) => r.id === 'd-cur')!
    cur.storage_path = `${ORG_B}/jobs/job-b/documents/d-b2_f.pdf`
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-cur')).toBeNull()
    cur.storage_path = `${ORG_A}/../${ORG_B}/jobs/job-b/documents/d-b2_f.pdf`
    expect(await signCrewDrawing(db.client, ORG_A, 'job-1', 'd-cur')).toBeNull()
    expect(signed).toHaveLength(0)
  })
  it('a finished or cancelled job is closed (THE crew / sub rule, lib/crew-link.ts crewAccessClosed; KR-130)', async () => {
    const { crewAccessClosed } = await import('@/lib/crew-link')
    const now = new Date('2026-12-22T15:00:00Z')
    expect(crewAccessClosed({ jobStatus: 'complete', jobCompletedAt: '2026-12-22T10:00:00Z' }, now, 2)).toBe(true)
    expect(crewAccessClosed({ jobStatus: 'complete', jobCompletedAt: '2026-12-22T14:00:00Z' }, now, 2)).toBe(false)
    expect(crewAccessClosed({ jobStatus: 'collected' }, now, 2)).toBe(true)
    expect(crewAccessClosed({ jobStatus: 'cancelled' }, now, 72)).toBe(true)
    expect(crewAccessClosed({ jobStatus: 'scheduled', jobCancelledAt: '2026-12-01' }, now, 72)).toBe(true)
    expect(crewAccessClosed({ jobStatus: 'in_progress' }, now, 0)).toBe(false)
  })
})

// ---- the two open routes: cross-company refusal ----------------------------------------------------------------------
let mockWorld: ReturnType<typeof world>
let mockCrew: { orgId: string; subId: string; crewName: string } | null = null
let mockStops: Array<{ jobId: string; status: string; finished?: boolean }> = []
let mockViewer: { id: string; org_id: string } = { id: 'u-sub', org_id: ORG_A }
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockWorld.db.client }))
jest.mock('@/lib/service-plans-access', () => ({ activeCrewDay: async () => mockCrew }))
jest.mock('@/lib/crew-day-projects', () => ({ loadCrewProjectStops: async () => mockStops }))
jest.mock('@/lib/cron-orgs', () => ({ loadOrgTimeZone: async () => 'America/New_York' }))
jest.mock('@/lib/org-features-server', () => ({ isOrgFeatureOn: async () => false }))
jest.mock('@/lib/crew-link-gone', () => ({ crewLinkGone: async () => ({ error: 'gone', permanent: true }) }))
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ profile: mockViewer }) }))

function withSubRpc(w: ReturnType<typeof world>, subFor: Record<string, string>) {
  Object.assign(w.db.client as object, { rpc: async (_n: string, a: { user_uuid: string }) => ({ data: subFor[a.user_uuid] ?? null, error: null }) })
  return w
}

describe('Drawings: the crew open route', () => {
  const { GET } = require('@/app/api/crew/day/[token]/jobs/[jobId]/drawings/[documentId]/route')
  const call = (jobId: string, documentId: string) => GET(new Request('http://x'), { params: { token: 'tok', jobId, documentId } })
  beforeEach(() => {
    mockWorld = world()
    mockCrew = { orgId: ORG_A, subId: 'sub-a', crewName: 'Crew A' }
    mockStops = [{ jobId: 'job-1', status: 'scheduled' }]
  })
  it('opens a current drawing on one of the crew’s stops', async () => {
    const res = await call('job-1', 'd-cur')
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toMatch(/^https:\/\/signed\//)
  })
  it('refuses another company’s file on the same job id, an older version and a job not on the day', async () => {
    expect((await call('job-1', 'd-b')).status).toBe(404)
    expect((await call('job-1', 'd-old')).status).toBe(404)
    expect((await call('job-b', 'd-b2')).status).toBe(404)
    // Finished (done past the company's grace): refused.
    mockStops = [{ jobId: 'job-1', status: 'completed', finished: true }]
    expect((await call('job-1', 'd-cur')).status).toBe(404)
    expect(mockWorld.signed).toHaveLength(0)
  })
  it('a trade completed inside the grace (not yet finished) still opens its drawing, like every other crew door', async () => {
    mockStops = [{ jobId: 'job-1', status: 'completed' }]
    expect((await call('job-1', 'd-cur')).status).toBe(307)
  })
  it('a dead link answers 404', async () => {
    mockCrew = null
    expect((await call('job-1', 'd-cur')).status).toBe(404)
  })
})

describe('Drawings: the trade partner open route', () => {
  const { GET } = require('@/app/api/subs/jobs/[id]/drawings/[documentId]/route')
  const call = (id: string, documentId: string) => GET(new Request('http://x'), { params: { id, documentId } })
  beforeEach(() => {
    mockWorld = withSubRpc(world(), { 'u-sub': 'sub-a' })
    mockViewer = { id: 'u-sub', org_id: ORG_A }
  })
  it('opens a current drawing of a job assigned to the sub', async () => {
    expect((await call('job-1', 'd-permit')).status).toBe(307)
  })
  it('refuses a job of another company (even assigned to the same sub id), another company’s file, a non-sub and a finished job', async () => {
    expect((await call('job-b', 'd-b2')).status).toBe(404)
    expect((await call('job-1', 'd-b')).status).toBe(404)
    expect((await call('job-done', 'd-done')).status).toBe(404)
    mockViewer = { id: 'u-office', org_id: ORG_A }
    expect((await call('job-1', 'd-cur')).status).toBe(404)
    mockViewer = { id: 'u-sub', org_id: ORG_B }
    expect((await call('job-1', 'd-cur')).status).toBe(404)
    expect(mockWorld.signed).toHaveLength(0)
  })
})

jest.mock('@/lib/category-scope', () => ({ jobHiddenFrom: async () => false }))
jest.mock('@/lib/threads/viewer', () => ({ resolveThreadViewer: async () => null }))

describe('Drawings: the job Files list', () => {
  const { GET } = require('@/app/api/ops/jobs/[id]/documents/route')
  it('the 50-row cap counts current files only: many old versions never push a current file off the list', async () => {
    const docs: Array<Record<string, unknown>> = []
    for (let i = 0; i < 60; i++) docs.push(doc({ id: `old-${i}`, org_id: ORG_A, job_id: 'job-1', category: 'drawings', status: 'superseded', updated_at: `2026-12-21T10:${String(i).padStart(2, '0')}:00Z` }))
    for (let i = 0; i < 3; i++) docs.push(doc({ id: `cur-${i}`, org_id: ORG_A, job_id: 'job-1', category: 'misc', status: 'active', updated_at: '2026-01-01T00:00:00Z' }))
    docs.push(doc({ id: 'other-co', org_id: ORG_B, job_id: 'job-1', category: 'misc', status: 'active' }))
    mockWorld = { db: createFakeDb({ production_jobs: [{ id: 'job-1', org_id: ORG_A }], documents: docs }), signed: [] }
    mockViewer = { id: 'u-office', org_id: ORG_A }
    const res = await GET(new Request('http://x'), { params: { id: 'job-1' } })
    const body = await res.json()
    const ids: string[] = body.documents.map((d: { id: string }) => d.id)
    expect(ids).toEqual(expect.arrayContaining(['cur-0', 'cur-1', 'cur-2']))
    expect(ids).not.toContain('other-co')
    expect(ids.filter((i) => i.startsWith('old-'))).toHaveLength(60)
  })
  it('Replace Version shows on the current version, and on a replaced one with nothing after it (the routes bring that one back)', () => {
    const src = readFileSync(path.join(process.cwd(), 'components/ops/JobFileWorkspaceCard.tsx'), 'utf8')
    expect(src).toContain("doc.status !== 'active' && !hasNoNewerVersion(doc, documents) ? null :")
  })
})

describe('Drawings: pages', () => {
  const read = (f: string) => readFileSync(path.join(process.cwd(), f), 'utf8')
  it('the crew day page and sub job page pass only CrewDrawing rows (no money, no note)', () => {
    expect(read('app/crew/day/[token]/page.tsx')).toContain('loadCurrentCrewDrawings(admin, crew.orgId, drawingJobIds)')
    expect(read('app/subs/jobs/[id]/page.tsx')).toContain('loadCurrentCrewDrawings(admin, sub.orgId, [r.job.id])')
  })
  it('the job Files card lists categories from the one list and offers a change order only as a prompt', () => {
    const src = read('components/ops/JobFileWorkspaceCard.tsx')
    expect(src).toContain('JOB_DOCUMENT_CATEGORIES.map')
    expect(src).not.toContain('<option value="permit">Permit</option>')
    expect(src).toContain("revision?.category === 'drawings' && onMakeChangeOrder")
    expect(src).toContain('Make a change order?')
  })
})
