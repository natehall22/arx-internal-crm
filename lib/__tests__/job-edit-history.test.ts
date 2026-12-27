/** @jest-environment node */
/** PATCH /api/ops/jobs/[id]: the job's history says what really changed. The fake answers only the columns asked for, as the database does. */
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const J1 = '11111111-1111-4111-8111-111111111111'
let db: ReturnType<typeof createFakeDb>
/** Reads of the job before the save return just the selected columns. */
type Loose = Record<string, (...a: unknown[]) => unknown>
const client = () => ({ ...(db.client as unknown as Loose), from: (table: string) => {
  const q = (db.client as unknown as Loose).from(table) as Loose
  if (table !== 'production_jobs') return q
  const select = q.select.bind(q)
  q.select = (cols?: unknown) => {
    const names = typeof cols === 'string' && !cols.includes('(') && cols !== '*' ? cols.split(',').map((c) => c.trim()) : null
    const api = select(cols) as Record<string, (...a: unknown[]) => Promise<{ data: Record<string, unknown> | null }>>
    if (names) { const one = api.maybeSingle.bind(api); api.maybeSingle = async () => { const r = await one(); return { ...r, data: r.data && Object.fromEntries(names.map((n) => [n, r.data![n] ?? null])) } } }
    return api
  }
  return q
} })
jest.mock('@/lib/auth', () => ({ requireAuthApi: async () => ({ authUser: { id: 'u1' }, profile: { id: 'u1', org_id: 'o1', role: 'admin' } }) }))
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => client() }))

import { PATCH } from '@/app/api/ops/jobs/[id]/route'

const patch = (body: unknown) => PATCH(new Request(`https://crm.example/api/ops/jobs/${J1}`, { method: 'PATCH', body: JSON.stringify(body) }), { params: { id: J1 } })
const history = () => (db.tables.production_job_changes ?? []).map((r) => [r.source, r.changes])

beforeEach(() => { db = createFakeDb({ users: [{ id: 'u1', org_id: 'o1', role: 'admin' }], production_jobs: [{ id: J1, org_id: 'o1', status: 'sold', customer_po: null, internal_notes: 'Gate code', claim_number: 'C9' }], production_job_changes: [] }) })

it('an ordinary edit writes its own line and no status line', async () => {
  expect((await patch({ customer_po: 'PO-7' })).status).toBe(200)
  expect(history()).toEqual([['job_edit', [{ field: 'customer_po', label: 'Customer PO', old: null, new: 'PO-7' }]]])
})
it('the same status sent again writes nothing; a real change names both', async () => {
  await patch({ status: 'sold' })
  expect(history()).toEqual([])
  await patch({ status: 'scheduled' })
  expect(history()).toEqual([['status', [{ field: 'status', label: 'Status', old: 'Sold', new: 'Scheduled' }]]])
})
