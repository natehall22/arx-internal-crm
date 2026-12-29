/** @jest-environment node */
import { filedCopyIds } from '@/lib/contracts/filed-copies'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const PDF = 'org/o1/contracts/k1.pdf'
const doc = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: 'o1', job_id: null, deleted_at: null, linked_record_id: null, storage_path: `x/${id}`, ...over })
const world = () => createFakeDb({
  documents: [
    doc('linked', { linked_record_id: 'k1' }), doc('same-file', { storage_path: PDF }), doc('both', { linked_record_id: 'k1', storage_path: PDF }),
    doc('other'), doc('removed', { linked_record_id: 'k1', deleted_at: '2026-12-01' }), doc('on-the-job', { linked_record_id: 'k1', job_id: 'j1' }),
    doc('other-company', { linked_record_id: 'k1', storage_path: PDF, org_id: 'o2' }),
  ],
}).client as unknown as { from: (t: string) => Record<string, unknown> }

it('the copies linked to the agreement and the ones that are its very file, each once', async () => {
  expect((await filedCopyIds(world() as never, 'o1', 'k1', PDF)).sort()).toEqual(['both', 'linked', 'same-file'])
})

it('a failed read of one kind still finds the other; both failed finds nothing (never throws)', async () => {
  const failing = (column: string | null) => {
    const db = world()
    return {
      from: (t: string) => {
        const q = db.from(t)
        const eq = q.eq as (c: string, v: unknown) => unknown
        const bad: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(ok) }
        q.eq = (c: string, v: unknown) => (c !== 'org_id' && (column === null || c === column) ? bad : eq(c, v))
        return q
      },
    }
  }
  expect((await filedCopyIds(failing('linked_record_id') as never, 'o1', 'k1', PDF)).sort()).toEqual(['both', 'same-file'])
  expect((await filedCopyIds(failing('storage_path') as never, 'o1', 'k1', PDF)).sort()).toEqual(['both', 'linked'])
  expect(await filedCopyIds(failing(null) as never, 'o1', 'k1', PDF)).toEqual([])
})
